import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { sanitizePlaced, type PlacedShape, type RealShape } from '../lib/compare/shapes';
import { workspaceStorage } from './workspaceNs';

export const COMPARE_STORE_KEY = 'fictional-map-tool:compare:v1';

/** 地球全体の重ね方（land: 陸の形だけ。衛星写真は選んだときに取得する） */
export type EarthOverlayMode = 'off' | 'land' | 'satellite' | 'satellite_labeled';

export const DEFAULT_EARTH_OPACITY = 0.5;

interface CompareState {
  /** 地図に置いた実在の国・大陸（作業場所ごとに保存する） */
  placed: PlacedShape[];
  /** 地球の重ね描きの不透明度（保存する） */
  earthOpacity: number;
  selectedUid: string | null;
  /** 選んだ重ね方と、画面に出ている重ね方（保存しない。読み込みが終わるまでは前のまま） */
  earthMode: EarthOverlayMode;
  earthShown: { mode: EarthOverlayMode; key: string } | null;
  earthLoading: boolean;
  /** 輪郭データ（初めて使うときに取得する） */
  shapes: ReadonlyMap<string, RealShape> | null;
  shapesError: string | null;
}

export const EMPTY_COMPARE = {
  placed: [] as PlacedShape[],
  selectedUid: null,
  earthMode: 'off' as EarthOverlayMode,
  earthShown: null,
  earthLoading: false,
  earthOpacity: DEFAULT_EARTH_OPACITY,
};

export const useCompareStore = create<CompareState>()(
  persist((): CompareState => ({ ...EMPTY_COMPARE, shapes: null, shapesError: null }), {
    name: COMPARE_STORE_KEY,
    version: 1,
    storage: workspaceStorage(),
    partialize: (s) => ({ placed: s.placed, earthOpacity: s.earthOpacity }),
    merge: (persisted, current) => {
      const p = (persisted ?? {}) as { placed?: unknown; earthOpacity?: unknown };
      const o = p.earthOpacity;
      return {
        ...current,
        placed: sanitizePlaced(p.placed),
        earthOpacity: typeof o === 'number' && o >= 0.05 && o <= 1 ? o : DEFAULT_EARTH_OPACITY,
      };
    },
  }),
);
