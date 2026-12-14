/**
 * 大陸・島（陸塊）の種別判定・名前・絞り込み・ランキング・書き出し（純関数）。
 *
 * 入力は Worker のラベリング結果（列ごとの型付き配列 LandMassStats）。陸塊が数十万あっても行のオブジェクトは
 * 表示する分しか作らない（絞り込み・並べ替えは番号の配列で行う）。
 *
 * 種別の自動判定：
 *   - 接する水塊が 1 つ以上あり、そのすべてが湖・内水面（外洋に接しない）→ 湖中島
 *   - それ以外は面積で判定：閾値（既定 3,000,000 km²）以上 → 大陸、未満 → 島
 * 名前・メモ・種別の手動指定は、目印（seedKey）ごとの landMeta に持つ。
 */

import { formatTable, type TableFormat } from '../io/tableUtil';
import type { LandMassStats } from './landLabels';
import { landSeedKey } from './landLabels';

export type LandKind = 'continent' | 'island' | 'lakeIsland';

export const LAND_KINDS: readonly LandKind[] = ['continent', 'island', 'lakeIsland'];

export const LAND_KIND_LABELS: Record<LandKind, string> = {
  continent: '大陸',
  island: '島',
  lakeIsland: '湖中島',
};

export const DEFAULT_CONTINENT_MIN_KM2 = 3_000_000;

export interface LandSettings {
  /** 未所属地（excluded）も陸塊に含める */
  includeExcluded: boolean;
  /** この面積（km²）以上の陸塊を大陸とする */
  continentMinKm2: number;
}

export const DEFAULT_LAND_SETTINGS: LandSettings = {
  includeExcluded: false,
  continentMinKm2: DEFAULT_CONTINENT_MIN_KM2,
};

export function sanitizeLandSettings(raw: unknown): LandSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const t = Number(r.continentMinKm2);
  return {
    includeExcluded: r.includeExcluded === true,
    continentMinKm2: Number.isFinite(t) && t > 0 ? t : DEFAULT_CONTINENT_MIN_KM2,
  };
}

export interface LandMetaEntry {
  name?: string;
  note?: string;
  /** 手動で指定した種別（未指定なら自動判定） */
  kind?: LandKind;
}

export type LandMeta = Record<string, LandMetaEntry>;

const isLandKind = (v: unknown): v is LandKind => v === 'continent' || v === 'island' || v === 'lakeIsland';

/** landMeta の 1 件を書き換えた新しい表（名前・メモ・種別がすべて空なら消す） */
export function setLandMetaEntry(meta: LandMeta, seedKey: string, patch: Partial<LandMetaEntry>): LandMeta {
  const next: LandMetaEntry = { ...(meta[seedKey] ?? {}), ...patch };
  const clean: LandMetaEntry = {};
  if (next.name) clean.name = next.name;
  if (next.note) clean.note = next.note;
  if (isLandKind(next.kind)) clean.kind = next.kind;
  const out = { ...meta };
  if (!clean.name && !clean.note && !clean.kind) delete out[seedKey];
  else out[seedKey] = clean;
  return out;
}

/** 保存・読み込んだ landMeta の使えない値を落とす */
export function sanitizeLandMeta(raw: unknown): LandMeta {
  const out: LandMeta = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d+x\d+:\d+,\d+$/.test(k) || !v || typeof v !== 'object') continue;
    const e = v as Record<string, unknown>;
    const entry: LandMetaEntry = {};
    if (typeof e.name === 'string' && e.name) entry.name = e.name;
    if (typeof e.note === 'string' && e.note) entry.note = e.note;
    if (isLandKind(e.kind)) entry.kind = e.kind;
    if (entry.name || entry.note || entry.kind) out[k] = entry;
  }
  return out;
}

/** 面積と「湖にだけ接する」かから種別を決める */
export function autoLandKind(areaKm2: number, lakeOnly: boolean, continentMinKm2: number): LandKind {
  if (lakeOnly) return 'lakeIsland';
  return areaKm2 >= continentMinKm2 ? 'continent' : 'island';
}

