import type { Asset, AssetSnapshot, AssetType, Visibility } from '@family-wealth/shared-types';
import { ReminderService, StubReminderBackend } from '../services/reminder-service';
import { saveReminderSettings } from '../services/reminder-settings';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ReminderSettings } from '../lib/reminder-plan';

const USER = 'user-1';

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: 'asset-1',
    familyId: 'fam-1',
    ownerId: USER,
    type: 'bank_deposit' as AssetType,
    name: '测试账户',
    currentAmount: 100_000,
    currency: 'CNY',
    visibility: 'family' as Visibility,
    details: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

function makeSnapshot(assetId: string, capturedAt: string): AssetSnapshot {
  return {
    id: `snap-${assetId}-${capturedAt}`,
    assetId,
    familyId: 'fam-1',
    amount: 100_000,
    currency: 'CNY',
    capturedAt,
    source: 'manual',
  };
}

function settings(overrides: Partial<ReminderSettings> = {}): ReminderSettings {
  return {
    enabled: true,
    dates: [
      { id: 'salary', type: 'salary', day: 15 },
      { id: 'monthEnd', type: 'monthEnd', day: 'last' },
    ],
    hour: 20,
    minute: 0,
    retryIntervalDays: 3,
    ...overrides,
  };
}

// 每次测试前重置 AsyncStorage，隔离状态
beforeEach(async () => {
  await (AsyncStorage as any).__reset();
});

describe('ReminderService（编排层）', () => {
  it('设置未启用时不调度任何提醒', async () => {
    const svc = new ReminderService();
    const stub = new StubReminderBackend();
    svc.backend = stub;
    await svc.refresh([makeAsset()], [], USER);
    expect(stub.scheduled.size).toBe(0);
  });

  it('启用后：未完成盘点 → 调度未来 N 个月的各提醒日主提醒和重试', async () => {
    await saveReminderSettings(settings());
    const svc = new ReminderService();
    const stub = new StubReminderBackend();
    svc.backend = stub;
    await svc.refresh([makeAsset()], [], USER);
    // monthsAhead=3；若当月提醒日已过则当月主提醒被过滤，至少还有 2 个未来主提醒
    const ids = svc.getScheduledIds();
    const primaries = ids.filter((id) => id.includes(':primary:'));
    expect(primaries.length).toBeGreaterThanOrEqual(2);
    // 工资日与月末两条链都在调度
    expect(ids.some((id) => id.includes(':salary:'))).toBe(true);
    expect(ids.some((id) => id.includes(':monthEnd:'))).toBe(true);
    expect(stub.scheduled.size).toBeGreaterThan(0);
  });

  it('当月已完成盘点时，当月所有提醒日的提醒被过滤，但仍调度后续月份', async () => {
    await saveReminderSettings(settings());
    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const a = makeAsset();
    const snap = makeSnapshot(a.id, now.toISOString()); // 当月快照

    const svc = new ReminderService();
    const stub = new StubReminderBackend();
    svc.backend = stub;
    await svc.refresh([a], [snap], USER);

    // 当月主提醒被过滤，但次月、下下月仍存在
    const ids = svc.getScheduledIds();
    expect(ids.every((id) => !id.includes(currentMonth))).toBe(true);
    const future = ids.filter((id) => !id.includes(currentMonth));
    expect(future.length).toBeGreaterThan(0);
  });

  it('设置变更后立即重新调度（diff）', async () => {
    await saveReminderSettings(settings());
    const svc = new ReminderService();
    const stub = new StubReminderBackend();
    svc.backend = stub;
    await svc.refresh([makeAsset()], [], USER);
    const firstIds = new Set(svc.getScheduledIds());

    // 工资日 15 → 20，时间 20:00 → 21:00 → 全部 ID 应变化
    await svc.updateSettings({
      enabled: true,
      dates: [
        { id: 'salary', type: 'salary', day: 20 },
        { id: 'monthEnd', type: 'monthEnd', day: 'last' },
      ],
      hour: 21,
      minute: 0,
      retryIntervalDays: 3,
    });
    const secondIds = new Set(svc.getScheduledIds());
    // 应有新增（新日期）和取消（旧日期）
    expect([...secondIds].some((id) => !firstIds.has(id))).toBe(true);
  });

  it('新增自定义提醒日后参与调度，删除后取消', async () => {
    await saveReminderSettings(settings());
    const svc = new ReminderService();
    const stub = new StubReminderBackend();
    svc.backend = stub;
    await svc.refresh([makeAsset()], [], USER);
    expect(svc.getScheduledIds().some((id) => id.includes(':custom-1:'))).toBe(false);

    await svc.updateSettings(settings({
      dates: [
        { id: 'salary', type: 'salary', day: 15 },
        { id: 'monthEnd', type: 'monthEnd', day: 'last' },
        { id: 'custom-1', type: 'custom', day: 8 },
      ],
    }));
    expect(svc.getScheduledIds().some((id) => id.includes(':custom-1:'))).toBe(true);

    await svc.updateSettings(settings());
    expect(svc.getScheduledIds().some((id) => id.includes(':custom-1:'))).toBe(false);
  });

  it('登出时取消全部提醒', async () => {
    await saveReminderSettings(settings());
    const svc = new ReminderService();
    const stub = new StubReminderBackend();
    svc.backend = stub;
    await svc.refresh([makeAsset()], [], USER);
    expect(stub.scheduled.size).toBeGreaterThan(0);

    await svc.onLogout();
    expect(stub.scheduled.size).toBe(0);
    expect(svc.getScheduledIds()).toEqual([]);
  });

  it('App 回前台时重新对齐调度（模拟时间跨天）', async () => {
    await saveReminderSettings(settings());
    const svc = new ReminderService();
    const stub = new StubReminderBackend();
    svc.backend = stub;
    await svc.refresh([makeAsset()], [], USER);

    // 用户完成盘点 → 触发回前台
    const now = new Date();
    const snap = makeSnapshot('asset-1', now.toISOString());
    await svc.onAppForeground([makeAsset()], [snap], USER);

    // 当月已完成 → 调度集合应变（当月 ID 被过滤）
    const after = svc.getScheduledIds();
    const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    expect(after.every((id) => !id.includes(currentMonth))).toBe(true);
  });
});
