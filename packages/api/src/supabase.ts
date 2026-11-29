/**
 * SupabaseAuthClient — 基于 @supabase/supabase-js 的真实鉴权实现（W3）
 *
 * 与 InMemoryAuthClient 的差异：
 * - 身份与会话由 Supabase Auth 托管（JWT access token + refresh token）
 * - 服务端 salt + 密码校验信封存于 `profiles` 表（非 Supabase Auth 内置字段）
 * - 登录时用本地 UMK 解密密码校验信封，验证「密码 → UMK」派生正确（E2E 关键）
 *
 * 前提假设（MVP）：
 * - Supabase Auth「Confirm email」关闭（auto-confirm），signUp 即返回 session
 * - 单主密码模型：登录密码 == 加密主密码（同 InMemoryAuthClient，见 ADR-0006）
 */

import { generateSalt, toBase64, createPasswordCheckEnvelopeWithUMK, deriveUMK, deriveUMKFast } from '@family-wealth/crypto';
import type {
  AuthClient,
  AuthResult,
  EmailBindingResult,
  EmailCodeResult,
  HuaweiBindEmailInput,
  HuaweiSignInInput,
  HuaweiSignInResult,
  PhoneBindingResult,
  PhoneCodeResult,
  SaveEncryptionProfileInput,
  Session,
  SignInInput,
  SignUpInput,
  User,
} from './types';

/**
 * 本模块**不 import @supabase/supabase-js 的类型**，只声明真正用到的那一小摊表面。
 *
 * 原因：supabase-js 各版本导出的类型名与结构差异很大（2.115 起改 .d.cts，
 * 且不再导出 Session / AuthError），直接绑定 SDK 类型一升级就碎。
 * 真正的类型断言只在 bootstrap 里做一次（createClient(...) as unknown as SupabaseLike）。
 */

export interface SupabaseSession {
  access_token: string;
  refresh_token: string;
  expires_at?: number | undefined;
  user: { id: string; email?: string | null };
}

export interface SupabaseUser {
  id: string;
  email?: string | null;
  user_metadata?: Record<string, unknown> | null;
}

/**
 * 登录档案缓存端口（由宿主端实现，见 apps/mobile/src/services/login-cache.ts）。
 * 命中后 signIn 把 PBKDF2 与鉴权网络请求并行，并省去 profiles 查询 RTT。
 */
export interface LoginProfileCachePort {
  get(email: string): Promise<{
    salt: string;
    envelope: string | null;
    displayName: string | null;
  } | null>;
  set(
    email: string,
    profile: { salt: string; envelope: string; displayName: string },
  ): Promise<void>;
}

/** 错误只需要这三个字段，与 SDK 的 AuthError 结构化兼容 */
export interface AuthErrorLike {
  status?: number | undefined;
  code?: string | undefined;
  message: string;
}

interface AuthResponse {
  data: { user: SupabaseUser | null; session: SupabaseSession | null };
  error: AuthErrorLike | null;
}

export interface SupabaseAuthPort {
  signUp(credentials: {
    email: string;
    password: string;
    options?: { data?: Record<string, unknown> };
  }): Promise<AuthResponse>;
  signInWithPassword(credentials: { email: string; password: string }): Promise<AuthResponse>;
  signOut(): Promise<{ error: AuthErrorLike | null }>;
  getUser(): Promise<{ data: { user: SupabaseUser | null }; error: AuthErrorLike | null }>;
  getSession(): Promise<{ data: { session: SupabaseSession | null }; error: AuthErrorLike | null }>;
  refreshSession(): Promise<{ data: { session: SupabaseSession | null }; error: AuthErrorLike | null }>;
  /** 华为登录拿到服务端签发的 token 后，写回 SDK 内部会话 */
  setSession(tokens: { access_token: string; refresh_token: string }): Promise<{
    data: { session: SupabaseSession | null };
    error: AuthErrorLike | null;
  }>;
  /** 手机号 / 邮箱绑定：向新号码或新邮箱发送验证码 */
  updateUser(attributes: { phone?: string; email?: string }): Promise<{
    data: { user: SupabaseUser | null };
    error: AuthErrorLike | null;
  }>;
  /** 手机号 / 邮箱绑定：校验验证码 */
  verifyOtp(params: {
    phone?: string;
    email?: string;
    token: string;
    type: 'phone_change' | 'email_change';
  }): Promise<{
    data: { user: SupabaseUser | null; session: SupabaseSession | null };
    error: AuthErrorLike | null;
  }>;
  onAuthStateChange(listener: (event: string, session: SupabaseSession | null) => void): {
    data: { subscription: { unsubscribe: () => void } };
  };
}