/** 陸塊 i が接する水塊がすべて湖・内水面か（どの水塊にも接していなければ false） */
export function isLakeOnly(
  data: Pick<LandMassStats, 'waterStart' | 'waterIds'>,
  i: number,
  isSeaBody: (bodyId: number) => boolean,
): boolean {
  const s = data.waterStart[i];
  const e = data.waterStart[i + 1];
  if (e <= s) return false;
  for (let j = s; j < e; j++) if (isSeaBody(data.waterIds[j])) return false;
  return true;
}

const KIND_CODE: Record<LandKind, number> = { continent: 0, island: 1, lakeIsland: 2 };

export interface LandTotals {
  count: number;
  continents: number;
  islands: number;
  lakeIslands: number;
  /** 全陸塊の合計（有効陸地）面積 */
  landKm2: number;
  continentKm2: number;
  /** 島と湖中島の合計 */
  islandKm2: number;
  worldKm2: number;
  /** 最大の陸塊の番号（なければ -1） */
  largestId: number;
}

export interface LandView {
  width: number;
  height: number;
  count: number;
  areaKm2: Float64Array;
  /** 0 = 大陸, 1 = 島, 2 = 湖中島 */
  kind: Uint8Array;
  autoKind: Uint8Array;
  /** 同じ種別の中での順位（1 から） */
  rankInKind: Int32Array;
  /** 構成国（領土の色）の数 */
  countryCount: Uint32Array;
  /** 名前・メモ・種別を設定した陸塊（番号 → 設定） */
  metaOf: Map<number, LandMetaEntry>;
  totals: LandTotals;
}

export interface LandViewOptions {
  width: number;
  height: number;
  meta: LandMeta;
  radiusKm: number;
  continentMinKm2: number;
  /** 水塊が外洋（海）か。false なら湖・内水面 */
  isSeaBody: (bodyId: number) => boolean;
  /** 色が国・管区（領土）か（未所属地を数えないため） */
  isCountryKey?: (key: number) => boolean;
}

export const kindOfCode = (c: number): LandKind => LAND_KINDS[c] ?? 'island';

/** ラベリング結果に、面積（km²）・種別・順位・名前の設定を重ねる */
export function buildLandView(data: LandMassStats, o: LandViewOptions): LandView {
  const n = data.count;
  const r2 = o.radiusKm * o.radiusKm;
  const areaKm2 = new Float64Array(n);
  const kind = new Uint8Array(n);
  const autoKind = new Uint8Array(n);
  const rankInKind = new Int32Array(n);
  const countryCount = new Uint32Array(n);
  // 目印（画像サイズが同じものだけ）→ 設定
  const metaBySeed = new Map<number, LandMetaEntry>();
  const prefix = `${o.width}x${o.height}:`;
  for (const [k, v] of Object.entries(o.meta)) {
    if (!k.startsWith(prefix)) continue;
    const [xs, ys] = k.slice(prefix.length).split(',');
    const x = Number(xs);
    const y = Number(ys);
    if (Number.isInteger(x) && Number.isInteger(y)) metaBySeed.set(y * o.width + x, v);
  }
  const metaOf = new Map<number, LandMetaEntry>();
  const counters = [0, 0, 0];
  const totals: LandTotals = {
    count: n,
    continents: 0,
    islands: 0,
    lakeIslands: 0,
    landKm2: 0,
    continentKm2: 0,
    islandKm2: 0,
    worldKm2: 4 * Math.PI * r2,
    largestId: n > 0 ? 0 : -1,
  };
  for (let i = 0; i < n; i++) {
    const a = data.areaUnit[i] * r2;
    areaKm2[i] = a;
    const auto = KIND_CODE[autoLandKind(a, isLakeOnly(data, i, o.isSeaBody), o.continentMinKm2)];
    autoKind[i] = auto;
    let k = auto;
    if (metaBySeed.size > 0) {
      const m = metaBySeed.get(data.seedY[i] * o.width + data.seedX[i]);
      if (m) {
        metaOf.set(i, m);
        if (m.kind) k = KIND_CODE[m.kind];
      }
    }
    kind[i] = k;
    // 番号は面積の大きい順なので、出会った順がそのまま種別内の順位
    rankInKind[i] = ++counters[k];
    totals.landKm2 += a;
    if (k === 0) {
      totals.continents++;
      totals.continentKm2 += a;
    } else {
      if (k === 1) totals.islands++;
      else totals.lakeIslands++;
      totals.islandKm2 += a;
    }
    let cc = 0;
    for (let j = data.colorStart[i]; j < data.colorStart[i + 1]; j++) if (!o.isCountryKey || o.isCountryKey(data.colorKey[j])) cc++;
    countryCount[i] = cc;
  }
  return { width: o.width, height: o.height, count: n, areaKm2, kind, autoKind, rankInKind, countryCount, metaOf, totals };
}

