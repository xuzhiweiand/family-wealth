/**
 * 法律文本展示状态（用户协议 / 隐私政策）
 *
 * 登录页与首启弹窗都通过 open() 唤起同一个应用内阅读页，
 * 避免各页面各自维护 Modal，也避免打开外部浏览器受网络影响。
 */

import { create } from 'zustand';
import type { LegalDocKey } from '../services/legal-content';

interface LegalState {
  active: LegalDocKey | null;
  open: (key: LegalDocKey) => void;
  close: () => void;
}

export const useLegalStore = create<LegalState>((set) => ({
  active: null,
  open: (key) => set({ active: key }),
  close: () => set({ active: null }),
}));
