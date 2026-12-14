/**
 * 「サンプル地図で試す」用の架空世界マップ（プログラム生成・純関数）。
 *
 * - 球面上の 3 次元座標で形を決めるので、どの解像度でも同じ世界になり、日付変更線・極点で継ぎ目が出ない。
 * - 大陸（うち 1 つは日付変更線をまたぐ、1 つは南極点を含む）・島・群島・内陸湖（湖中島つき）・
 *   国境（大陸ごとに複数の国）・未所属地・海を含む、アンチエイリアスなしのベタ塗り。
 * - 乱数は固定のハッシュなので、毎回まったく同じ画像になる（テストでも検証できる）。
 *
 * Worker で PNG にして通常の読み込みと同じ経路に流す（UI スレッドには RGBA を置かない）。
 * ビルド時の OGP 画像（vite.config.ts）もこの関数で描く。
 */

export type SampleRole = 'land' | 'sea' | 'lake' | 'excluded';

export interface SampleColor {
  hex: string;
  name: string;
  role: SampleRole;
  note: string;
}

export const SAMPLE_WIDTH = 1024;
export const SAMPLE_HEIGHT = 512;
export const SAMPLE_FILE_NAME = 'sample-world-1024x512.png';

const NOTE = 'サンプル地図';

/** 色の一覧（番号 = renderSampleIndex の値） */
export const SAMPLE_COLORS: readonly SampleColor[] = [
  { hex: '#2E6E9E', name: '大洋', role: 'sea', note: NOTE },
  { hex: '#5FA8D3', name: '大鏡湖', role: 'lake', note: `${NOTE}（内陸湖）` },
  { hex: '#B8B2A7', name: '無主地（係争地帯）', role: 'excluded', note: `${NOTE}（未所属地）` },
  { hex: '#E07A5F', name: 'アルデリア王国', role: 'land', note: NOTE },
  { hex: '#F2CC8F', name: 'ベルン連邦', role: 'land', note: NOTE },
  { hex: '#81B29A', name: 'カストラ共和国', role: 'land', note: NOTE },
  { hex: '#C08497', name: 'ドラヴィア公国', role: 'land', note: NOTE },
  { hex: '#9C89B8', name: 'エスペリア', role: 'land', note: `${NOTE}（日付変更線をまたぐ）` },
  { hex: '#F4A261', name: 'フェンリス自由国', role: 'land', note: NOTE },
  { hex: '#8AB17D', name: 'ガルダ帝国', role: 'land', note: NOTE },
  { hex: '#E9C46A', name: 'ハルモニア', role: 'land', note: NOTE },
  { hex: '#B5838D', name: 'イスカ連合', role: 'land', note: NOTE },
  { hex: '#D8E2DC', name: 'ノルド南極領', role: 'land', note: NOTE },
  { hex: '#CDB4DB', name: 'ルミナ南極領', role: 'land', note: NOTE },
  { hex: '#FFB4A2', name: 'エルミナ諸島連合', role: 'land', note: NOTE },
  { hex: '#90BE6D', name: 'サンゴ群島', role: 'land', note: NOTE },
  { hex: '#F28482', name: 'フロスト島', role: 'land', note: NOTE },
];

const OCEAN = 0;
const LAKE = 1;
const UNCLAIMED = 2;

const DEG = Math.PI / 180;

type Vec = [number, number, number];

function vecOf(latDeg: number, lonDeg: number): Vec {
  const la = latDeg * DEG;
  const lo = lonDeg * DEG;
  return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
}

const angle = (a: Vec, b: Vec) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));

// ---------------------------------------------------------------------------
// 固定の値ノイズ（3 次元、格子のハッシュ＋三重線形補間）
// ---------------------------------------------------------------------------

