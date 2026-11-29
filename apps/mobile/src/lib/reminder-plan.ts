/**
 * P0-1 盘点提醒：设置模型与提醒计划生成（纯函数，无平台依赖）
 *
 * v0.7.0 起支持「多个提醒日」：
 * - 工资日（salary，默认每月 15 日，可改为 1-28 或每月最后一日）
 * - 月末（monthEnd，固定每月最后一日）
 * - 自定义提醒日（custom，可增删，日期 1-28 或每月最后一日）
 *
 * 计划 = 未来若干月、每个提醒日的「主提醒 + 重试提醒」日期链：
 * - 主提醒：该提醒日当月的设定时刻；
 * - 重试提醒：主提醒后每隔 retryIntervalDays 天一条，
 *   最晚不超过次月 10 日（RETRY_CUTOFF_DAY），也不进入该提醒日的下一次主提醒；
 * - 每条提醒带确定性 id（reminder:YYYY-MM:日期id:kind:YYYY-MM-DD），
 *   供 ReminderService 与原生端做 diff 调度/取消；
 * - 日期一律按用户本地时区计算，与盘点口径（inventory.monthKey）一致。
 */

export type ReminderDay = number | 'last'; // 1-28 或 'last'
export type ReminderDateType = 'salary' | 'monthEnd' | 'custom';

export interface ReminderDate {
  /** 稳定标识：工资日 'salary'、月末 'monthEnd'、自定义 'custom-<时间戳>' */
  id: string;
  type: ReminderDateType;
  day: ReminderDay;
}

export interface ReminderSettings {
  enabled: boolean;
  /** 提醒日列表；工资日与月末恒存在，自定义可增删 */
  dates: ReminderDate[];
  hour: number; // 0-23
  minute: number; // 0-59
  retryIntervalDays: number; // >=1
}

export const DEFAULT_REMINDER_DATES: ReminderDate[] = [
  { id: 'salary', type: 'salary', day: 15 },
  { id: 'monthEnd', type: 'monthEnd', day: 'last' },
];

export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = {
  enabled: false, // 由首次引导显式开启；未授权前不打扰
  dates: DEFAULT_REMINDER_DATES.map((d) => ({ ...d })),
  hour: 20,
  minute: 0,
  retryIntervalDays: 3,
};

/** 重试提醒最晚追到次月 10 日 */
export const RETRY_CUTOFF_DAY = 10;

export interface PlannedReminder {
  /** 确定性 id：reminder:<盘点月份>:<日期id>:<kind>:<触发日期>，用于调度 diff */
  id: string;
  fireAt: Date;
  /** 该提醒追踪的盘点月份 'YYYY-MM'（重试提醒可能落在次月） */
  month: string;
  kind: 'primary' | 'retry';
  /** 来源提醒日 id，供 UI 标注「（工资日）」等 */
  dateId: string;
}

/** 提醒日标题（设置页 / 下次提醒预览） */
export function reminderDateTitle(d: ReminderDate): string {
  if (d.type === 'salary') return '工资日';
  if (d.type === 'monthEnd') return '月末';
  return '自定义提醒';
}

/** 提醒日副标题（设置页行内说明） */
export function reminderDateHint(d: ReminderDate): string {
  if (d.type === 'salary') return '发薪后记账，可自定义日期';
  if (d.type === 'monthEnd') return '当月最后一笔余额核对';
  return '每月固定日期提醒';
}

