/**
 * 邮箱绑定 / 更换底部弹层（v0.7.0，替换原手机号绑定）
 *
 * 验证码走 Supabase Email OTP（updateUser → verifyOtp）；
 * 绑定成功后由调用方同步内存用户与本地档案。
 */

import { COLORS } from '../theme';
import { SERIF_CN_TEXT } from '../typography';
import { useEffect, useRef, useState } from 'react';
import {
  Alert, Keyboard, KeyboardAvoidingView, Modal, ScrollView, TextInput, TouchableOpacity, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Spinner, Text, XStack, YStack } from 'tamagui';
import { getAuthClient } from '@family-wealth/api';
import { isValidEmail, maskEmail } from '../services/email';

interface Props {
  visible: boolean;
  currentEmail: string | null;
  onClose: () => void;
  onSaved: (email: string) => void;
}

const INPUT_STYLE = {
  flex: 1,
  fontSize: 14,
  color: COLORS.text,
  paddingVertical: 0,
} as const;

export function EmailBindingSheet({ visible, currentEmail, onClose, onSaved }: Props) {
  const insets = useSafeAreaInsets();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 验证码对应的邮箱：发送后若用户改了邮箱，旧验证码必然校验失败
  const [sentTo, setSentTo] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (visible) {
      setEmail('');
      setCode('');
      setError(null);
      setCountdown(0);
      setSentTo(null);
    }
  }, [visible]);

  const close = () => {
    Keyboard.dismiss();
    onClose();
  };

  useEffect(() => {
    if (countdown <= 0) {
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
      return;
    }
    timerRef.current = setInterval(() => {
      setCountdown((v) => Math.max(0, v - 1));
    }, 1000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
    };
  }, [countdown > 0]);

  const handleSendCode = async () => {
    if (sending || countdown > 0) return;
    if (!isValidEmail(email)) {
      setError('请输入正确的邮箱地址');
      return;
    }
    const target = email.trim().toLowerCase();
    setError(null);
    setSending(true);
    try {
      const result = await getAuthClient().sendEmailBindingCode(target);
      if (!result.ok) {
        setError(result.error?.message ?? '验证码发送失败');
        return;
      }
      setSentTo(target);
      setCode('');
      setCountdown(60);
      Keyboard.dismiss();
      if (result.data?.devCode) {
        // 本地兜底实现（无邮件网关）直接回填，便于联调
        setCode(result.data.devCode);
        Alert.alert('验证码已发送', `开发模式验证码：${result.data.devCode}`);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  const handleSave = async () => {
    if (saving) return;
    Keyboard.dismiss();
    if (!isValidEmail(email)) {
      setError('请输入正确的邮箱地址');
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setError('请输入邮件中的 6 位数字验证码');
      return;
    }
    if (sentTo && sentTo !== email.trim().toLowerCase()) {
      setError('邮箱已修改，请重新获取验证码');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const result = await getAuthClient().confirmEmailBinding(email.trim(), code);
      if (!result.ok || !result.data) {
        const message = result.error?.message ?? '验证码校验失败';
        // 验证码错误 / 失效（GoTrue otp_expired）时清空并允许立即重发，
        // 避免用户反复提交同一个旧验证码
        if (/token|expired|invalid|验证码/i.test(message)) {
          setCode('');
          setCountdown(0);
          setError('验证码不正确或已失效，请重新发送（以最新一封邮件为准）');
        } else {
          setError(message);
        }
        return;
      }
      onSaved(result.data.email);
      close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const emailChanged = sentTo !== null && sentTo !== email.trim().toLowerCase();
  const canSave = isValidEmail(email) && /^\d{6}$/.test(code) && !emailChanged;
  const hintText = emailChanged
    ? '邮箱已修改，请重新获取验证码'
    : sentTo
      ? `验证码已发送至 ${maskEmail(sentTo)}，15 分钟内有效，请以最新一封邮件为准`
      : '验证码 15 分钟内有效；请以最新一封邮件为准';
  const hintColor = emailChanged ? COLORS.warning : sentTo ? COLORS.goldDeep : COLORS.faint;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <View style={{ flex: 1, backgroundColor: 'rgba(7,42,31,0.52)', justifyContent: 'flex-end' }}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={close} />
          <YStack
            backgroundColor={COLORS.surface}
            borderTopLeftRadius={24}
            borderTopRightRadius={24}
            paddingHorizontal="$lg"
            paddingTop="$lg"
            paddingBottom={32 + insets.bottom}
          >
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              style={{ flexShrink: 1 }}
            >
            <View style={{
              width: 36, height: 4, borderRadius: 2, backgroundColor: COLORS.hairline,
              alignSelf: 'center', marginBottom: 16,
            }} />
            <Text
              fontSize={17}
              fontWeight="700"
              color={COLORS.text}
              textAlign="center"
              style={SERIF_CN_TEXT}
              letterSpacing={1}
            >
              绑定邮箱
            </Text>
            <Text fontSize={11} color={COLORS.faint} textAlign="center" marginTop={6} marginBottom="$md">
              邮箱用于登录与找回账号，更换后需重新登录
            </Text>

            <YStack>
              {/* 当前邮箱 */}
              <XStack
                minHeight={48}
                alignItems="center"
                borderBottomWidth={1}
                borderBottomColor={COLORS.divider}
              >
                <Text fontSize={11} color={COLORS.sub} width={60}>当前邮箱</Text>
                <Text flex={1} fontSize={14} color={COLORS.text}>
                  {currentEmail ? maskEmail(currentEmail) : '—'}
                </Text>
              </XStack>

              {/* 新邮箱 */}
              <XStack
                minHeight={48}
                alignItems="center"
                borderBottomWidth={1}
                borderBottomColor={COLORS.divider}
              >
                <Text fontSize={11} color={COLORS.sub} width={60}>新邮箱</Text>
                <TextInput
                  value={email}
                  onChangeText={(v) => {
                    setEmail(v);
                    setError(null);
                  }}
                  placeholder="请输入新邮箱地址"
                  placeholderTextColor={COLORS.faint}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="email"
                  style={INPUT_STYLE}
                />
              </XStack>

              {/* 验证码 */}
              <XStack minHeight={48} alignItems="center" borderBottomWidth={1} borderBottomColor={COLORS.divider}>
                <Text fontSize={11} color={COLORS.sub} width={60}>验证码</Text>
                <TextInput
                  value={code}
                  onChangeText={(v) => {
                    setCode(v.replace(/\D/g, '').slice(0, 6));
                    setError(null);
                  }}
                  placeholder="6 位数字验证码"
                  placeholderTextColor={COLORS.faint}
                  keyboardType="number-pad"
                  maxLength={6}
                  autoComplete="off"
                  importantForAutofill="no"
                  style={INPUT_STYLE}
                />
                <TouchableOpacity onPress={handleSendCode} disabled={sending || countdown > 0}>
                  <View style={{
                    height: 30, paddingHorizontal: 10, borderRadius: 8,
                    backgroundColor: countdown > 0 ? COLORS.divider : 'rgba(198,161,91,0.12)',
                    alignItems: 'center', justifyContent: 'center',
                  }}>
                    {sending ? (
                      <Spinner color={COLORS.goldDeep} size="small" />
                    ) : (
                      <Text fontSize={12} color={countdown > 0 ? COLORS.faint : COLORS.goldDeep} fontWeight="600">
                        {countdown > 0 ? `${countdown}s 后重发` : '发送验证码'}
                      </Text>
                    )}
                  </View>
                </TouchableOpacity>
              </XStack>
            </YStack>

            <Text fontSize={10.5} color={hintColor} marginTop={8} lineHeight={16}>
              {hintText}
            </Text>

            {error && (
              <Text fontSize={11} color={COLORS.danger} marginTop="$sm">{error}</Text>
            )}

            <Button
              height={48}
              fontSize={15}
              fontWeight="700"
              marginTop="$lg"
              backgroundColor="$primary"
              color={COLORS.surface}
              onPress={handleSave}
              disabled={saving || !canSave}
              opacity={canSave ? 1 : 0.4}
              {...(saving ? { icon: <Spinner color={COLORS.surface} /> } : {})}
            >
              {saving ? '保存中...' : '确认绑定'}
            </Button>
            <Button
              height={44}
              fontSize={14}
              fontWeight="500"
              marginTop="$xs"
              backgroundColor="transparent"
              color={COLORS.sub}
              onPress={close}
            >
              取消
            </Button>
            </ScrollView>
          </YStack>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