function hash3(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(z, 0x1b873593) ^ Math.imul(seed, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

function noise3(x: number, y: number, z: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const u = smooth(x - xi);
  const v = smooth(y - yi);
  const w = smooth(z - zi);
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz, seed);
  const x00 = c(0, 0, 0) + (c(1, 0, 0) - c(0, 0, 0)) * u;
  const x10 = c(0, 1, 0) + (c(1, 1, 0) - c(0, 1, 0)) * u;
  const x01 = c(0, 0, 1) + (c(1, 0, 1) - c(0, 0, 1)) * u;
  const x11 = c(0, 1, 1) + (c(1, 1, 1) - c(0, 1, 1)) * u;
  const y0 = x00 + (x10 - x00) * v;
  const y1 = x01 + (x11 - x01) * v;
  return y0 + (y1 - y0) * w;
}

/** 0〜1 のフラクタルノイズ（中心 0.5） */
function fbm(p: Vec, freq: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let f = freq;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise3(p[0] * f + 17.3, p[1] * f - 5.1, p[2] * f + 9.7, seed + o * 101);
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return sum / norm;
}

// ---------------------------------------------------------------------------
// 世界の設計
// ---------------------------------------------------------------------------

interface Blob {
  c: Vec;
  /** 角半径（rad） */
  r: number;
}

const blob = (lat: number, lon: number, rDeg: number): Blob => ({ c: vecOf(lat, lon), r: rDeg * DEG });

const LANDS: Blob[] = [
  // 西の大陸（いくつかのかたまり）：アルデリア・ベルン・カストラ・ドラヴィア。内陸に大鏡湖
  blob(29, -48, 30),
  blob(50, -72, 15),
  blob(-6, -20, 19),
  blob(8, -52, 12),
  // 日付変更線をまたぐ大陸：エスペリア・フェンリス
  blob(6, 176, 18),
  blob(24, -168, 10),
  blob(-10, 162, 9),
  // 東の大陸：ガルダ・ハルモニア・イスカ（一部が未所属地）
  blob(44, 98, 23),
  blob(24, 84, 12),
  blob(56, 124, 12),
  // 南極点を含む大陸：ノルド・ルミナ
  blob(-90, 0, 21),
  // 島・群島
  blob(-28, 62, 7),
  blob(-20, 75, 5),
  blob(-33, 132, 5.5),
  blob(-26, 142, 4.5),
  blob(-37, 151, 4),
  blob(58, -152, 7),
  blob(67, 22, 5.5),
  blob(-46, -118, 5),
];

/** 内陸湖（西の大陸の内側）と湖中島 */
const LAKE_CENTER = vecOf(31, -50);
const LAKE_R = 8 * DEG;
const LAKE_ISLAND_R = 2 * DEG;
/** 未所属地（東の大陸の一部） */
const UNCLAIMED_ZONE = blob(34, 112, 5);

interface Seed {
  v: Vec;
  color: number;
}

const seed = (lat: number, lon: number, color: number): Seed => ({ v: vecOf(lat, lon), color });

const COUNTRIES: Seed[] = [
  seed(45, -70, 3), // アルデリア王国
  seed(38, -28, 4), // ベルン連邦
  seed(10, -45, 5), // カストラ共和国
  seed(-14, -12, 6), // ドラヴィア公国
  seed(10, 166, 7), // エスペリア
  seed(4, -172, 8), // フェンリス自由国
  seed(55, 85, 9), // ガルダ帝国
  seed(30, 95, 10), // ハルモニア
  seed(46, 122, 11), // イスカ連合
  seed(-82, -60, 12), // ノルド南極領
  seed(-82, 120, 13), // ルミナ南極領
  seed(-25, 68, 14), // エルミナ諸島連合
  seed(-31, 141, 15), // サンゴ群島
  seed(60, -150, 16), // フロスト島
  seed(66, 22, 4), // 北の小島はベルン連邦の飛び地
];

/** p をノイズでずらした点（海岸線・国境を不規則にする） */
function warp(p: Vec, amount: number, freq: number, seed: number): Vec {
  const q: Vec = [
    p[0] + amount * (fbm(p, freq, 4, seed) - 0.5),
    p[1] + amount * (fbm(p, freq, 4, seed + 7) - 0.5),
    p[2] + amount * (fbm(p, freq, 4, seed + 13) - 0.5),
  ];
  const l = Math.hypot(q[0], q[1], q[2]);
  return [q[0] / l, q[1] / l, q[2] / l];
}

/** 球面上の点 p の色番号 */
export function sampleColorAt(p: Vec): number {
  // 陸らしさ（度）：ずらした位置から、いちばん食い込んでいる陸のかたまりまでの余裕＋海岸線のゆらぎ
  const w = warp(p, 0.16, 2.2, 5);
  let field = -180;
  for (const b of LANDS) field = Math.max(field, (b.r - angle(w, b.c)) / DEG);
  field += 9 * (fbm(p, 3.1, 5, 11) - 0.5) + 3.2 * (fbm(p, 11, 4, 23) - 0.5);
  if (field <= 0) return OCEAN;
  // 内陸湖（湖岸もゆらぐ）と湖中島
  const dl = angle(warp(p, 0.05, 9, 29), LAKE_CENTER);
  if (dl < LAKE_R && dl > LAKE_ISLAND_R) return LAKE;
  if (angle(warp(p, 0.06, 8, 41), UNCLAIMED_ZONE.c) < UNCLAIMED_ZONE.r) return UNCLAIMED;
  // 国：ゆらがせた位置にいちばん近い首都の国（国境が波打つ）
  const q = warp(p, 0.22, 4.5, 51);
  let best = COUNTRIES[0].color;
  let bestDot = -Infinity;
  for (const s of COUNTRIES) {
    const d = q[0] * s.v[0] + q[1] * s.v[1] + q[2] * s.v[2];
    if (d > bestDot) {
      bestDot = d;
      best = s.color;
    }
  }
  return best;
}

/** 正距円筒図法（width × height、画素中心で標本化）の色番号の配列 */
export function renderSampleIndex(width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  const cosLon = new Float64Array(width);
  const sinLon = new Float64Array(width);
  for (let x = 0; x < width; x++) {
    const lon = ((x + 0.5) / width) * 2 * Math.PI - Math.PI;
    cosLon[x] = Math.cos(lon);
    sinLon[x] = Math.sin(lon);
  }
  const p: Vec = [0, 0, 0];
  for (let y = 0; y < height; y++) {
    const lat = Math.PI / 2 - ((y + 0.5) / height) * Math.PI;
    const cl = Math.cos(lat);
    const sl = Math.sin(lat);
    for (let x = 0; x < width; x++) {
      p[0] = cl * cosLon[x];
      p[1] = cl * sinLon[x];
      p[2] = sl;
      out[y * width + x] = sampleColorAt(p);
    }
  }
  return out;
}

const rgbOf = (hex: string): [number, number, number] => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

/** 色番号の配列を RGBA（不透明）にする */
export function sampleIndexToRgba(index: Uint8Array, width: number, height: number): Uint8Array<ArrayBuffer> {
  const lut = SAMPLE_COLORS.map((c) => rgbOf(c.hex));
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const [r, g, b] = lut[index[i]];
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

export function renderSampleRgba(width = SAMPLE_WIDTH, height = SAMPLE_HEIGHT): Uint8Array<ArrayBuffer> {
  return sampleIndexToRgba(renderSampleIndex(width, height), width, height);
}
