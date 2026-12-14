/**
 * 選択ハイライト（蛍光ペン風）の色と不透明度。
 * 選択範囲の面全体に蛍光色を半透明で重ね、境界をくっきりした蛍光色で縁取る（点滅はしない）。
 */

export interface HighlightPreset {
  name: string;
  hex: string;
}

export const HIGHLIGHT_PRESETS: readonly HighlightPreset[] = [
  { name: '蛍光ピンク', hex: '#FF2E93' },
  { name: '蛍光イエロー', hex: '#FFEE00' },
  { name: '蛍光シアン', hex: '#00F0FF' },
  { name: '蛍光ライム', hex: '#39FF14' },
  { name: '蛍光オレンジ', hex: '#FF7A00' },
];

/** 既定は白背景・暗い領土のどちらでも目立つ蛍光ピンク */
export const DEFAULT_HIGHLIGHT_COLOR = '#FF2E93';
export const DEFAULT_HIGHLIGHT_OPACITY = 0.45;
export const MIN_HIGHLIGHT_OPACITY = 0.1;
export const MAX_HIGHLIGHT_OPACITY = 0.85;

export function isHexColor(s: unknown): s is string {
  return typeof s === 'string' && /^#[0-9a-fA-F]{6}$/.test(s);
}

export function sanitizeHighlightColor(s: unknown): string {
  return isHexColor(s) ? s.toUpperCase() : DEFAULT_HIGHLIGHT_COLOR;
}

export function sanitizeHighlightOpacity(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_HIGHLIGHT_OPACITY;
  return Math.min(MAX_HIGHLIGHT_OPACITY, Math.max(MIN_HIGHLIGHT_OPACITY, v));
}

export function presetName(hex: string): string | null {
  const h = hex.toUpperCase();
  return HIGHLIGHT_PRESETS.find((p) => p.hex === h)?.name ?? null;
}

/** '#RRGGBB' → 0〜1 の RGB */
export function hexToUnitRgb(hex: string): [number, number, number] {
  const h = sanitizeHighlightColor(hex);
  return [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
}
