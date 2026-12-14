import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { parseProjectionExportMeta, type ProjectionExportMeta } from '../lib/geo/projectionMeta';
import type { CropRect } from '../lib/raster/cropGuide';
import type { ReprojectInterp } from '../lib/raster/reproject';
import type { PngSourceInfo } from '../lib/png/decode';
import type { ProjExportHistoryItem } from './projectionExportHistory';

/** 逆投影（図法画像 → 正距円筒）の画面の状態。設定だけブラウザに保存する */
export const REPROJECT_STORE_KEY = 'fictional-map-tool:reproject:v1';

export type ReprojMetaSource = 'history' | 'file' | 'manual';
export type ReprojRange = 'patch' | 'full' | 'composite';
export type ReprojResolution = 'source' | 'half' | 'custom';

export interface ReprojSettings {
  interp: ReprojectInterp;
  /** 縁のなじませ（書き出し時の px、0〜32） */
  featherPx: number;
  /** 最大中心角（度）。null なら図法ごとの既定（地球儀 85°、ほか制限なし） */
  maxAngleDeg: number | null;
  resolution: ReprojResolution;
  /** カスタムの幅（高さは幅の 1/2） */
  customWidth: number;
  range: ReprojRange;
  previewOpacity: number;
}

export const DEFAULT_REPROJ_SETTINGS: ReprojSettings = {
  interp: 'bilinear',
  featherPx: 0,
  maxAngleDeg: null,
  resolution: 'source',
  customWidth: 4096,
  range: 'patch',
  previewOpacity: 0.85,
};

export interface EditedImageInfo {
  name: string;
  width: number;
  height: number;
  info: PngSourceInfo;
  transparentPixels: number;
  partialPixels: number;
}

export interface ReprojLastExport {
  filename: string;
  mode: ReprojRange;
  outW: number;
  outH: number;
  rect: CropRect;
  drawn: number;
  ms: number;
}

interface ReprojectState {
  /** 図法・出力タブのサブタブ */
  panel: 'view' | 'reproject';
  edited: EditedImageInfo | null;
  loading: boolean;
  metaSource: ReprojMetaSource;
  historyId: string | null;
  fileMeta: { name: string; meta: ProjectionExportMeta } | null;
  manual: ProjectionExportMeta | null;
  settings: ReprojSettings;
  preview: { on: boolean; status: 'idle' | 'busy' | 'ready' | 'error'; error?: string; width: number; height: number; drawn: number };
  last: ReprojLastExport | null;
  setPanel(p: ReprojectState['panel']): void;
  patch(p: Partial<Omit<ReprojectState, 'settings' | 'preview'>>): void;
  updateSettings(p: Partial<ReprojSettings>): void;
  setPreview(p: Partial<ReprojectState['preview']>): void;
}

const IDLE_PREVIEW: ReprojectState['preview'] = { on: false, status: 'idle', width: 0, height: 0, drawn: 0 };

export const useReprojectStore = create<ReprojectState>()(
  persist(
    (set) => ({
      panel: 'view',
      edited: null,
      loading: false,
      metaSource: 'history',
      historyId: null,
      fileMeta: null,
      manual: null,
      settings: DEFAULT_REPROJ_SETTINGS,
      preview: IDLE_PREVIEW,
      last: null,
      setPanel: (panel) => set({ panel }),
      patch: (p) => set(p),
      updateSettings: (p) => set((s) => ({ settings: { ...s.settings, ...p } })),
      setPreview: (p) => set((s) => ({ preview: { ...s.preview, ...p } })),
    }),
    {
      name: REPROJECT_STORE_KEY,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ settings: s.settings }),
      merge: (persisted, current) => {
        const p = (persisted as { settings?: Partial<ReprojSettings> } | null)?.settings ?? {};
        const st = { ...DEFAULT_REPROJ_SETTINGS, ...p };
        if (st.interp !== 'nearest' && st.interp !== 'bilinear') st.interp = 'bilinear';
        if (!['patch', 'full', 'composite'].includes(st.range)) st.range = 'patch';
        if (!['source', 'half', 'custom'].includes(st.resolution)) st.resolution = 'source';
        st.featherPx = Math.min(32, Math.max(0, Number(st.featherPx) || 0));
        st.previewOpacity = Math.min(1, Math.max(0.05, Number(st.previewOpacity) || 0.85));
        st.customWidth = Math.max(2, Math.round(Number(st.customWidth) || 4096));
        if (st.maxAngleDeg !== null && !(Number(st.maxAngleDeg) > 0)) st.maxAngleDeg = null;
        return { ...current, settings: st };
      },
    },
  ),
);

/** いま選んでいる復元用メタデータ */
export function activeReprojMeta(
  s: Pick<ReprojectState, 'metaSource' | 'historyId' | 'fileMeta' | 'manual'>,
  history: readonly ProjExportHistoryItem[],
): ProjectionExportMeta | null {
  if (s.metaSource === 'history') return history.find((h) => h.id === s.historyId)?.meta ?? history[0]?.meta ?? null;
  if (s.metaSource === 'file') return s.fileMeta?.meta ?? null;
  if (!s.manual) return null;
  const r = parseProjectionExportMeta(s.manual);
  return 'meta' in r ? r.meta : null;
}

/** 正距円筒の出力サイズ（元のマップサイズ / 1/2 / カスタム 2:1） */
export function reprojOutputSize(
  meta: Pick<ProjectionExportMeta, 'sourceWidth' | 'sourceHeight'>,
  st: ReprojSettings,
): { w: number; h: number } {
  if (st.resolution === 'half')
    return { w: Math.max(2, Math.round(meta.sourceWidth / 2)), h: Math.max(1, Math.round(meta.sourceHeight / 2)) };
  if (st.resolution === 'custom') {
    const w = Math.max(2, Math.min(65534, Math.round(st.customWidth / 2) * 2));
    return { w, h: w / 2 };
  }
  return { w: meta.sourceWidth, h: meta.sourceHeight };
}

/** 地図に重ねる一時プレビュー（MapCanvas が描くときに読む） */
export function reprojPreviewParam(): { opacity: number } | null {
  const s = useReprojectStore.getState();
  return s.preview.on && s.preview.status === 'ready' ? { opacity: s.settings.previewOpacity } : null;
}
