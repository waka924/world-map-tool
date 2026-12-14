/**
 * 領海・EEZ の設定と計算状態（設定と水塊ごとの ON/OFF は localStorage に保存）。
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  DEFAULT_MARITIME_SETTINGS,
  sanitizeMaritimeBodies,
  sanitizeMaritimeSettings,
  type MaritimeBodySetting,
  type MaritimeSettings,
} from '../lib/maritime/settings';
import { workspaceStorage } from './workspaceNs';

export const MARITIME_STORE_KEY = 'fictional-map-tool:maritime:v1';

export type MaritimeStage = 'seeds' | 'zones' | 'area' | 'gpu';

export interface MaritimeResultState {
  status: 'computing' | 'ready' | 'error';
  stage: MaritimeStage | null;
  progress: number | null;
  error?: string;
  /** 計算に使った入力の署名（変わったら再計算） */
  inputSig: string;
  version: number;
  targetId: string;
  layerId?: string;
  gridW?: number;
  gridH?: number;
  scale?: number;
  owners?: number[];
  /** 所属国ごとの [領海, 接続水域, EEZ]（単位球） */
  ownerAreas?: number[];
  highSeasArea?: number;
  totalArea?: number;
  seedCount?: number;
  rockSeedCount?: number;
  rockIslands?: number;
  bands?: number;
  peakWorkMB?: number;
  ms?: number;
  /** GPU にタイルを載せ終えたか */
  gpuReady?: boolean;
  /** 計算に使った半径（集計表の km² 換算） */
  radiusKm?: number;
  contiguousOn?: boolean;
}

interface MaritimeStore {
  settings: MaritimeSettings;
  bodies: Record<string, MaritimeBodySetting>;
  result: MaritimeResultState | null;
  /** 水塊ごとの沿岸国数 */
  coasts: { waterVersion: number; counts: number[] } | null;
  /** 地図のクリックで水塊を ON/OFF する */
  pick: boolean;
  setSettings(patch: Partial<MaritimeSettings>): void;
  setBody(seedKey: string, patch: Partial<MaritimeBodySetting>, base: MaritimeBodySetting): void;
  setBodies(bodies: Record<string, MaritimeBodySetting>): void;
  replaceAll(settings: MaritimeSettings, bodies: Record<string, MaritimeBodySetting>): void;
  setResult(r: MaritimeResultState | null): void;
  patchResult(patch: Partial<MaritimeResultState>): void;
  setCoasts(c: MaritimeStore['coasts']): void;
  setPick(on: boolean): void;
}

export const useMaritimeStore = create<MaritimeStore>()(
  persist(
    (set) => ({
      settings: DEFAULT_MARITIME_SETTINGS,
      bodies: {},
      result: null,
      coasts: null,
      pick: false,
      setSettings: (patch) => set((s) => ({ settings: sanitizeMaritimeSettings({ ...s.settings, ...patch }) })),
      setBody: (seedKey, patch, base) => set((s) => ({ bodies: { ...s.bodies, [seedKey]: { ...(s.bodies[seedKey] ?? base), ...patch } } })),
      setBodies: (bodies) => set({ bodies }),
      replaceAll: (settings, bodies) => set({ settings, bodies }),
      setResult: (result) => set({ result }),
      patchResult: (patch) => set((s) => (s.result ? { result: { ...s.result, ...patch } } : {})),
      setCoasts: (coasts) => set({ coasts }),
      setPick: (pick) => set({ pick }),
    }),
    {
      name: MARITIME_STORE_KEY,
      storage: workspaceStorage(),
      partialize: (s) => ({ settings: s.settings, bodies: s.bodies }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<Pick<MaritimeStore, 'settings' | 'bodies'>>;
        return { ...current, settings: sanitizeMaritimeSettings(p.settings), bodies: sanitizeMaritimeBodies(p.bodies) };
      },
    },
  ),
);
