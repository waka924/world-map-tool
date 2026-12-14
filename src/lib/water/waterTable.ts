/**
 * 水域（水塊 = 連結した海・湖）の一覧・名前・書き出し（純関数）。
 *
 * 水塊は Worker のラベリング結果（外洋・内陸湖などの連結成分。日付変更線をまたぐものも 1 つ）をそのまま使う。
 * 名前と種別（外洋／湖・内水面）は seedKey ごとの waterMeta に持ち、面積タブ・海岸線タブ・領海タブで共有する。
 */

import { formatTable, type TableFormat } from '../io/tableUtil';

export type WaterKind = 'sea' | 'lake';

/** 一覧に必要な水塊の情報（WaterBodyInfo の一部） */
export interface WaterBodyLike {
  id: number;
  seedKey: string;
  role: WaterKind;
  defaultKind: WaterKind;
  pixelCount: number;
  /** 単位球上の面積（sr） */
  areaUnit: number;
}

export interface WaterMetaLike {
  name: string;
  kind?: WaterKind;
}

export type WaterMeta = Record<string, WaterMetaLike>;

export const WATER_KIND_LABELS: Record<WaterKind, string> = {
  sea: '外洋',
  lake: '湖・内水面',
};

export function waterKind(b: Pick<WaterBodyLike, 'seedKey' | 'defaultKind'>, meta: WaterMeta): WaterKind {
  return meta[b.seedKey]?.kind ?? b.defaultKind;
}

/** 表示名（未設定なら「外洋」「海域 #n」「水域 #n」） */
export function waterName(b: Pick<WaterBodyLike, 'id' | 'seedKey' | 'defaultKind'>, meta: WaterMeta): string {
  const n = meta[b.seedKey]?.name;
  if (n) return n;
  if (b.id === 0 && b.defaultKind === 'sea') return '外洋';
  return `${waterKind(b, meta) === 'sea' ? '海域' : '水域'} #${b.id + 1}`;
}

/** waterMeta の 1 件を書き換えた新しい表（名前も種別も既定なら消す）。全タブがこれで同期する */
export function setWaterMetaEntry(meta: WaterMeta, seedKey: string, patch: Partial<WaterMetaLike>): WaterMeta {
  const next: WaterMetaLike = { ...(meta[seedKey] ?? { name: '' }), ...patch };
  const out = { ...meta };
  if (!next.name && !next.kind) delete out[seedKey];
  else out[seedKey] = next;
  return out;
}

export interface WaterRow {
  id: number;
  seedKey: string;
  name: string;
  /** 名前を付けたか（未設定なら既定の名前） */
  named: boolean;
  kind: WaterKind;
  areaKm2: number;
  pixelCount: number;
  /** 世界全体（4πR²）に対する割合（%） */
  worldPct: number;
  /** 全水域（すべての水塊の合計）に対する割合（%） */
  waterPct: number;
}

export interface WaterTotals {
  count: number;
  areaKm2: number;
  seaKm2: number;
  lakeKm2: number;
  worldAreaKm2: number;
}

/** 水塊の一覧（面積の大きい順） */
export function buildWaterRows(
  bodies: readonly WaterBodyLike[],
  meta: WaterMeta,
  radiusKm: number,
): { rows: WaterRow[]; totals: WaterTotals } {
  const r2 = radiusKm * radiusKm;
  const worldAreaKm2 = 4 * Math.PI * r2;
  let totalUnit = 0;
  for (const b of bodies) totalUnit += b.areaUnit;
  const totalKm2 = totalUnit * r2;
  let seaKm2 = 0;
  let lakeKm2 = 0;
  const rows = bodies.map((b): WaterRow => {
    const areaKm2 = b.areaUnit * r2;
    const kind = waterKind(b, meta);
    if (kind === 'sea') seaKm2 += areaKm2;
    else lakeKm2 += areaKm2;
    return {
      id: b.id,
      seedKey: b.seedKey,
      name: waterName(b, meta),
      named: !!meta[b.seedKey]?.name,
      kind,
      areaKm2,
      pixelCount: b.pixelCount,
      worldPct: (areaKm2 / worldAreaKm2) * 100,
      waterPct: totalKm2 > 0 ? (areaKm2 / totalKm2) * 100 : 0,
    };
  });
  rows.sort((a, b) => b.areaKm2 - a.areaKm2 || a.id - b.id);
  return { rows, totals: { count: bodies.length, areaKm2: totalKm2, seaKm2, lakeKm2, worldAreaKm2 } };
}

/** 面積の下限（km²）の選択肢 */
export const WATER_MIN_AREA_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 0, label: 'すべて' },
  { value: 1_000, label: '1,000 km² 以上' },
  { value: 10_000, label: '10,000 km² 以上' },
  { value: 100_000, label: '100,000 km² 以上' },
];

export type WaterKindFilter = 'all' | WaterKind;

export interface WaterFilter {
  query?: string;
  minKm2?: number;
  kind?: WaterKindFilter;
  /** 条件に合わなくても残す水塊（選択中のもの） */
  keepId?: number | null;
}

export function filterWaterRows(rows: readonly WaterRow[], f: WaterFilter): WaterRow[] {
  const q = (f.query ?? '').trim().toLowerCase();
  const min = f.minKm2 ?? 0;
  const kind = f.kind ?? 'all';
  return rows.filter((r) => {
    if (f.keepId !== undefined && f.keepId !== null && r.id === f.keepId) return true;
    if (r.areaKm2 < min) return false;
    if (kind !== 'all' && r.kind !== kind) return false;
    if (q && !(r.name.toLowerCase().includes(q) || `#${r.id + 1}`.includes(q) || WATER_KIND_LABELS[r.kind].includes(q))) return false;
    return true;
  });
}

const HEADERS = ['番号', '名前', '種別', '面積(km²)', 'ピクセル数', '世界比(%)', '全水域比(%)'];

/** 書き出し用の表（数値は桁区切りなし） */
export function waterTable(rows: readonly WaterRow[], format: TableFormat): string {
  const cells = rows.map((r) => [
    String(r.id + 1),
    r.name,
    WATER_KIND_LABELS[r.kind],
    r.areaKm2.toFixed(2),
    String(r.pixelCount),
    r.worldPct.toFixed(6),
    r.waterPct.toFixed(6),
  ]);
  return formatTable(HEADERS, cells, format, [false, false, false, true, true, true, true]);
}
