/**
 * 应用根组件（bare RN）
 *
 * - bootstrap 注入 AuthClient/Repositories
 * - TamaguiProvider 注入设计令牌
 * - 登录态驱动导航树：未 boot（hydrate 未完成）显示启动色屏；
 *   authenticated → 主 Stack；否则 → Login。
 *   注意：登录提交中 auth status 也会短暂变为 'loading'，因此用本地
 *   booted 标记区分「首次 hydrate」与「登录请求中」，避免登录页被卸载。
 */

import { useEffect, useState } from 'react';
import { AppState, Platform, StatusBar, View } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createStackNavigator } from '@react-navigation/stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { TamaguiProvider } from 'tamagui';
import { config } from './tamagui.config';
import { bootstrap } from './src/services/bootstrap';
import { useAuthStore } from './src/stores/auth-store';
import { useFamilyStore } from './src/stores/family-store';
import { hasConsentedPrivacy } from './src/services/privacy-consent';
import { PrivacyConsentDialog } from './src/components/PrivacyConsentDialog';
import { LegalDocumentSheet } from './src/components/LegalDocumentSheet';
import { navigationRef } from './src/lib/navigation';
import type { RootStackParamList, MainTabParamList } from './src/lib/navigation';
import { reminderService } from './src/services/reminder-service';
import { reminderBackend, initReminderNotifications } from './src/services/reminder-backend';
import { consumePendingNavigation } from './src/lib/notification-action';
import { useAssetStore } from './src/stores/asset-store';
import { TabBar } from './src/components/TabBar';
import HomeScreen from './src/screens/tabs/HomeScreen';
import AssetsScreen from './src/screens/tabs/AssetsScreen';
import TrendsScreen from './src/screens/tabs/TrendsScreen';
import MeScreen from './src/screens/tabs/MeScreen';
import LoginScreen from './src/screens/LoginScreen';
import FamilyScreen from './src/screens/FamilyScreen';
import JoinScreen from './src/screens/JoinScreen';
import OcrLabScreen from './src/screens/OcrLabScreen';
import AssetNewScreen from './src/screens/AssetNewScreen';
import UpdateCenterScreen from './src/screens/UpdateCenterScreen';
import ReminderSettingsScreen from './src/screens/ReminderSettingsScreen';
import BackupScreen from './src/screens/BackupScreen';
import AssetGroupsScreen from './src/screens/AssetGroupsScreen';
import ReportScreen from './src/screens/ReportScreen';
import AssetTrashScreen from './src/screens/AssetTrashScreen';
import AssetDetailScreen from './src/screens/AssetDetailScreen';
import AssetEditScreen from './src/screens/AssetEditScreen';
import HelpFeedbackScreen from './src/screens/HelpFeedbackScreen';
import HuaweiKeySetupScreen from './src/screens/HuaweiKeySetupScreen';

bootstrap();

// P0-1：按平台注入提醒后端（.android.ts / .harmony.ts 自动分流），并注册点击处理
reminderService.backend = reminderBackend;

// 鸿蒙平台 @react-native-ohos/react-native-screens 与 native-stack 组合
// 存在白屏兼容问题（原生 RNSScreen 不渲染子树），退回到纯 JS 实现的
// @react-navigation/stack；Android/iOS 仍用原生栈。
const isHarmony = (Platform.OS as string) === 'harmony';
const Stack = isHarmony
  ? createStackNavigator<RootStackParamList>()
  : createNativeStackNavigator<RootStackParamList>();
const Tab = createBottomTabNavigator<MainTabParamList>();

function MainTabs() {
  return (
    <Tab.Navigator
      screenOptions={{ headerShown: false }}
      tabBar={(props) => <TabBar {...props} />}
    >
      <Tab.Screen name="Home" component={HomeScreen} />
      <Tab.Screen name="Trends" component={TrendsScreen} />
      <Tab.Screen name="Update" component={UpdateCenterScreen} />
      <Tab.Screen name="Report" component={ReportScreen} />
      <Tab.Screen name="Me" component={MeScreen} />
    </Tab.Navigator>
  );
}

