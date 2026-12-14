import type { LatLon } from './geo/coords';

/**
 * 色の役割。
 * - land: 領土（面積集計の対象。他の land との境界は国境）
 * - sea: 海（集計から除外。land との境界は海岸線）
 * - lake: 湖・内水面（集計から除外。land との境界は湖岸線）
 * - excluded: その他除外（未所属地・背景など。集計から除外し、海岸線にも湖岸線にも数えない）
 */
export type ColorRole = 'land' | 'sea' | 'lake' | 'excluded';

export const COLOR_ROLES: readonly ColorRole[] = ['land', 'sea', 'lake', 'excluded'];

export const ROLE_LABELS: Record<ColorRole, string> = {
  land: '領土',
  sea: '海',
  lake: '湖・内水面',
  excluded: 'その他除外',
};

export const ROLE_SHORT: Record<ColorRole, string> = { land: '領土', sea: '海', lake: '湖', excluded: '除外' };

export const ROLE_HINTS: Record<ColorRole, string> = {
  land: '面積を集計する。ほかの領土との境界は国境',
  sea: '面積から除外。領土との境界は海岸線',
  lake: '面積から除外。領土との境界は湖岸線',
  excluded: '面積から除外。海岸線・湖岸線には数えない（未所属地・背景など）',
};

export function isColorRole(v: unknown): v is ColorRole {
  return v === 'land' || v === 'sea' || v === 'lake' || v === 'excluded';
}

/** 面積集計から除外する役割か */
export function isNonLand(role: ColorRole): boolean {
  return role !== 'land';
}

/** palette.json の 1 エントリ（キーは "#RRGGBB"） */
export interface PaletteEntry {
  name: string;
  category: string;
  role: ColorRole;
  note: string;
}

export type Palette = Record<string, PaletteEntry>;

export const EMPTY_ENTRY: PaletteEntry = { name: '', category: '', role: 'land', note: '' };

/**
 * 保存データ（localStorage・palette.json）の 1 エントリを正規化する。
 * 旧形式の isExcluded は true → 'sea'、false → 'land' として読み替える（後方互換）。
 */
export function normalizePaletteEntry(value: unknown): PaletteEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  return {
    name: typeof v.name === 'string' ? v.name : '',
    category: typeof v.category === 'string' ? v.category : '',
    role: isColorRole(v.role) ? v.role : v.isExcluded === true ? 'sea' : 'land',
    note: typeof v.note === 'string' ? v.note : '',
  };
}

export type MeasureKind = 'river' | 'coast' | 'route';

export const MEASURE_KIND_LABELS: Record<MeasureKind, string> = {
  river: '河川',
  coast: '海岸線',
  route: '航路・ルート',
};

export const MEASURE_KIND_COLORS: Record<MeasureKind, string> = {
  river: '#38BDF8',
  coast: '#FACC15',
  route: '#F472B6',
};

/** 保存された計測（頂点は緯度経度なので地図の解像度が変わっても有効） */
export interface Measurement {
  id: string;
  name: string;
  kind: MeasureKind;
  color: string;
  visible: boolean;
  points: LatLon[];
  createdAt: string;
  updatedAt: string;
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}
