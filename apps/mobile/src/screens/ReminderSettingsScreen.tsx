/**
 * 盘点提醒设置页（P0-1，v0.7.0 多提醒日）
 *
 * - 开 / 关总开关；
 * - 提醒日列表：工资日（可改日期）、月末（固定最后一日）、可增删的自定义提醒日；
 *   点击工资日 / 自定义行 → 底部「选择提醒日」弹层（1-28 + 每月最后一日）；
 * - 所有提醒日共用同一提醒时间与重试频率（预设档位，避开时间选择器的平台差异）；
 * - 展示通知权限状态，被拒时引导去系统设置开启；
 * - 底部展示「下次提醒」预览（来自 buildReminderPlan 当前计划）。
 */

import { COLORS } from '../theme';
import { FONT } from '../typography';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { useAppNavigation } from '../lib/navigation';
import {
  DEFAULT_REMINDER_SETTINGS,
  buildReminderPlan,
  formatReminderDay,
  reminderDateHint,
  reminderDateTitle,
  type ReminderDate,
  type ReminderDateType,
  type ReminderDay,
  type ReminderSettings,
} from '../lib/reminder-plan';
import { reminderService } from '../services/reminder-service';
import { reminderBackend } from '../services/reminder-backend';

const TIME_OPTIONS: { label: string; hour: number; minute: number }[] = [
  { label: '08:00', hour: 8, minute: 0 },
  { label: '12:00', hour: 12, minute: 0 },
  { label: '20:00', hour: 20, minute: 0 },
  { label: '21:00', hour: 21, minute: 0 },
  { label: '22:00', hour: 22, minute: 0 },
];

const RETRY_OPTIONS: { label: string; value: number }[] = [
  { label: '每天', value: 1 },
  { label: '每 2 天', value: 2 },
  { label: '每 3 天', value: 3 },
  { label: '每 5 天', value: 5 },
  { label: '每 7 天', value: 7 },
];

/** 1-28 按 7 列分组，避免依赖屏幕宽度做百分比布局 */
const DAY_ROWS: number[][] = Array.from({ length: 4 }, (_, row) =>
  Array.from({ length: 7 }, (_, col) => row * 7 + col + 1),
);

