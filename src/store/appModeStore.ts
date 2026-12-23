import { create } from 'zustand';

/**
 * 画面のモード：球面計測（世界地図）と、白地図塗り分け（行政区画）。
 * 互いの状態は共有しない。どちらを開いているかは URL の ?tool=coloring にだけ残す。
 */
export type AppMode = 'sphere' | 'coloring';

export const TOOL_PARAM = 'tool';

export function appModeFromSearch(search: string): AppMode {
  return new URLSearchParams(search).get(TOOL_PARAM) === 'coloring' ? 'coloring' : 'sphere';
}

/** ?tool= だけを付け替えた URL（?map= など、ほかのパラメータはそのまま） */
export function withAppMode(href: string, mode: AppMode): string {
  const u = new URL(href);
  if (mode === 'coloring') u.searchParams.set(TOOL_PARAM, 'coloring');
  else u.searchParams.delete(TOOL_PARAM);
  return u.toString();
}

interface AppModeState {
  mode: AppMode;
  setMode(mode: AppMode): void;
}

export const useAppModeStore = create<AppModeState>()((set) => ({
  mode: typeof location === 'undefined' ? 'sphere' : appModeFromSearch(location.search),
  setMode: (mode) => {
    set({ mode });
    if (typeof history === 'undefined') return;
    const next = withAppMode(location.href, mode);
    if (next !== location.href) history.replaceState(history.state, '', next);
  },
}));
