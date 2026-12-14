import { keyToHex, type ColorKey } from '../color';
import { centroidFromVectorSum } from '../geo/centroid';
import { sphereSurfaceArea } from '../geo/area';
import type { LatLon } from '../geo/coords';
import { EMPTY_ENTRY, type ColorRole, type Palette } from '../model';
import type { ColorStat, ImageStats } from './colorStats';

export interface ColorRow {
  key: ColorKey;
  hex: string;
  name: string;
  category: string;
  note: string;
  role: ColorRole;
  /** 面積集計から除外（role が land 以外） */
  excluded: boolean;
  count: number;
  areaKm2: number;
  /** 世界全体（4πR²）に対する % */
  worldPct: number;
  /** 除外色を除いた有効領土合計に対する %。除外色は null。 */
  effectivePct: number | null;
  stat: ColorStat;
}

export interface AreaSummary {
  rows: ColorRow[];
  worldAreaKm2: number;
  opaqueAreaKm2: number;
  excludedAreaKm2: number;
  seaAreaKm2: number;
  lakeAreaKm2: number;
  /** その他除外（未所属地・背景など） */
  otherExcludedAreaKm2: number;
  effectiveAreaKm2: number;
  transparentCount: number;
  semiTransparentCount: number;
}

/** 色集計（単位球）＋パレット＋惑星半径から、表示・書き出し用の行を作る */
export function summarize(stats: ImageStats, palette: Palette, radiusKm: number): AreaSummary {
  const r2 = radiusKm * radiusKm;
  const worldAreaKm2 = sphereSurfaceArea(radiusKm);
  let excludedAreaKm2 = 0;
  let opaqueAreaKm2 = 0;
  const byRole: Record<ColorRole, number> = { land: 0, sea: 0, lake: 0, excluded: 0 };
  const rows: ColorRow[] = stats.colors.map((c) => {
    const hex = keyToHex(c.key);
    const entry = palette[hex] ?? EMPTY_ENTRY;
    const areaKm2 = c.areaUnit * r2;
    opaqueAreaKm2 += areaKm2;
    byRole[entry.role] += areaKm2;
    if (entry.role !== 'land') excludedAreaKm2 += areaKm2;
    return {
      key: c.key,
      hex,
      name: entry.name,
      category: entry.category,
      note: entry.note,
      role: entry.role,
      excluded: entry.role !== 'land',
      count: c.count,
      areaKm2,
      worldPct: (areaKm2 / worldAreaKm2) * 100,
      effectivePct: null,
      stat: c,
    };
  });
  const effectiveAreaKm2 = opaqueAreaKm2 - excludedAreaKm2;
  for (const row of rows) {
    if (!row.excluded) row.effectivePct = effectiveAreaKm2 > 0 ? (row.areaKm2 / effectiveAreaKm2) * 100 : 0;
  }
  return {
    rows,
    worldAreaKm2,
    opaqueAreaKm2,
    excludedAreaKm2,
    seaAreaKm2: byRole.sea,
    lakeAreaKm2: byRole.lake,
    otherExcludedAreaKm2: byRole.excluded,
    effectiveAreaKm2,
    transparentCount: stats.transparentCount,
    semiTransparentCount: stats.semiTransparentCount,
  };
}

/**
 * 初回読み込み時の自動判定：最大面積の色を「海」にする候補。
 * 画像のどの色にもまだ役割（領土以外）が付いておらず、最大の色がパレット未登録で、
 * 透過がほとんどない（透過管区マップではない）ときだけ返す。ほかの色は変えない。
 */
export function autoSeaCandidate(stats: ImageStats, palette: Palette): ColorKey | null {
  const top = stats.colors[0];
  if (!top) return null;
  const total = stats.width * stats.height;
  if (total > 0 && stats.transparentCount / total >= 0.05) return null;
  if (stats.colors.length < 2) return null;
  if (palette[keyToHex(top.key)]) return null;
  for (const c of stats.colors) {
    const e = palette[keyToHex(c.key)];
    if (e && e.role !== 'land') return null;
  }
  return top.key;
}

export function statCentroid(stat: ColorStat): LatLon | null {
  return centroidFromVectorSum({ x: stat.sx, y: stat.sy, z: stat.sz });
}
