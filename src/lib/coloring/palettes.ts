/** 塗り分けの色見本（資料・下塗りの目安用）。どのテーマも、先頭の 4 色だけで見分けやすい並びにしてある */

export interface PaletteTheme {
  id: string;
  name: string;
  colors: readonly string[];
}

export const PALETTE_THEMES: readonly PaletteTheme[] = [
  {
    id: 'pastel',
    name: 'パステル地図',
    colors: ['#F9C6C9', '#C6E5C3', '#FCE9A6', '#BEDAF4', '#DCCBEE', '#F9D2AC', '#BCE6E0', '#E2DED2'],
  },
  {
    id: 'clear',
    name: 'はっきり目安色',
    colors: ['#F08A8A', '#79C27C', '#F6D04D', '#6CA6DE', '#B388D6', '#F2A45C', '#5CC3BC', '#C4A484'],
  },
  {
    id: 'okabe',
    name: '色覚配慮（Okabe-Ito系）',
    colors: ['#E69F00', '#56B4E9', '#009E73', '#F0E442', '#0072B2', '#D55E00', '#CC79A7', '#999999'],
  },
  {
    id: 'classic',
    name: 'クラシカル淡色',
    colors: ['#E9D6A8', '#BFD0AE', '#E2B7A0', '#B4C6D6', '#CFB9D0', '#F0E6C6', '#A9C8C0', '#D0C6B6'],
  },
  {
    id: 'vivid',
    name: 'ビビッド',
    colors: ['#FF4D4F', '#2ECC5B', '#FFD21F', '#2F8CFF', '#A24BFF', '#FF8A1F', '#12C9C0', '#FF5FB0'],
  },
];

export function themeById(id: string): PaletteTheme {
  return PALETTE_THEMES.find((t) => t.id === id) ?? PALETTE_THEMES[0];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

const toHex = (rgb: [number, number, number]) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0').toUpperCase()).join('');

/** スロット slot の色。利用者が変えた色 → テーマの色 → （8 色を超えたら）自動で作った色 */
export function slotColor(theme: PaletteTheme, custom: Record<number, string> | undefined, slot: number): string {
  return custom?.[slot] ?? theme.colors[slot] ?? toHex(hslToRgb((slot * 137.508) % 360, 0.5, 0.72));
}

/** n 個の、すべて違う色（0xRRGGBB）。黒・白・灰色は避ける */
export function uniqueColors(n: number): Int32Array {
  const out = new Int32Array(n);
  const used = new Set<number>();
  for (let i = 0; i < n; i++) {
    const [r, g, b] = hslToRgb((i * 137.508) % 360, 0.55 + 0.1 * (i % 4), 0.42 + 0.06 * ((i >> 2) % 6));
    let key = (r << 16) | (g << 8) | b;
    while (used.has(key)) key = (key + 0x010307) & 0xffffff;
    used.add(key);
    out[i] = key;
  }
  return out;
}
