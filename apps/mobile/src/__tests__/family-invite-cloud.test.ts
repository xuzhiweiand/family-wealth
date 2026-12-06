/**
 * 云端邀请链路回归测试
 *
 * 覆盖 v0.7.2 修复的线上故障：invites 行落库时必须沿用客户端生成的 inviteId。
 * FDK 的 HKDF info 与 AAD 都绑定 inviteId，若数据库另生成 id，领取方解封必失败。
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { fromBase64, generateFDK, unwrapFDKFromInvite } from '@family-wealth/crypto';
import { SupabaseFamilyGateway } from '../services/family-supabase';

/** 复刻网关内的容器 → EncryptedRecord 解析 */
function containerToRecord(b64: string) {
  const p = JSON.parse(new TextDecoder().decode(fromBase64(b64))) as {
    v: number; iv: string; tag: string; ct: string;
  };
  return {
    version: 1 as const,
    iv: fromBase64(p.iv),
    authTag: fromBase64(p.tag),
    ciphertext: fromBase64(p.ct),
  };
}

function makeFakeClient() {
  const inserted: Record<string, unknown>[] = [];
  const client = {
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        inserted.push(row);
        return Promise.resolve({ error: null });
      },
    }),
  } as unknown as SupabaseClient;
  return { client, inserted };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('SupabaseFamilyGateway.createFamilyInvite', () => {
  it('落库行携带客户端 inviteId，且能被该 id 解封回原 FDK', async () => {
    const { client, inserted } = makeFakeClient();
    const gw = new SupabaseFamilyGateway(client);
    const fdk = generateFDK();

    const out = await gw.createFamilyInvite({ familyId: 'fam-1', createdBy: 'user-1', fdk });

    expect(inserted).toHaveLength(1);
    const row = inserted[0]! as {
      id: string; salt: string; wrapped_fdk: string; code_hash: string;
    };

    // 关键断言：id 必须是客户端生成并参与加密的那个 uuid
    expect(row.id).toMatch(UUID_RE);

    // 复刻领取方：用落库材料 + 明文码 + 落库 id 解封
    const recovered = unwrapFDKFromInvite(
      containerToRecord(row.wrapped_fdk),
      out.code,
      fromBase64(row.salt),
      row.id,
    );
    expect(Array.from(recovered)).toEqual(Array.from(fdk));
  });

  it('换用另一个 id 解封必须失败（证明 id 绑定不可省略）', async () => {
    const { client, inserted } = makeFakeClient();
    const gw = new SupabaseFamilyGateway(client);
    const fdk = generateFDK();

    const out = await gw.createFamilyInvite({ familyId: 'fam-1', createdBy: 'user-1', fdk });
    const row = inserted[0]! as { salt: string; wrapped_fdk: string };

    expect(() => unwrapFDKFromInvite(
      containerToRecord(row.wrapped_fdk),
      out.code,
      fromBase64(row.salt),
      '00000000-0000-4000-8000-000000000000',
    )).toThrow();
  });
});
