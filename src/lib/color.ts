/** 色キー：0xRRGGBB の整数 */
export type ColorKey = number;

export function rgbToKey(r: number, g: number, b: number): ColorKey {
  return (r << 16) | (g << 8) | b;
}

/** 0xRRGGBB → "#RRGGBB"（大文字） */
export function keyToHex(key: ColorKey): string {
  return '#' + key.toString(16).padStart(6, '0').toUpperCase();
}

/** "#RRGGBB" / "RRGGBB" / "#RGB" → 0xRRGGBB。不正なら null。 */
export function hexToKey(hex: string): ColorKey | null {
  let h = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(h))
    h = h
      .split('')
      .map((c) => c + c)
      .join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return parseInt(h, 16);
}

/** "#RRGGBB" 形式に正規化。不正なら null。 */
export function normalizeHex(hex: string): string | null {
  const k = hexToKey(hex);
  return k === null ? null : keyToHex(k);
}

export function keyToRgb(key: ColorKey): [number, number, number] {
  return [(key >> 16) & 0xff, (key >> 8) & 0xff, key & 0xff];
}

/** 背景色に対して読みやすい文字色（白/黒） */
export function contrastText(key: ColorKey): string {
  const [r, g, b] = keyToRgb(key);
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return l > 140 ? '#000' : '#fff';
}