function formatNext(s: ReminderSettings): string {
  if (!s.enabled) return '—';
  const first = buildReminderPlan(s, new Date(), 2)[0];
  if (!first) return '—';
  const d = first.fireAt;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const source = s.dates.find((x) => x.id === first.dateId);
  const suffix = source
    ? `（${reminderDateTitle(source)}${first.kind === 'retry' ? ' · 补提醒' : ''}）`
    : '';
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${hh}:${mm}${suffix}`;
}

export default function ReminderSettingsScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useAppNavigation();
  const [settings, setSettings] = useState<ReminderSettings>(DEFAULT_REMINDER_SETTINGS);
  const [permission, setPermission] = useState<'granted' | 'denied' | 'unknown'>('unknown');
  const [pickerId, setPickerId] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      await reminderService.init();
      setSettings(reminderService.getSettings() ?? DEFAULT_REMINDER_SETTINGS);
      setPermission(await reminderBackend.getPermissionStatus());
    })();
  }, []);

  const update = useCallback((patch: Partial<ReminderSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      void reminderService.updateSettings(next);
      return next;
    });
  }, []);

  const updateDates = useCallback(
    (dates: ReminderDate[]) => update({ dates }),
    [update],
  );

  const setDay = useCallback(
    (id: string, day: ReminderDay) => {
      updateDates(settings.dates.map((d) => (d.id === id ? { ...d, day } : d)));
    },
    [settings.dates, updateDates],
  );

  const addDate = useCallback(() => {
    const id = `custom-${Date.now()}`;
    updateDates([...settings.dates, { id, type: 'custom', day: 1 }]);
    setPickerId(id);
  }, [settings.dates, updateDates]);

  const removeDate = useCallback(
    (id: string) => updateDates(settings.dates.filter((d) => d.id !== id)),
    [settings.dates, updateDates],
  );

  const toggleEnabled = useCallback(
    async (enabled: boolean) => {
      if (enabled) {
        // 开启时先确保通知权限
        const granted = await reminderBackend.requestPermission();
        setPermission(await reminderBackend.getPermissionStatus());
        if (!granted) return; // 未授权不打开开关
      }
      update({ enabled });
    },
    [update],
  );

  const pickerDate = useMemo(
    () => settings.dates.find((d) => d.id === pickerId) ?? null,
    [settings.dates, pickerId],
  );

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {/* 顶部返回 */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()}>
          <Text style={styles.backText}>‹</Text>
        </TouchableOpacity>
        <Text style={styles.title}>盘点提醒</Text>
        <View style={styles.backBtn} />
      </View>

      <ScrollView contentContainerStyle={styles.body}>
        {/* 权限提示 */}
        {permission === 'denied' ? (
          <TouchableOpacity
            style={styles.permBanner}
            onPress={() => void reminderBackend.openSystemSettings()}
          >
            <Text style={styles.permText}>
              通知权限未开启，提醒无法送达。点此去系统设置开启 ›
            </Text>
          </TouchableOpacity>
        ) : null}

        {/* 总开关 */}
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>盘点提醒</Text>
              <Text style={styles.rowDesc}>到点提醒你给各账户记一笔余额</Text>
            </View>
            <Switch value={settings.enabled} onValueChange={(v) => void toggleEnabled(v)} />
          </View>
        </View>

        {settings.enabled ? (
          <>
            {/* 提醒日期 */}
            <View style={styles.sectionHead}>
              <Text style={styles.sectionHeadLabel}>提醒日期</Text>
              <Text style={styles.sectionCount}>{settings.dates.length} 个</Text>
            </View>
            <View style={styles.card}>
              {settings.dates.map((d, index) => (
                <View
                  key={d.id}
                  style={[
                    styles.dateRow,
                    index === settings.dates.length - 1 && styles.dateRowLast,
                  ]}
                >
                  <TouchableOpacity
                    style={styles.dateRowMain}
                    activeOpacity={d.type === 'monthEnd' ? 1 : 0.6}
                    disabled={d.type === 'monthEnd'}
                    onPress={() => setPickerId(d.id)}
                  >
                    <View
                      style={[
                        styles.iconChip,
                        d.type === 'salary' ? styles.chipGold : styles.chipInk,
                      ]}
                    >
                      <DateIcon type={d.type} tint={d.type === 'salary' ? COLORS.goldDeep : COLORS.ink} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.dateTitle}>{reminderDateTitle(d)}</Text>
                      <Text style={styles.dateHint}>{reminderDateHint(d)}</Text>
                    </View>
                    <Text style={styles.dateDay}>{formatReminderDay(d.day)}</Text>
                    {d.type === 'monthEnd' ? null : <Chevron />}
                  </TouchableOpacity>

                  {d.type === 'custom' ? (
                    <TouchableOpacity
                      style={styles.removeBtn}
                      hitSlop={10}
                      onPress={() => removeDate(d.id)}
                    >
                      <Text style={styles.removeText}>×</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              ))}
            </View>

            <TouchableOpacity style={styles.addBtn} activeOpacity={0.7} onPress={addDate}>
              <Text style={styles.addPlus}>＋</Text>
              <Text style={styles.addText}>添加提醒日</Text>
            </TouchableOpacity>
            <Text style={styles.footnote}>
              工资日、月末可同时启用；每个提醒日每月各提醒一次
            </Text>

            {/* 提醒时间 */}
            <Text style={styles.sectionLabel}>提醒时间</Text>
            <View style={styles.card}>
              <View style={styles.chipsWrap}>
                {TIME_OPTIONS.map((o) => (
                  <Chip
                    key={o.label}
                    label={o.label}
                    active={settings.hour === o.hour && settings.minute === o.minute}
                    onPress={() => update({ hour: o.hour, minute: o.minute })}
                  />
                ))}
              </View>
              <Text style={styles.footnote}>所有提醒日共用同一提醒时间</Text>
            </View>

            {/* 重试频率 */}
            <Text style={styles.sectionLabel}>未完成时重复提醒</Text>
            <View style={styles.card}>
              <View style={styles.chipsWrap}>
                {RETRY_OPTIONS.map((o) => (
                  <Chip
                    key={o.value}
                    label={o.label}
                    active={settings.retryIntervalDays === o.value}
                    onPress={() => update({ retryIntervalDays: o.value })}
                  />
                ))}
              </View>
              <Text style={styles.footnote}>最晚持续到次月 10 日；当月完成盘点后自动停止</Text>
            </View>

            {/* 下次提醒预览 */}
            <View style={styles.nextBox}>
              <View style={styles.nextIcon}>
                <Svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke={COLORS.goldDeep} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
                  <Path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6Z" />
                  <Path d="M10 20a2 2 0 0 0 4 0" />
                </Svg>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.nextLabel}>下次提醒</Text>
                <Text style={styles.nextText}>{formatNext(settings)}</Text>
              </View>
            </View>
          </>
        ) : (
          <View style={styles.disabledHint}>
            <Text style={styles.disabledText}>
              开启后可设置工资日、月末等多个提醒日，{'\n'}到点提醒你更新账户余额
            </Text>
          </View>
        )}
      </ScrollView>

      {/* 选择提醒日弹层 */}
      <Modal
        visible={pickerDate !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setPickerId(null)}
      >
        <View style={styles.sheetMask}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setPickerId(null)} />
          <View style={[styles.sheet, { paddingBottom: 28 + insets.bottom }]}>
            <View style={styles.sheetHandle} />
            <Text style={styles.sheetTitle}>选择提醒日</Text>
            <Text style={styles.sheetDesc}>每月固定日期，2 月等短月自动取当月最后一日</Text>

            <View style={styles.dayGrid}>
              {DAY_ROWS.map((row, rowIndex) => (
                <View key={rowIndex} style={styles.dayRow}>
                  {row.map((day) => {
                    const active = pickerDate?.day === day;
                    return (
                      <TouchableOpacity
                        key={day}
                        style={[styles.dayCell, active && styles.dayCellActive]}
                        onPress={() => {
                          if (pickerDate) setDay(pickerDate.id, day);
                          setPickerId(null);
                        }}
                      >
                        <Text style={[styles.dayText, active && styles.dayTextActive]}>{day}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              ))}
              <TouchableOpacity
                style={[
                  styles.monthEndCell,
                  pickerDate?.day === 'last' && styles.dayCellActive,
                ]}
                onPress={() => {
                  if (pickerDate) setDay(pickerDate.id, 'last');
                  setPickerId(null);
                }}
              >
                <Text
                  style={[styles.dayText, pickerDate?.day === 'last' && styles.dayTextActive]}
                >
                  每月最后一日
                </Text>
              </TouchableOpacity>
            </View>

            <TouchableOpacity style={styles.cancelBtn} onPress={() => setPickerId(null)}>
              <Text style={styles.cancelText}>取消</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function DateIcon({ type, tint }: { type: ReminderDateType; tint: string }) {
  return (
    <Svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke={tint}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {type === 'salary' ? (
        <>
          <Rect x="3" y="6" width="18" height="14" rx="3" />
          <Path d="M3 10h18" />
          <Circle cx="16.5" cy="15" r="1.2" />
        </>
      ) : (
        <>
          <Rect x="3" y="4" width="18" height="18" rx="2" />
          <Path d="M16 2v4M8 2v4M3 10h18" />
        </>
      )}
    </Svg>
  );
}

function Chevron() {
  return (
    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke={COLORS.faint} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <Path d="m9 18 6-6-6-6" />
    </Svg>
  );
}

function Chip({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity
      style={[styles.chip, active && styles.chipActive]}
      onPress={onPress}
      activeOpacity={0.7}
    >
      <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.paper },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  backBtn: { width: 40, height: 40, justifyContent: 'center', alignItems: 'center' },
  backText: { fontSize: 30, color: COLORS.text, marginTop: -4 },
  title: { fontSize: 17, fontWeight: '700', color: COLORS.text, fontFamily: FONT.serifCn, letterSpacing: 1 },
  body: { padding: 16, paddingBottom: 40 },
  permBanner: {
    backgroundColor: COLORS.warningWash,
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
  },
  permText: { fontSize: 13, color: COLORS.goldDeep, lineHeight: 18 },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.hairlineSoft,
    paddingHorizontal: 16,
    paddingVertical: 4,
    marginBottom: 4,
  },
  rowBetween: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12 },
  rowTitle: { fontSize: 15, fontWeight: '600', color: COLORS.text },
  rowDesc: { fontSize: 12, color: COLORS.sub, marginTop: 4 },

  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 16,
    marginBottom: 6,
    paddingHorizontal: 4,
  },
  sectionLabel: {
    fontSize: 10,
    color: COLORS.faint,
    letterSpacing: 2,
    marginTop: 16,
    marginBottom: 6,
    paddingLeft: 4,
  },
  sectionHeadLabel: { fontSize: 10, color: COLORS.faint, letterSpacing: 2 },
  sectionCount: { fontSize: 10, color: COLORS.goldDeep },

  dateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  dateRowLast: { borderBottomWidth: 0 },
  dateRowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  iconChip: {
    width: 34,
    height: 34,
    borderRadius: 11,
    justifyContent: 'center',
    alignItems: 'center',
  },
  chipInk: { backgroundColor: 'rgba(11,61,46,0.08)' },
  chipGold: { backgroundColor: 'rgba(198,161,91,0.14)' },
  dateTitle: { fontSize: 13.5, fontWeight: '500', color: COLORS.text },
  dateHint: { fontSize: 11, color: COLORS.faint, marginTop: 2 },
  dateDay: { fontSize: 12.5, color: COLORS.sub },
  removeBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(180,69,60,0.07)',
    justifyContent: 'center',
    alignItems: 'center',
    marginLeft: 8,
  },
  removeText: { fontSize: 15, lineHeight: 17, color: COLORS.danger },

  addBtn: {
    marginTop: 10,
    height: 44,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: COLORS.mintLine,
    backgroundColor: 'rgba(11,61,46,0.02)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  addPlus: { fontSize: 15, color: COLORS.inkSoft },
  addText: { fontSize: 13, color: COLORS.inkSoft },

  chipsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 10, paddingBottom: 4 },
  chip: {
    height: 36,
    paddingHorizontal: 14,
    borderRadius: 18,
    backgroundColor: COLORS.divider,
    justifyContent: 'center',
    alignItems: 'center',
  },
  chipActive: { backgroundColor: COLORS.ink },
  chipText: { fontSize: 13, color: COLORS.text },
  chipTextActive: { color: COLORS.surface, fontWeight: '600' },
  footnote: { fontSize: 10.5, color: COLORS.faint, marginTop: 6, marginBottom: 8, paddingLeft: 4, lineHeight: 16 },

  nextBox: {
    marginTop: 16,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 16,
    backgroundColor: COLORS.inkWash,
    borderWidth: 1,
    borderColor: 'rgba(198,161,91,0.22)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  nextIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: 'rgba(198,161,91,0.16)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  nextLabel: { fontSize: 10, color: COLORS.faint, letterSpacing: 1 },
  nextText: { fontSize: 13, fontWeight: '500', color: COLORS.inkSoft, marginTop: 2 },

  disabledHint: {
    marginTop: 12,
    paddingHorizontal: 16,
    paddingVertical: 24,
    borderRadius: 16,
    backgroundColor: 'rgba(11,61,46,0.04)',
  },
  disabledText: { fontSize: 12.5, color: COLORS.sub, lineHeight: 20, textAlign: 'center' },

  sheetMask: { flex: 1, backgroundColor: 'rgba(7,42,31,0.52)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: COLORS.surface,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 20,
  },
  sheetHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: COLORS.hairline,
    alignSelf: 'center',
    marginBottom: 16,
  },
  sheetTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT.serifCn,
    letterSpacing: 1,
    textAlign: 'center',
  },
  sheetDesc: { fontSize: 11, color: COLORS.faint, textAlign: 'center', marginTop: 6, marginBottom: 16 },
  dayGrid: { gap: 8 },
  dayRow: { flexDirection: 'row', gap: 8, justifyContent: 'space-between' },
  dayCell: {
    flex: 1,
    height: 38,
    borderRadius: 12,
    backgroundColor: COLORS.divider,
    justifyContent: 'center',
    alignItems: 'center',
  },
  dayCellActive: { backgroundColor: COLORS.ink },
  dayText: { fontSize: 13.5, color: COLORS.text },
  dayTextActive: { color: COLORS.surface, fontWeight: '600' },
  monthEndCell: {
    height: 42,
    borderRadius: 12,
    backgroundColor: COLORS.divider,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cancelBtn: {
    height: 44,
    borderRadius: 16,
    backgroundColor: COLORS.divider,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 16,
  },
  cancelText: { fontSize: 14, color: COLORS.sub },
});