/** 表示名（未設定なら「大陸 #1」「島 #2」「湖中島 #3」。番号は全陸塊の面積順位） */
export function landName(view: Pick<LandView, 'kind' | 'metaOf'>, i: number): string {
  const n = view.metaOf.get(i)?.name;
  return n || `${LAND_KIND_LABELS[kindOfCode(view.kind[i])]} #${i + 1}`;
}

export function landSeedKeyOf(data: Pick<LandMassStats, 'seedX' | 'seedY'>, i: number, width: number, height: number): string {
  return landSeedKey(width, height, data.seedX[i], data.seedY[i]);
}

/** 「世界で 3 番目の陸塊 / 島として 1 位」 */
export function landRankText(view: Pick<LandView, 'kind' | 'rankInKind'>, i: number): string {
  return `世界で ${i + 1} 番目の陸塊 / ${LAND_KIND_LABELS[kindOfCode(view.kind[i])]}として ${view.rankInKind[i]} 位`;
}

export interface LandShare {
  key: number;
  areaKm2: number;
  pixels: number;
  /** 陸塊内のシェア（%） */
  sharePct: number;
}

/** 陸塊 i の構成国・管区の内訳（面積の大きい順） */
export function landBreakdown(data: LandMassStats, i: number, radiusKm: number): LandShare[] {
  const r2 = radiusKm * radiusKm;
  const total = data.areaUnit[i];
  const out: LandShare[] = [];
  for (let j = data.colorStart[i]; j < data.colorStart[i + 1]; j++) {
    out.push({
      key: data.colorKey[j],
      areaKm2: data.colorArea[j] * r2,
      pixels: data.colorPixels[j],
      sharePct: total > 0 ? (data.colorArea[j] / total) * 100 : 0,
    });
  }
  return out;
}

export interface LandRow {
  id: number;
  seedKey: string;
  name: string;
  named: boolean;
  kind: LandKind;
  autoKind: LandKind;
  areaKm2: number;
  pixelCount: number;
  /** 全陸塊（有効陸地）に対する割合（%） */
  landPct: number;
  /** 世界全体（4πR²）に対する割合（%） */
  worldPct: number;
  countryCount: number;
  /** 最も広い構成色（主要占有国） */
  mainKey: number;
  mainSharePct: number;
  rankInKind: number;
}

export function landRow(view: LandView, data: LandMassStats, i: number): LandRow {
  const a = view.areaKm2[i];
  const c0 = data.colorStart[i];
  const meta = view.metaOf.get(i);
  return {
    id: i,
    seedKey: landSeedKeyOf(data, i, view.width, view.height),
    name: landName(view, i),
    named: !!meta?.name,
    kind: kindOfCode(view.kind[i]),
    autoKind: kindOfCode(view.autoKind[i]),
    areaKm2: a,
    pixelCount: data.pixels[i],
    landPct: view.totals.landKm2 > 0 ? (a / view.totals.landKm2) * 100 : 0,
    worldPct: (a / view.totals.worldKm2) * 100,
    countryCount: view.countryCount[i],
    mainKey: data.colorStart[i + 1] > c0 ? data.colorKey[c0] : -1,
    mainSharePct: data.areaUnit[i] > 0 && data.colorStart[i + 1] > c0 ? (data.colorArea[c0] / data.areaUnit[i]) * 100 : 0,
    rankInKind: view.rankInKind[i],
  };
}

