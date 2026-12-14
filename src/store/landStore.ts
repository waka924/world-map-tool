import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { LandMassStats } from '../lib/land/landLabels';
import {
  DEFAULT_LAND_SETTINGS,
  sanitizeLandMeta,
  sanitizeLandSettings,
  setLandMetaEntry,
  type LandMeta,
  type LandMetaEntry,
  type LandSettings,
} from '../lib/land/landTable';
import { workspaceStorage } from './workspaceNs';

export const LAND_STORE_KEY = 'fictional-map-tool:land:v1';

/** 陸塊のラベリング結果（Worker から受け取った列ごとの型付き配列。保存しない） */
export interface LandResultState {
  targetId: string;
  waterVersion: number;
  includeExcluded: boolean;
  /** 結果の版（届いた順に増える） */
  version: number;
  status: 'labeling' | 'ready' | 'error';
  error?: string;
  stats: LandMassStats | null;
  ms?: number;
}

interface LandState {
  /** 未所属地を含めるか・大陸の面積閾値（保存する） */
  settings: LandSettings;
  /** 陸塊ごとの名前・メモ・種別の手動指定（目印 seedKey ごと。保存する） */
  meta: LandMeta;
  result: LandResultState | null;
  updateSettings(patch: Partial<LandSettings>): void;
  updateMeta(seedKey: string, patch: Partial<LandMetaEntry>): void;
  mergeMeta(meta: LandMeta): void;
  setResult(r: LandResultState | null): void;
}

/** 大陸・島（陸塊）の設定と結果 */
export const useLandStore = create<LandState>()(
  persist(
    (set) => ({
      settings: DEFAULT_LAND_SETTINGS,
      meta: {},
      result: null,
      updateSettings: (patch) => set((s) => ({ settings: sanitizeLandSettings({ ...s.settings, ...patch }) })),
      updateMeta: (seedKey, patch) => set((s) => ({ meta: setLandMetaEntry(s.meta, seedKey, patch) })),
      mergeMeta: (meta) => set((s) => ({ meta: { ...s.meta, ...sanitizeLandMeta(meta) } })),
      setResult: (result) => set({ result }),
    }),
    {
      name: LAND_STORE_KEY,
      version: 1,
      storage: workspaceStorage(),
      partialize: (s) => ({ settings: s.settings, meta: s.meta }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as { settings?: unknown; meta?: unknown };
        return { ...current, settings: sanitizeLandSettings(p.settings), meta: sanitizeLandMeta(p.meta) };
      },
    },
  ),
);
