import { normalizeHex } from '../color';
import { normalizePaletteEntry, type Palette, type PaletteEntry } from '../model';

/**
 * palette.json: { "#RRGGBB": { name, category, role, note }, ... }（キー昇順）。
 * role は 'land' | 'sea' | 'lake' | 'excluded'。旧形式の isExcluded も読み込める。
 */
export function serializePalette(palette: Palette): string {
  const sorted: Palette = {};
  for (const key of Object.keys(palette).sort()) {
    const e = palette[key];
    if (isEmptyEntry(e)) continue;
    sorted[key] = { name: e.name, category: e.category, role: e.role, note: e.note };
  }
  return JSON.stringify(sorted, null, 2) + '\n';
}

export function isEmptyEntry(e: PaletteEntry): boolean {
  return !e.name && !e.category && e.role === 'land' && !e.note;
}

/**
 * palette.json を読み込む。キーは "#RRGGBB" / "RRGGBB" / "#RGB" を受け付けて正規化する。
 * 欠けているフィールドは既定値で補い、旧形式の isExcluded は role に読み替える。
 */
export function parsePalette(text: string): Palette {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('JSON として読み込めませんでした。');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('palette.json の形式が正しくありません（色コードをキーとするオブジェクトが必要です）。');
  }
  const out: Palette = {};
  for (const [rawKey, value] of Object.entries(data as Record<string, unknown>)) {
    const hex = normalizeHex(rawKey);
    const entry = normalizePaletteEntry(value);
    if (!hex || !entry) continue;
    out[hex] = entry;
  }
  return out;
}