export default function App() {
  const status = useAuthStore((s) => s.status);
  const [booted, setBooted] = useState(false);
  // 隐私政策同意状态：null=检查中，false=未同意（弹窗），true=已同意
  const [consented, setConsented] = useState<boolean | null>(null);

  // 首次挂载：检查隐私政策同意状态 + hydrate 当前会话（Keychain → UMK/session 恢复）
  useEffect(() => {
    void (async () => {
      const ok = await hasConsentedPrivacy();
      setConsented(ok);
      if (ok) {
        await useAuthStore.getState().hydrate();
      }
      setBooted(true);
    })();
    const unbind = initReminderNotifications();
    return () => unbind();
  }, []);

  // 登录态建立后：消费可能挂起的通知点击（如冷启动时点击通知）
  useEffect(() => {
    if (status === 'authenticated') {
      consumePendingNavigation();
    }
  }, [status]);

  // 隐私政策同意后补跑 hydrate（此前被拦截）
  const handleConsentAgree = () => {
    setConsented(true);
    void useAuthStore.getState().hydrate();
  };

  // 登录态建立后加载当前家庭，并触发提醒计划对齐
  useEffect(() => {
    if (status === 'authenticated') {
      useFamilyStore.getState().refresh();
      void reminderService.refresh(
        useAssetStore.getState().assets,
        useAssetStore.getState().snapshots,
        useAuthStore.getState().user?.id ?? '',
      );
    }
  }, [status]);

  // P0-1：App 回前台时刷新提醒计划（时区/完成度可能已变）
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active' && status === 'authenticated') {
        void reminderService.onAppForeground(
          useAssetStore.getState().assets,
          useAssetStore.getState().snapshots,
          useAuthStore.getState().user?.id ?? '',
        );
      }
    });
    return () => sub.remove();
  }, [status]);

  return (
    <TamaguiProvider config={config}>
      <SafeAreaProvider>
        <StatusBar barStyle="dark-content" />
        {/* 合规：未同意隐私政策前，先弹窗，不渲染任何业务界面 */}
        {consented === false ? (
          <>
            <View style={{ flex: 1, backgroundColor: '#F5F7FA' }} />
            <PrivacyConsentDialog visible onAgree={handleConsentAgree} />
          </>
        ) : booted && consented ? (
          <NavigationContainer ref={navigationRef}>
            <Stack.Navigator screenOptions={{ headerShown: false, gestureEnabled: false }}>
              {status === 'authenticated' ? (
                <>
                  <Stack.Screen name="Main" component={MainTabs} />
                  <Stack.Screen name="Family" component={FamilyScreen} />
                  <Stack.Screen name="Join" component={JoinScreen} />
                  <Stack.Screen name="AssetNew" component={AssetNewScreen} />
                  <Stack.Screen name="Assets" component={AssetsScreen} />
                  <Stack.Screen name="UpdateCenter" component={UpdateCenterScreen} />
                  <Stack.Screen name="AssetTrash" component={AssetTrashScreen} />
                  <Stack.Screen name="AssetDetail" component={AssetDetailScreen} />
                  <Stack.Screen name="AssetEdit" component={AssetEditScreen} />
                  <Stack.Screen name="ReminderSettings" component={ReminderSettingsScreen} />
                  <Stack.Screen name="Backup" component={BackupScreen} />
                  <Stack.Screen name="AssetGroups" component={AssetGroupsScreen} />
                  <Stack.Screen name="Report" component={ReportScreen} />
                  <Stack.Screen name="HelpFeedback" component={HelpFeedbackScreen} />
                </>
              ) : status === 'pending-huawei' ? (
                <Stack.Screen name="HuaweiKeySetup" component={HuaweiKeySetupScreen} />
              ) : (
                <Stack.Screen name="Login" component={LoginScreen} />
              )}
              {/* OCR Lab 是开发态联调页，无登录态也能进入（对齐原 AuthGuard 豁免） */}
              <Stack.Screen name="OcrLab" component={OcrLabScreen} />
            </Stack.Navigator>
          </NavigationContainer>
        ) : (
          // 检查中 / hydrate 进行中：与启动屏同色的纸感底，避免色差跳变
          <View style={{ flex: 1, backgroundColor: '#F7F5EF' }} />
        )}
        {/* 合规：用户协议 / 隐私政策在应用内阅读，任何分支下都可唤起 */}
        <LegalDocumentSheet />
      </SafeAreaProvider>
    </TamaguiProvider>
  );
}