export interface SupabaseLike {
  auth: SupabaseAuthPort;
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): { single(): Promise<{ data: unknown; error: AuthErrorLike | null }> };
    };
    /** 行对象不要求索引签名，具体表的行类型（如 ProfileRow）可直接传入 */
    upsert(row: object): Promise<{ error: AuthErrorLike | null }>;
  };
}

/** profiles 表一行（salt / password_check_envelope 为 base64 字符串） */
interface ProfileRow {
  id: string;
  email: string;
  display_name: string;
  salt: string;
  password_check_envelope: string;
}

/** 华为登录 Edge Function 地址（Supabase URL + anon key） */
export interface HuaweiAuthEndpoint {
  url: string;
  anonKey: string;
}

/** huawei-auth Edge Function 返回体 */
interface HuaweiAuthResponse {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  userId?: string;
  email?: string;
  displayName?: string;
  isNewUser?: boolean;
  profile?: { salt: string; passwordCheckEnvelope: string } | null;
  error?: string;
}

export class SupabaseAuthClient implements AuthClient {
  /** 内存缓存 profile，避免每次 getCurrentUser 都查库 */
  private profileCache = new Map<string, ProfileRow>();

  /**
   * 最近一次 signIn/signUp 成功时派生的 UMK（避免 store 侧重复 PBKDF2）。
   * 注意：不主动擦除——UMK 需要由 auth-store 接管存入 keyStore。
   */
  private lastDerivedUMK: Uint8Array | null = null;

  /** 取最近一次成功鉴权时派生的 UMK；取走后清除引用 */
  consumeDerivedUMK(): Uint8Array | null {
    const umk = this.lastDerivedUMK;
    this.lastDerivedUMK = null;
    return umk;
  }

  constructor(
    private readonly supabase: SupabaseLike,
    private readonly loginCache: LoginProfileCachePort | null = null,
    private readonly huaweiAuth: HuaweiAuthEndpoint | null = null,
  ) {}

  async signUp(input: SignUpInput): Promise<AuthResult<{ user: User; session: Session }>> {
    const { data, error } = await this.supabase.auth.signUp({
      email: input.email,
      password: input.password,
      options: { data: { display_name: input.displayName } },
    });
    if (error) return this.mapAuthError(error);
    if (!data.user || !data.session) {
      return { ok: false, error: { code: 'UNKNOWN', message: '注册未返回会话（可能开启了邮箱验证）' } };
    }

    // 生成 salt + 密码校验信封，写入 profiles（RLS 限制仅本人可写）
    // 0.1.8 修复：改用 deriveUMKFast（鸿蒙走原生 TurboModule 104ms；
    // 原同步 deriveUMK 在鸿蒙 Hermes 无 JIT 下需 76s，冻结 UI 导致注册卡死）
    const salt = generateSalt();
    const umk = await deriveUMKFast(input.password, salt);
    const envelope = createPasswordCheckEnvelopeWithUMK(umk);
    const profile: ProfileRow = {
      id: data.user.id,
      email: data.user.email ?? input.email.toLowerCase(),
      display_name: input.displayName,
      salt: toBase64(salt),
      password_check_envelope: envelope,
    };
    const { error: profileErr } = await this.supabase.from('profiles').upsert(profile);
    if (profileErr) {
      // 回滚：profiles 写入失败则登出，避免出现「有账号无档案」的半成品
      await this.supabase.auth.signOut();
      for (let i = 0; i < umk.length; i++) umk[i] = 0;
      return { ok: false, error: { code: 'UNKNOWN', message: `档案写入失败: ${profileErr.message}` } };
    }

    this.profileCache.set(data.user.id, profile);
    this.lastDerivedUMK = umk;
    return { ok: true, data: { user: this.toUser(data.user, profile), session: this.toSession(data.session) } };
  }