/** 日期展示：每月 15 日 / 每月最后一日 */
export function formatReminderDay(day: ReminderDay): string {
  return day === 'last' ? '每月最后一日' : `每月 ${day} 日`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function dateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function reminderId(
  month: string,
  dateId: string,
  kind: PlannedReminder['kind'],
  fireAt: Date,
): string {
  return `reminder:${month}:${dateId}:${kind}:${dateKey(fireAt)}`;
}

/** 解析提醒日在某年某月的实际日期；'last' 取当月最后一天（28-31 自适应） */
export function resolveDayOfMonth(year: number, monthIndex: number, day: ReminderDay): number {
  if (day === 'last') return new Date(year, monthIndex + 1, 0).getDate();
  return day;
}

/**
 * 生成未来 monthsAhead 个月、所有提醒日的提醒日期链（只包含晚于 from 的时刻）。
 * 返回按触发时间升序。
 */
export function buildReminderPlan(
  settings: ReminderSettings,
  from: Date = new Date(),
  monthsAhead: number = 2,
): PlannedReminder[] {
  if (!settings.enabled || monthsAhead <= 0) return [];

  const interval = Math.max(1, Math.floor(settings.retryIntervalDays));
  const out: PlannedReminder[] = [];

  for (let i = 0; i < monthsAhead; i++) {
    const year = from.getFullYear();
    const monthIndex = from.getMonth() + i;

    for (const date of settings.dates) {
      // 归一化跨年（monthIndex 可 >11，Date 构造器自动进位）
      const primaryDay = resolveDayOfMonth(year, monthIndex, date.day);
      const primary = new Date(year, monthIndex, primaryDay, settings.hour, settings.minute, 0, 0);
      const month = `${primary.getFullYear()}-${pad2(primary.getMonth() + 1)}`;

      if (primary.getTime() > from.getTime()) {
        out.push({
          id: reminderId(month, date.id, 'primary', primary),
          fireAt: primary,
          month,
          kind: 'primary',
          dateId: date.id,
        });
      }

      // 重试链：cap = min(次月 10 日同时刻, 该提醒日次月主提醒时刻)
      const cutoff = new Date(year, monthIndex + 1, RETRY_CUTOFF_DAY, settings.hour, settings.minute, 0, 0);
      const nextPrimaryDay = resolveDayOfMonth(year, monthIndex + 1, date.day);
      const nextPrimary = new Date(
        year, monthIndex + 1, nextPrimaryDay, settings.hour, settings.minute, 0, 0,
      );

      const t = new Date(primary);
      t.setDate(t.getDate() + interval);
      while (t.getTime() <= cutoff.getTime() && t.getTime() < nextPrimary.getTime()) {
        if (t.getTime() > from.getTime()) {
          out.push({
            id: reminderId(month, date.id, 'retry', t),
            fireAt: new Date(t),
            month,
            kind: 'retry',
            dateId: date.id,
          });
        }
        t.setDate(t.getDate() + interval);
      }
    }
  }

  return out.sort((a, b) => a.fireAt.getTime() - b.fireAt.getTime());
}

const DATE_TYPES: ReminderDateType[] = ['salary', 'monthEnd', 'custom'];

function normalizeDay(v: unknown, fallback: ReminderDay): ReminderDay {
  if (v === 'last') return 'last';
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 28) return v;
  return fallback;
}

function normalizeDates(rawDates: unknown, legacyDayOfMonth: unknown): ReminderDate[] {
  const parsed: ReminderDate[] = [];

  if (Array.isArray(rawDates)) {
    for (const [index, item] of rawDates.entries()) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const type = DATE_TYPES.find((t) => t === r['type']);
      if (!type) continue;
      // 工资日 / 月末唯一，重复项丢弃
      if (type !== 'custom' && parsed.some((d) => d.type === type)) continue;

      const fallbackDay: ReminderDay = type === 'salary' ? 15 : type === 'monthEnd' ? 'last' : 1;
      const day = type === 'monthEnd' ? 'last' : normalizeDay(r['day'], fallbackDay);
      const rawId = typeof r['id'] === 'string' && r['id'].length > 0 ? r['id'] : '';
      const id = rawId && !parsed.some((d) => d.id === rawId) ? rawId : `${type}-${index}`;
      parsed.push({ id, type, day });
    }
  }

  // v0.6 单日期模型迁移：数字日视为工资日，'last' 保持默认工资日
  const legacySalaryDay: ReminderDay =
    typeof legacyDayOfMonth === 'number' &&
    Number.isInteger(legacyDayOfMonth) &&
    legacyDayOfMonth >= 1 &&
    legacyDayOfMonth <= 28
      ? legacyDayOfMonth
      : 15;

  const salary = parsed.find((d) => d.type === 'salary')
    ?? { id: 'salary', type: 'salary' as const, day: legacySalaryDay };
  const monthEnd = parsed.find((d) => d.type === 'monthEnd')
    ?? { id: 'monthEnd', type: 'monthEnd' as const, day: 'last' as const };
  const customs = parsed.filter((d) => d.type === 'custom');

  return [salary, monthEnd, ...customs];
}

/** 容忍脏数据的设置归一化：逐字段校验，非法值回落默认 */
export function normalizeSettings(raw: unknown): ReminderSettings {
  const d = DEFAULT_REMINDER_SETTINGS;
  if (!raw || typeof raw !== 'object') return normalizeSettings({});
  const r = raw as Record<string, unknown>;

  const intIn = (v: unknown, min: number, max: number, fallback: number): number =>
    typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fallback;

  return {
    enabled: typeof r['enabled'] === 'boolean' ? r['enabled'] : d.enabled,
    dates: normalizeDates(r['dates'], r['dayOfMonth']),
    hour: intIn(r['hour'], 0, 23, d.hour),
    minute: intIn(r['minute'], 0, 59, d.minute),
    retryIntervalDays: intIn(r['retryIntervalDays'], 1, 30, d.retryIntervalDays),
  };
}
