/**
 * 領海・EEZ の設定（localStorage と設定 JSON の両方で使う形と正規化）。
 * 水塊ごとの ON/OFF・モードは水塊の seedKey（'<幅>x<高さ>:<x>,<y>'）で覚える。
 */

import { normalizeDistances, ZONE_PRESETS, type MaritimeResolution } from './zones';

export type MaritimeBodyMode = 'standard' | 'median';

export interface MaritimeBodySetting {
  on: boolean;
  mode: MaritimeBodyMode;
}

export interface MaritimeSettings {
  territorialNm: number;
  contiguousNm: number;
  contiguousOn: boolean;
  eezNm: number;
  eezOn: boolean;
  /** 小島（岩）の EEZ 除外（UNCLOS 第 121 条 3 項） */
  rockOn: boolean;
  rockThreshold: number;
  rockUnit: 'km2' | 'px';
  resolution: MaritimeResolution;
  /** 地図に重ねて表示する */
  visible: boolean;
  showTerritorial: boolean;
  showContiguous: boolean;
  showEez: boolean;
  showMedian: boolean;
  /** 塗りの不透明度（0〜1） */
  opacity: number;
  /** 選択中の国の海域だけを表示する */
  onlySelected: boolean;
  /** 集計表の EEZ 面積に領海を含める */
  eezIncludesTerritorial: boolean;
  /** 水塊リストの面積の下限（km²） */
  minAreaKm2: number;
  /** 「面積 ○○ km² 以上の内陸湖を一括 ON」の ○○ */
  bulkLakeKm2: number;
  /** 透過レイヤーの大きさ（元画像と同じ / 計算グリッド） */
  layerTarget: 'native' | 'grid';
}

export const DEFAULT_MARITIME_SETTINGS: MaritimeSettings = {
  ...ZONE_PRESETS.unclos.value,
  rockOn: false,
  rockThreshold: 10,
  rockUnit: 'km2',
  resolution: 'standard',
  visible: true,
  showTerritorial: true,
  showContiguous: true,
  showEez: true,
  showMedian: true,
  opacity: 0.8,
  onlySelected: false,
  eezIncludesTerritorial: false,
  minAreaKm2: 0,
  bulkLakeKm2: 10000,
  layerTarget: 'native',
};

const num = (v: unknown, def: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;
const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);

export function sanitizeMaritimeSettings(v: unknown): MaritimeSettings {
  const d = DEFAULT_MARITIME_SETTINGS;
  const s = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const dist = normalizeDistances({
    territorialNm: num(s.territorialNm, d.territorialNm, 0.1, 5000),
    contiguousNm: num(s.contiguousNm, d.contiguousNm, 0.1, 5000),
    contiguousOn: bool(s.contiguousOn, d.contiguousOn),
    eezNm: num(s.eezNm, d.eezNm, 0.1, 5000),
    eezOn: bool(s.eezOn, d.eezOn),
  });
  return {
    ...dist,
    rockOn: bool(s.rockOn, d.rockOn),
    rockThreshold: num(s.rockThreshold, d.rockThreshold, 0, 1e9),
    rockUnit: s.rockUnit === 'px' ? 'px' : 'km2',
    resolution: s.resolution === 'full' ? 'full' : 'standard',
    visible: bool(s.visible, d.visible),
    showTerritorial: bool(s.showTerritorial, d.showTerritorial),
    showContiguous: bool(s.showContiguous, d.showContiguous),
    showEez: bool(s.showEez, d.showEez),
    showMedian: bool(s.showMedian, d.showMedian),
    opacity: num(s.opacity, d.opacity, 0, 1),
    onlySelected: bool(s.onlySelected, d.onlySelected),
    eezIncludesTerritorial: bool(s.eezIncludesTerritorial, d.eezIncludesTerritorial),
    minAreaKm2: num(s.minAreaKm2, d.minAreaKm2, 0, 1e12),
    bulkLakeKm2: num(s.bulkLakeKm2, d.bulkLakeKm2, 0, 1e12),
    layerTarget: s.layerTarget === 'grid' ? 'grid' : 'native',
  };
}

const SEED_KEY = /^\d+x\d+:\d+,\d+$/;

export function sanitizeMaritimeBodies(v: unknown): Record<string, MaritimeBodySetting> {
  const out: Record<string, MaritimeBodySetting> = {};
  if (!v || typeof v !== 'object') return out;
  for (const [k, e] of Object.entries(v as Record<string, unknown>)) {
    if (!SEED_KEY.test(k) || !e || typeof e !== 'object') continue;
    const o = e as Record<string, unknown>;
    out[k] = { on: o.on === true, mode: o.mode === 'median' ? 'median' : 'standard' };
  }
  return out;
}

export const MARITIME_FORMAT = 'fictional-map-tool/maritime';

export function serializeMaritime(settings: MaritimeSettings, bodies: Record<string, MaritimeBodySetting>): string {
  return JSON.stringify({ format: MARITIME_FORMAT, version: 1, settings, bodies }, null, 2);
}

export function parseMaritime(text: string): { settings: MaritimeSettings; bodies: Record<string, MaritimeBodySetting> } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('JSON として読めません。');
  }
  if (!data || typeof data !== 'object') throw new Error('形式が違います。');
  const d = data as Record<string, unknown>;
  // waters.json に埋め込まれた形（maritime: {...}）も受け付ける
  const m =
    d.format === MARITIME_FORMAT ? d : d.maritime && typeof d.maritime === 'object' ? (d.maritime as Record<string, unknown>) : null;
  if (!m) throw new Error('領海・EEZ の設定 JSON ではありません（format が違います）。');
  return { settings: sanitizeMaritimeSettings(m.settings), bodies: sanitizeMaritimeBodies(m.bodies) };
}

/** 水塊の既定：最大の外洋（sea）だけ ON、閉じた水塊と湖は OFF */
export function defaultBodySetting(defaultKind: 'sea' | 'lake'): MaritimeBodySetting {
  return { on: defaultKind === 'sea', mode: 'standard' };
}
