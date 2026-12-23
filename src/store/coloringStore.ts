import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { normalizeHex } from '../lib/color';
import { NO_EDITS, type RegionEdits } from '../lib/coloring/edits';
import { DEFAULT_MIN_SHARED } from '../lib/coloring/graph';
import { DEFAULT_THRESHOLD, type LineKind } from '../lib/coloring/lineMask';
import { PALETTE_THEMES, slotColor, themeById } from '../lib/coloring/palettes';
import type { Segmentation } from '../lib/coloring/segment';
import type { PngSourceInfo } from '../lib/png/decode';
import type { ColoringExportMode, ColorizeResult } from '../workers/coloringProtocol';

/** 白地図塗り分けモードの状態。球面計測のストアとは共有しない */
export const COLORING_STORE_KEY = 'fictional-map-tool:coloring:v1';

export type ColoringTool = 'inspect' | 'exclude' | 'group' | 'pin';
export const TARGETS = [4, 5, 6] as const;

export interface ColoringImage {
  name: string;
  width: number;
  height: number;
  info: PngSourceInfo;
  /** 自動で選んだ白地図の種類 */
  autoKind: LineKind;
  hasAlpha: boolean;
  bitmap: ImageBitmap;
}

/** 抽出のしかた（画像ごとに決めるもの。保存しない） */
export interface ColoringLineParams {
  kind: LineKind | 'auto';
  threshold: Record<LineKind, number>;
  closeGap: number;
  minArea: number;
  minSharedBorderPx: number;
}

/** 好みの設定（ブラウザに保存する） */
export interface ColoringPrefs {
  target: number;
  themeId: string;
  /** テーマごとに、利用者が変えたスロットの色 */
  custom: Record<string, Record<number, string>>;
  showLines: boolean;
  fillOpacity: number;
  exportMode: ColoringExportMode;
  /** 線の下へ塗り太らせる px */
  spread: number;
  compositeWhite: boolean;
}

export const DEFAULT_LINE_PARAMS: ColoringLineParams = {
  kind: 'auto',
  threshold: DEFAULT_THRESHOLD,
  closeGap: 0,
  minArea: 16,
  minSharedBorderPx: DEFAULT_MIN_SHARED,
};

export const DEFAULT_PREFS: ColoringPrefs = {
  target: 4,
  themeId: PALETTE_THEMES[0].id,
  custom: {},
  showLines: true,
  fillOpacity: 1,
  exportMode: 'fill',
  spread: 1,
  compositeWhite: false,
};

export interface ColoringState {
  image: ColoringImage | null;
  busy: { label: string; ratio: number | null } | null;
  lines: ColoringLineParams;
  seg: { id: number; data: Segmentation; ms: number } | null;
  edits: RegionEdits;
  /** グループ化の途中（クリックした区画を入れていくグループ） */
  activeGroup: number | null;
  result: ColorizeResult | null;
  seed: number;
  tool: ColoringTool;
  /** 「色を固定」で使うスロット */
  pinSlot: number;
  selected: number;
  prefs: ColoringPrefs;
  setPrefs(p: Partial<ColoringPrefs>): void;
}

const clamp = (v: unknown, lo: number, hi: number, d: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;

/** 保存されていた設定を検査する（壊れた値は既定に戻す） */
export function sanitizePrefs(raw: unknown): ColoringPrefs {
  const p = (raw ?? {}) as Partial<ColoringPrefs>;
  const custom: ColoringPrefs['custom'] = {};
  for (const t of PALETTE_THEMES) {
    const src = p.custom?.[t.id];
    if (!src || typeof src !== 'object') continue;
    const slots: Record<number, string> = {};
    for (const [k, v] of Object.entries(src)) {
      const hex = typeof v === 'string' ? normalizeHex(v) : null;
      if (/^\d{1,2}$/.test(k) && hex) slots[Number(k)] = hex;
    }
    if (Object.keys(slots).length > 0) custom[t.id] = slots;
  }
  return {
    target: (TARGETS as readonly unknown[]).includes(p.target) ? p.target! : DEFAULT_PREFS.target,
    themeId: themeById(String(p.themeId)).id,
    custom,
    showLines: typeof p.showLines === 'boolean' ? p.showLines : DEFAULT_PREFS.showLines,
    fillOpacity: clamp(p.fillOpacity, 0, 1, DEFAULT_PREFS.fillOpacity),
    exportMode: p.exportMode === 'composite' || p.exportMode === 'unique' ? p.exportMode : 'fill',
    spread: Math.round(clamp(p.spread, 0, 3, DEFAULT_PREFS.spread)),
    compositeWhite: p.compositeWhite === true,
  };
}

export const useColoringStore = create<ColoringState>()(
  persist(
    (set) => ({
      image: null,
      busy: null,
      lines: DEFAULT_LINE_PARAMS,
      seg: null,
      edits: NO_EDITS,
      activeGroup: null,
      result: null,
      seed: 1,
      tool: 'inspect',
      pinSlot: 0,
      selected: 0,
      prefs: DEFAULT_PREFS,
      setPrefs: (p) => set((s) => ({ prefs: { ...s.prefs, ...p } })),
    }),
    {
      name: COLORING_STORE_KEY,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ prefs: s.prefs }),
      merge: (persisted, current) => ({ ...current, prefs: sanitizePrefs((persisted as { prefs?: unknown } | null)?.prefs) }),
    },
  ),
);

/** カーソルの下の区画（0 = なし）。頻繁に変わるので、保存つきのストアとは分ける */
export const useColoringHover = create<{ region: number }>()(() => ({ region: 0 }));

/** いまの白地図の種類（自動 or 手動） */
export function activeKind(s: Pick<ColoringState, 'image' | 'lines'>): LineKind {
  return s.lines.kind === 'auto' ? (s.image?.autoKind ?? 'alpha') : s.lines.kind;
}

/** スロットの色 "#RRGGBB" */
export function colorOfSlot(prefs: Pick<ColoringPrefs, 'themeId' | 'custom'>, slot: number): string {
  return slotColor(themeById(prefs.themeId), prefs.custom[prefs.themeId], slot);
}

/** 画面に出すスロットの数（指定の色数。色が足りずに増やしたときは増えた数） */
export function slotCount(s: Pick<ColoringState, 'result' | 'prefs'>): number {
  let n = s.prefs.target;
  for (const v of s.result?.slots ?? []) if (v + 1 > n) n = v + 1;
  return n;
}