/** 面積の下限（km²）の選択肢 */
export const LAND_MIN_AREA_OPTIONS: readonly { value: number; label: string }[] = [
  { value: 0, label: 'すべて' },
  { value: 10, label: '10 km² 以上' },
  { value: 100, label: '100 km² 以上' },
  { value: 1_000, label: '1,000 km² 以上' },
  { value: 10_000, label: '10,000 km² 以上' },
  { value: 100_000, label: '100,000 km² 以上' },
];

export type LandSort = 'areaDesc' | 'areaAsc' | 'countries' | 'name';

export const LAND_SORT_LABELS: Record<LandSort, string> = {
  areaDesc: '面積の大きい順',
  areaAsc: '面積の小さい順',
  countries: '構成国の多い順',
  name: '名前順',
};

export type LandKindFilter = 'all' | LandKind;

export interface LandFilter {
  query?: string;
  minKm2?: number;
  kind?: LandKindFilter;
  sort?: LandSort;
  /** 条件に合わなくても残す陸塊（選択中のもの） */
  keepId?: number | null;
  /** 色の名前（国名での検索に使う） */
  colorName?: (key: number) => string;
}

/** 条件に合う陸塊の番号（並べ替え済み） */
export function filterLand(view: LandView, data: LandMassStats, f: LandFilter): number[] {
  const q = (f.query ?? '').trim().toLowerCase();
  const min = f.minKm2 ?? 0;
  const kindCode = f.kind && f.kind !== 'all' ? KIND_CODE[f.kind] : -1;
  const nameHit = new Map<number, boolean>();
  const colorMatches = (key: number) => {
    let h = nameHit.get(key);
    if (h === undefined) {
      h = !!f.colorName && f.colorName(key).toLowerCase().includes(q);
      nameHit.set(key, h);
    }
    return h;
  };
  const out: number[] = [];
  for (let i = 0; i < view.count; i++) {
    if (f.keepId === i) {
      out.push(i);
      continue;
    }
    if (view.areaKm2[i] < min) continue;
    if (kindCode >= 0 && view.kind[i] !== kindCode) continue;
    if (q) {
      let hit = landName(view, i).toLowerCase().includes(q) || `#${i + 1}` === q || LAND_KIND_LABELS[kindOfCode(view.kind[i])] === q;
      for (let j = data.colorStart[i]; !hit && j < data.colorStart[i + 1]; j++) hit = colorMatches(data.colorKey[j]);
      if (!hit) continue;
    }
    out.push(i);
  }
  switch (f.sort ?? 'areaDesc') {
    case 'areaAsc':
      out.reverse(); // 番号は面積の大きい順
      break;
    case 'countries':
      out.sort((a, b) => view.countryCount[b] - view.countryCount[a] || a - b);
      break;
    case 'name': {
      const names = new Map(out.map((i) => [i, landName(view, i)]));
      out.sort((a, b) => names.get(a)!.localeCompare(names.get(b)!, 'ja') || a - b);
      break;
    }
    default:
      break;
  }
  return out;
}

const HEADERS = [
  '順位',
  '名前',
  '種別',
  '面積(km²)',
  'ピクセル数',
  '全陸地比(%)',
  '世界比(%)',
  '構成国数',
  '主要占有国',
  '主要占有国シェア(%)',
];

/** 書き出し用の表（数値は桁区切りなし）。colorName は主要占有国の名前 */
export function landTable(rows: readonly LandRow[], format: TableFormat, colorName: (key: number) => string): string {
  const cells = rows.map((r) => [
    String(r.id + 1),
    r.name,
    LAND_KIND_LABELS[r.kind],
    r.areaKm2.toFixed(2),
    String(r.pixelCount),
    r.landPct.toFixed(6),
    r.worldPct.toFixed(6),
    String(r.countryCount),
    r.mainKey >= 0 ? colorName(r.mainKey) : '',
    r.mainSharePct.toFixed(2),
  ]);
  return formatTable(HEADERS, cells, format, [true, false, false, true, true, true, true, true, false, true]);
}
