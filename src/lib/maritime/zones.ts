/**
 * 領海・接続水域・排他的経済水域（EEZ）の定数と、計算前の見積もり（純粋関数）。
 *
 * 結果のグリッドは 1 セル = Uint16：上位 2bit が区分、下位 14bit が所属国（計測対象レイヤーのパレット ID）。
 */

/** 1 海里（nm）= 1.852 km */
export const NM_KM = 1.852;

/** 区分（上位 2bit） */
export const ZONE_NONE = 0;
export const ZONE_TERRITORIAL = 1;
export const ZONE_CONTIGUOUS = 2;
export const ZONE_EEZ = 3;

export const ZONE_SHIFT = 14;
export const OWNER_MASK = 0x3fff;
/** 所属国 ID の上限（14bit） */
export const MAX_OWNER_ID = OWNER_MASK;

export function packZone(zone: number, owner: number): number {
  return (zone << ZONE_SHIFT) | owner;
}

export function zoneOf(v: number): number {
  return v >>> ZONE_SHIFT;
}

export function ownerOf(v: number): number {
  return v & OWNER_MASK;
}

export function nmToKm(nm: number): number {
  return nm * NM_KM;
}

/** 距離設定のプリセット */
export interface ZoneDistances {
  territorialNm: number;
  contiguousNm: number;
  contiguousOn: boolean;
  eezNm: number;
  eezOn: boolean;
}

export const ZONE_PRESETS: Record<'unclos' | 'classic', { label: string; value: ZoneDistances }> = {
  unclos: {
    label: '現代 UNCLOS 12/24/200 nm',
    value: { territorialNm: 12, contiguousNm: 24, contiguousOn: true, eezNm: 200, eezOn: true },
  },
  classic: {
    label: '旧来 3 nm 領海',
    value: { territorialNm: 3, contiguousNm: 24, contiguousOn: false, eezNm: 200, eezOn: false },
  },
};

/** 距離設定を正規化する（領海 ≤ 接続水域 ≤ EEZ、0.1〜5000 nm） */
export function normalizeDistances(d: ZoneDistances): ZoneDistances {
  const clampNm = (v: number, def: number) => (Number.isFinite(v) ? Math.min(5000, Math.max(0.1, v)) : def);
  const territorialNm = clampNm(d.territorialNm, 12);
  const contiguousNm = Math.max(territorialNm, clampNm(d.contiguousNm, 24));
  const eezNm = Math.max(territorialNm, clampNm(d.eezNm, 200));
  return { territorialNm, contiguousNm, contiguousOn: !!d.contiguousOn, eezNm, eezOn: !!d.eezOn };
}

/** 中心角 θ（ラジアン）の弦の長さの 2 乗（単位球）。距離の比較はこれで行う（三角関数をループに入れない） */
export function chord2OfAngle(theta: number): number {
  if (!Number.isFinite(theta)) return Infinity;
  if (theta >= Math.PI) return 4;
  const c = 2 * Math.sin(theta / 2);
  return c * c;
}

/** 弦の長さの 2 乗 → 中心角（ラジアン） */
export function angleOfChord2(c2: number): number {
  return 2 * Math.asin(Math.min(1, Math.sqrt(Math.max(0, c2)) / 2));
}

export type MaritimeResolution = 'standard' | 'full';

/** 標準モードで計算グリッドの総セル数をこの値以下にする（20000×10000 → 10000×5000） */
export const STANDARD_MAX_CELLS = 10000 * 5000;

/** 計算グリッドの縮小率（標準: 総画素がしきい値を超えたら 1/2, 1/3 …、高精細: 等倍） */
export function gridScaleFor(width: number, height: number, resolution: MaritimeResolution): number {
  if (resolution === 'full') return 1;
  let s = 1;
  while (Math.ceil(width / s) * Math.ceil(height / s) > STANDARD_MAX_CELLS) s++;
  return s;
}

/** 1 バンドの作業セル数の上限（作業領域 ≈ 9 B/セル） */
export const DEFAULT_BAND_CELLS = 16 * 1024 * 1024;
/** 全面中間線の水塊でバンドを広げるときの上限（約 810 MB） */
export const MAX_BAND_CELLS = 90 * 1024 * 1024;
/** 作業領域のセルあたりバイト数（最近傍シード Int32 ＋ 距離 Float32 ＋ 通過フラグ Uint8） */
export const WORK_BYTES_PER_CELL = 9;

export interface MaritimeMemoryEstimate {
  scale: number;
  gridW: number;
  gridH: number;
  /** 結果グリッド（Worker に常駐）の MB */
  resultMB: number;
  /** GPU（R16UI タイル）の MB */
  gpuMB: number;
  /** 計算中の作業領域（1 バンドぶん）の MB */
  workMB: number;
  bands: number;
  /** km / セル（赤道） */
  kmPerCell: number;
}

const MB = 1024 * 1024;

/** 計算前のメモリ見積もり（シード配列は海岸の長さ次第なので含めない） */
export function estimateMaritimeMemory(
  width: number,
  height: number,
  resolution: MaritimeResolution,
  radiusKm: number,
  maxDistKm: number,
  bandCells = DEFAULT_BAND_CELLS,
): MaritimeMemoryEstimate {
  const scale = gridScaleFor(width, height, resolution);
  const gridW = Math.ceil(width / scale);
  const gridH = Math.ceil(height / scale);
  const plan = planBands(gridW, gridH, marginRows(gridH, maxDistKm / radiusKm), bandCells);
  const work = Math.max(...plan.map((b) => (b.ry1 - b.ry0) * gridW));
  return {
    scale,
    gridW,
    gridH,
    resultMB: (gridW * gridH * 2) / MB,
    gpuMB: (gridW * gridH * 2) / MB,
    workMB: (work * WORK_BYTES_PER_CELL) / MB,
    bands: plan.length,
    kmPerCell: ((2 * Math.PI) / gridW) * radiusKm,
  };
}

/** 最大距離（中心角）を覆うのりしろの行数 */
export function marginRows(gridH: number, maxAngle: number): number {
  if (!Number.isFinite(maxAngle)) return gridH;
  return Math.min(gridH, Math.ceil(maxAngle / (Math.PI / gridH)) + 2);
}

export interface BandPlan {
  /** 結果を書き込む行（グリッド行） */
  cy0: number;
  cy1: number;
  /** 作業する行（のりしろ込み） */
  ry0: number;
  ry1: number;
}

/** 緯度方向のバンド分割（各バンドの作業領域 ≦ bandCells、のりしろ margin 行を上下に足す） */
export function planBands(gridW: number, gridH: number, margin: number, bandCells: number): BandPlan[] {
  const maxRows = Math.max(1, Math.floor(bandCells / Math.max(1, gridW)));
  const core = maxRows - 2 * margin;
  if (core >= gridH || margin >= gridH) return [{ cy0: 0, cy1: gridH, ry0: 0, ry1: gridH }];
  // のりしろだけで上限を超えるなら、コアを最低限（のりしろの 1/4）確保して上限を少し超えるのを許す
  const coreRows = Math.max(core, Math.max(8, Math.ceil(margin / 4)));
  const out: BandPlan[] = [];
  for (let cy0 = 0; cy0 < gridH; cy0 += coreRows) {
    const cy1 = Math.min(gridH, cy0 + coreRows);
    out.push({ cy0, cy1, ry0: Math.max(0, cy0 - margin), ry1: Math.min(gridH, cy1 + margin) });
  }
  return out;
}