  async signIn(input: SignInInput): Promise<AuthResult<{ user: User; session: Session }>> {
    const cached = this.loginCache
      ? await this.loginCache.get(input.email)
      : null;

    // 1) 鉴权网络往返（GoTrue 校验密码）；此期间 JS 线程空闲、不做 CPU 重活，
    //    让网络往返成为唯一等待
    const { data, error } = await this.supabase.auth.signInWithPassword({
      email: input.email,
      password: input.password,
    });
    if (error) {
      const mapped = this.mapAuthError(error);
      return {
        ok: false as const,
        error: { ...mapped.error!, message: `[鉴权] ${mapped.error!.message}` },
      };
    }
    if (!data.user || !data.session) {
      return { ok: false, error: { code: 'UNKNOWN', message: '[鉴权] 登录未返回会话' } };
    }

    // 2) 解析登录档案（salt/envelope/displayName）：
    //    完整缓存命中 → 零额外 RTT；否则查询 profiles（首次登录/缓存失效）
    let saltB64: string;
    let envelope: string;
    let displayName: string | null;

    if (cached?.envelope) {
      saltB64 = cached.salt;
      envelope = cached.envelope;
      displayName = cached.displayName;
      // 后台静默校准本地缓存（不阻塞登录）
      void this.syncLoginCache(data.user.id, input.email, cached.salt);
    } else {
      const profile = await this.fetchProfileFresh(data.user.id);
      if (!profile) {
        return { ok: false, error: { code: 'UNKNOWN', message: '[档案缺失] 用户档案缺失' } };
      }
      saltB64 = profile.salt;
      envelope = profile.password_check_envelope;
      displayName = profile.display_name;
      // 写满本机缓存，下次登录零 profiles RTT
      if (this.loginCache) {
        void this.loginCache.set(input.email, {
          salt: profile.salt,
          envelope: profile.password_check_envelope,
          displayName: profile.display_name,
        });
      }
    }

    const metaName = typeof data.user.user_metadata?.['display_name'] === 'string'
      ? (data.user.user_metadata!['display_name'] as string)
      : null;

    const user: User = {
      id: data.user.id,
      email: data.user.email ?? input.email,
      displayName: metaName ?? displayName ?? data.user.email ?? '用户',
      salt: saltB64,
      passwordCheckEnvelope: envelope,
    };

    // 3) 立即返回登录态：PBKDF2 由宿主端在主页首帧渲染后再执行，
    //    不阻塞进入主页（见 apps/mobile auth-store signIn）
    return { ok: true, data: { user, session: this.toSession(data.session) } };
  }

  async signInWithHuawei(input: HuaweiSignInInput): Promise<AuthResult<HuaweiSignInResult>> {
    return this.callHuaweiAuth({
      authorizationCode: input.authorizationCode,
      state: input.state,
      ...(input.deviceId ? { deviceId: input.deviceId } : {}),
    });
  }

  async bindHuaweiToEmailAccount(input: HuaweiBindEmailInput): Promise<AuthResult<HuaweiSignInResult>> {
    return this.callHuaweiAuth({
      action: 'bind',
      authorizationCode: input.authorizationCode,
      state: input.state,
      email: input.email,
      password: input.password,
      ...(input.deviceId ? { deviceId: input.deviceId } : {}),
    });
  }

  /** 调 huawei-auth Edge Function 并把签发的会话写回 Supabase SDK */
  private async callHuaweiAuth(payload: Record<string, string>): Promise<AuthResult<HuaweiSignInResult>> {
    if (!this.huaweiAuth) {
      return { ok: false, error: { code: 'UNKNOWN', message: '当前版本未配置华为账号登录服务' } };
    }

    let response: Response;
    try {
      response = await fetch(`${this.huaweiAuth.url}/functions/v1/huawei-auth`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: this.huaweiAuth.anonKey,
          Authorization: `Bearer ${this.huaweiAuth.anonKey}`,
        },
        body: JSON.stringify(payload),
      });
    } catch {
      return { ok: false, error: { code: 'NETWORK', message: '网络异常，请稍后重试' } };
    }

    // 网关在函数未部署 / 未启动时返回 HTML 或纯文本，先按文本读取再尝试解析，
    // 避免把「服务不可用」笼统报成「服务返回异常」
    const rawText = await response.text().catch(() => '');
    let body: HuaweiAuthResponse | null = null;
    if (rawText) {
      try {
        body = JSON.parse(rawText) as HuaweiAuthResponse;
      } catch {
        body = null;
      }
    }

    if (!body) {
      const unavailable = response.status === 404 || response.status === 502 || response.status === 503;
      return {
        ok: false,
        error: {
          code: 'NETWORK',
          message: unavailable
            ? `华为账号登录服务未启用（HTTP ${response.status}），请在服务端部署并启动 huawei-auth 函数`
            : `华为账号登录服务返回异常（HTTP ${response.status}）`,
        },
      };
    }

    if (!response.ok || body.error || !body.accessToken || !body.userId) {
      const unavailable = response.status === 404 || response.status === 502 || response.status === 503;
      return {
        ok: false,
        error: {
          code: response.status >= 500 ? 'NETWORK' : 'UNKNOWN',
          message: unavailable
            ? `华为账号登录服务未启用（HTTP ${response.status}），请在服务端部署并启动 huawei-auth 函数`
            : body.error ?? '华为账号登录失败，请稍后重试',
        },
      };
    }

    // 把服务端签发的会话写回 Supabase SDK，后续 API 调用自动携带 Authorization
    const { error } = await this.supabase.auth.setSession({
      access_token: body.accessToken,
      refresh_token: body.refreshToken ?? '',
    });
    if (error) {
      return { ok: false, error: { code: 'UNKNOWN', message: `会话建立失败: ${error.message}` } };
    }

    return {
      ok: true,
      data: {
        account: {
          userId: body.userId,
          email: body.email ?? '',
          displayName: body.displayName ?? '华为用户',
          isNewUser: Boolean(body.isNewUser),
          profile: body.profile ?? null,
        },
        session: {
          userId: body.userId,
          email: body.email ?? '',
          accessToken: body.accessToken,
          refreshToken: body.refreshToken ?? '',
          expiresAt: body.expiresAt ?? 0,
        },
      },
    };
  }

  async saveEncryptionProfile(input: SaveEncryptionProfileInput): Promise<AuthResult<User>> {
    const profile: ProfileRow = {
      id: input.userId,
      email: input.email.toLowerCase(),
      display_name: input.displayName,
      salt: input.salt,
      password_check_envelope: input.passwordCheckEnvelope,
    };
    const { error } = await this.supabase.from('profiles').upsert(profile);
    if (error) {
      return { ok: false, error: { code: 'UNKNOWN', message: `档案写入失败: ${error.message}` } };
    }
    this.profileCache.set(input.userId, profile);
    return {
      ok: true,
      data: {
        id: input.userId,
        email: profile.email,
        displayName: input.displayName,
        salt: input.salt,
        passwordCheckEnvelope: input.passwordCheckEnvelope,
      },
    };
  }

  async sendPhoneBindingCode(phone: string): Promise<AuthResult<PhoneCodeResult>> {
    const { error } = await this.supabase.auth.updateUser({ phone });
    if (error) {
      if (/sms|provider|phone provider/i.test(error.message)) {
        return { ok: false, error: { code: 'UNKNOWN', message: '短信服务暂未配置，无法发送验证码' } };
      }
      return this.mapAuthError(error);
    }
    return { ok: true, data: {} };
  }

  async confirmPhoneBinding(phone: string, code: string): Promise<AuthResult<PhoneBindingResult>> {
    const { error } = await this.supabase.auth.verifyOtp({
      phone,
      token: code,
      type: 'phone_change',
    });
    if (error) return this.mapAuthError(error);
    return { ok: true, data: { phone } };
  }

  async sendEmailBindingCode(email: string): Promise<AuthResult<EmailCodeResult>> {
    const { error } = await this.supabase.auth.updateUser({
      email: email.trim().toLowerCase(),
    });
    if (error) {
      if (/smtp|email provider|rate limit/i.test(error.message)) {
        return { ok: false, error: { code: 'UNKNOWN', message: '邮件服务暂不可用，请稍后重试' } };
      }
      return this.mapAuthError(error);
    }
    return { ok: true, data: {} };
  }

  async confirmEmailBinding(email: string, code: string): Promise<AuthResult<EmailBindingResult>> {
    const normalized = email.trim().toLowerCase();
    const { data, error } = await this.supabase.auth.verifyOtp({
      email: normalized,
      token: code,
      type: 'email_change',
    });
    if (error) return this.mapAuthError(error);

    const updated = data.user?.email ?? normalized;
    // profiles 缓存里的邮箱同步更新，避免下次登录用旧邮箱命中失败
    const userId = data.user?.id;
    if (userId) {
      const cached = this.profileCache.get(userId);
      if (cached) cached.email = updated;
    }
    return { ok: true, data: { email: updated } };
  }

  async deleteAccount(): Promise<AuthResult<null>> {
    if (!this.huaweiAuth) {
      return { ok: false, error: { code: 'UNKNOWN', message: '当前版本未配置账号注销服务' } };
    }
    const { data: { session } } = await this.supabase.auth.getSession();
    if (!session) {
      return { ok: false, error: { code: 'UNKNOWN', message: '会话已失效，请重新登录' } };
    }

    let response: Response;
    try {
      response = await fetch(`${this.huaweiAuth.url}/functions/v1/huawei-auth`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: this.huaweiAuth.anonKey,
          Authorization: `Bearer ${this.huaweiAuth.anonKey}`,
        },
        body: JSON.stringify({ action: 'delete-account', accessToken: session.access_token }),
      });
    } catch {
      return { ok: false, error: { code: 'NETWORK', message: '网络异常，请稍后重试' } };
    }

    const raw = await response.text().catch(() => '');
    let body: { ok?: boolean; error?: string } | null = null;
    if (raw) {
      try {
        body = JSON.parse(raw) as { ok?: boolean; error?: string };
      } catch {
        body = null;
      }
    }
    if (!response.ok || body?.error) {
      return {
        ok: false,
        error: {
          code: response.status >= 500 ? 'NETWORK' : 'UNKNOWN',
          message: body?.error ?? `注销失败（HTTP ${response.status}）`,
        },
      };
    }

    // 服务端账号已删除，本地 SDK 会话不再有效
    await this.supabase.auth.signOut();
    this.profileCache.clear();
    return { ok: true, data: null };
  }

  async signOut(): Promise<void> {
    await this.supabase.auth.signOut();
    this.profileCache.clear();
  }

  async getCurrentUser(): Promise<User | null> {
    const { data, error } = await this.supabase.auth.getUser();
    if (error || !data.user) return null;
    const profile = await this.fetchProfile(data.user.id);
    if (!profile) return null;
    return this.toUser(data.user, profile);
  }

  async getSession(): Promise<Session | null> {
    const { data, error } = await this.supabase.auth.getSession();
    if (error || !data.session) return null;
    return this.toSession(data.session);
  }

  async refreshSession(): Promise<AuthResult<Session>> {
    const { data, error } = await this.supabase.auth.refreshSession();
    if (error) return this.mapAuthError(error);
    if (!data.session) return { ok: false, error: { code: 'UNKNOWN', message: '刷新未返回会话' } };
    return { ok: true, data: this.toSession(data.session) };
  }

  onAuthStateChange(listener: (session: Session | null) => void): () => void {
    const { data } = this.supabase.auth.onAuthStateChange((_event, session) => {
      listener(session ? this.toSession(session) : null);
    });
    return () => data.subscription.unsubscribe();
  }

  // ---------- 内部工具 ----------

  private async fetchProfile(userId: string): Promise<ProfileRow | null> {
    const cached = this.profileCache.get(userId);
    if (cached) return cached;
    return this.fetchProfileFresh(userId);
  }

  /** 跳过内存缓存直查 profiles，并回填内存缓存 */
  private async fetchProfileFresh(userId: string): Promise<ProfileRow | null> {
    const { data, error } = await this.supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .single();
    if (error || !data) return null;
    const profile = data as ProfileRow;
    this.profileCache.set(userId, profile);
    return profile;
  }

  /** 后台用服务端档案校准本地缓存；salt 一致才更新，防止异常档案污染 */
  private async syncLoginCache(
    userId: string,
    email: string,
    cachedSalt: string,
  ): Promise<void> {
    if (!this.loginCache) return;
    try {
      const profile = await this.fetchProfileFresh(userId);
      if (profile && profile.salt === cachedSalt) {
        await this.loginCache.set(email, {
          salt: profile.salt,
          envelope: profile.password_check_envelope,
          displayName: profile.display_name,
        });
      }
    } catch {
      // 校准失败不影响本次登录
    }
  }

  private toSession(s: SupabaseSession): Session {
    return {
      userId: s.user.id,
      email: s.user.email ?? '',
      accessToken: s.access_token,
      refreshToken: s.refresh_token,
      expiresAt: (s.expires_at ?? 0) * 1000,
    };
  }

  private toUser(u: SupabaseUser, profile: ProfileRow): User {
    return {
      id: u.id,
      email: u.email ?? profile.email,
      displayName: profile.display_name,
      salt: profile.salt,
      passwordCheckEnvelope: profile.password_check_envelope,
    };
  }

  private mapAuthError(e: AuthErrorLike): AuthResult<never> {
    // 网络错误：supabase-js 网络层失败时 status 为 0 / undefined
    if (e.status === 0 || e.status === undefined) {
      return { ok: false, error: { code: 'NETWORK', message: '网络异常，请稍后重试' } };
    }
    const code = e.code ?? '';
    if (code === 'invalid_credentials' || code === 'user_not_found') {
      return { ok: false, error: { code: 'INVALID_CREDENTIALS', message: '邮箱或密码错误' } };
    }
    if (code === 'user_already_exists' || code === 'email_exists' || code === 'email_taken') {
      return { ok: false, error: { code: 'USER_EXISTS', message: '该邮箱已注册' } };
    }
    if (code === 'weak_password') {
      return { ok: false, error: { code: 'UNKNOWN', message: '密码强度不足' } };
    }
    return { ok: false, error: { code: 'UNKNOWN', message: e.message } };
  }
}
