/**
 * 地図の WebGL2 レンダラー（正距円筒の 2D 表示と、方位図法の逆写像表示）。
 *
 * - 画像は「色 ID のインデックス」を整数テクスチャ配列（TEXTURE_2D_ARRAY、R8UI / R16UI、大量色のみ R32UI）に載せる。
 *   タイルは min(4096, MAX_TEXTURE_SIZE) 角、レイヤー = tileY·tilesX + tileX（lib/raster/tileGrid.ts と同じ対応）。
 *   Worker が 1 タイルずつ切り出して転送し、texSubImage3D で流し込む（RGBA はどこにも持たない）。
 * - 色は ID → パレット LUT（RGBA8、幅 256）で引く。A チャンネルは表示フラグ
 *   （不透明・ハイライト・切り抜き・非表示）で、選択・ホバー・切り抜き・海の透過の切り替えは LUT の書き換えだけで済む。
 * - 各画素はちょうど 1 枚のタイルに入るので、1 つのレイヤーを 1 枚のクアッドで描ける（のりしろ・継ぎ目なし）。
 *   経度方向（px）は画像幅で巡回、緯度方向（py）はクランプ。±180° にも部分タイルにも 1px の継ぎ目は出ない。
 * - 整数テクスチャは補間できないので、「なめらか表示」はシェーダー内で LUT の色を補間する
 *   （拡大時はバイリニア、縮小時は 1 画面ピクセルが覆う範囲を最大 4×4 点で平均）。
 * - 選択（ハイライト）は LUT のフラグで判定し、画面空間で境界を検出して静止した 2 トーンの輪郭（外側に濃色・内側に黄）で示す。
 *   点滅はしない。縮小表示時は最大 4×4 点サンプルし、輪郭にならない小島・飛び地は黄色の点として残す。
 *   選択以外を暗く（ライトテーマでは薄く）するのは設定を入れたときだけ。
 *
 * 領海・EEZ（任意）: 計算グリッド（Uint16 = 区分 2bit ＋ 所属国 14bit）を別の R16UI タイル配列に載せ、
 *   計測対象レイヤーのパスで水面（LUT の水フラグ）の画素にだけ所属国の色を重ねる（外縁線・中間線は画面空間で判定）。
 *
 * 図法表示（SPEC 4.5）: 出力ピクセルごとに
 *   画面 → 平面 (X, Y) → 視点座標の単位ベクトル → 回転行列 M → 世界ベクトル → (φ, λ) → テクセル
 * と逆写像する。式は lib/geo/projection.ts と同じ。
 */

import type { Mat3, ProjectionKind } from '../../lib/geo/projection';
import { maxPlaneRadius } from '../../lib/geo/projection';
import {
  buildPaletteLut,
  LUT_HIDDEN,
  LUT_HIGHLIGHT,
  LUT_ISOLATE,
  LUT_WATER,
  lutLayout,
  type IndexArray,
  type IndexBits,
  type LutLayout,
} from '../../lib/raster/indexer';
import { planTileGrid, tileOfPixel, tileRect, type TileGrid } from '../../lib/raster/tileGrid';

/** インデックス化したレイヤーの情報（画素データは含まない） */
export interface IndexedLayerSource {
  width: number;
  height: number;
  bits: IndexBits;
  /** ID → 0xRRGGBB（[0] = -1） */
  palette: Int32Array;
}

export interface RenderLayer {
  id: string;
  opacity: number;
  isTarget: boolean;
}

export interface View {
  /** CSS px / 画像 px */
  scale: number;
  /** 画像原点（左上）の画面位置（CSS px） */
  ox: number;
  oy: number;
}

/** 図法表示の枠（CSS px 基準）。lib/geo/projection.ts の ProjectionFrame と同じ形 */
export interface ProjectionView {
  kind: ProjectionKind;
  m: Mat3;
  /** CSS px / 平面単位（単位球） */
  zoom: number;
  cx: number;
  cy: number;
}

export interface RenderParams {
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  view: View;
  /** 指定すると図法表示（view は使わない） */
  projection?: ProjectionView | null;
  worldWidth: number;
  worldHeight: number;
  layers: RenderLayer[];
  highlightKey: number | null;
  /** 選択色以外を目立たなくする（none: しない / darken: 暗く / lighten: 薄く） */
  dim?: DimMode;
  /** 指定すると計測対象レイヤーのこの色だけを描く（切り抜き） */
  isolateKey?: number | null;
  /** 計測対象レイヤーで透過して描く色（海・湖の透過表示）。同じ Set を渡している間は LUT を書き換えない */
  hiddenKeys?: ReadonlySet<number> | null;
  smooth: boolean;
  /** 背景（地図の外）とチェッカーの配色 */
  theme?: MapTheme;
  /** 領海・EEZ の重ね描き */
  maritime?: MaritimeOverlay | null;
  /** 選択ハイライト（蛍光ペン風）の色と塗りの不透明度 */
  highlightStyle?: HighlightStyle;
  /** 水塊を選択中なら、そのマスク（highlightKey の代わりにこれでハイライトする） */
  selection?: SelectionMaskRef | null;
  /** 逆投影の一時プレビュー（setPreviewImage で載せた正距円筒の RGBA）を重ねる不透明度。null なら重ねない */
  preview?: { opacity: number } | null;
  /** 計測対象の色の代わりに描く表示用テクスチャ（setBaseImage の key）。null・未登録なら測定データの色で描く */
  base?: string | null;
  /** 地図の上に重ねる地球全体 */
  earth?: EarthOverlay | null;
}

/** 地図の上に重ねる地球全体の画像（key は setBaseImage の key。land なら二値画像の陸だけを単色で描く） */
export interface EarthOverlay {
  key: string;
  land: boolean;
  opacity: number;
}

/** 二値画像の海と陸の色（scripts/generate_earth_assets.py の SEA_RGB・LAND_RGB）と、重ねるときの陸の色 */
const EARTH_SEA = [0x2e / 255, 0x6e / 255, 0x9e / 255] as const;
const EARTH_LAND = [0xc8 / 255, 0xb9 / 255, 0x8f / 255] as const;
const EARTH_TINT = [0.976, 0.451, 0.086] as const;

export type DimMode = 'none' | 'darken' | 'lighten';

/** 選択ハイライトの見た目（面全体に半透明の蛍光色、境界はくっきりした蛍光色） */
export interface HighlightStyle {
  /** 0〜1 の RGB */
  color: [number, number, number];
  /** 塗りの不透明度（0〜1） */
  fill: number;
}

export const DEFAULT_HIGHLIGHT_STYLE: HighlightStyle = { color: [1, 0.18, 0.576], fill: 0.45 };

/** 水塊 1 つのビットマスク（id = layerId のレイヤーとして R8UI で載せておく。横 8 画素で 1 バイト） */
export interface SelectionMaskRef {
  layerId: string;
  /** 外接矩形（元画像 px）。経度方向は x0 から右へ巡回して w 画素 */
  x0: number;
  y0: number;
  w: number;
  h: number;
}

/** 領海・EEZ の重ね描き（計算グリッドは id = layerId のレイヤーとして R16UI で載せておく） */
export interface MaritimeOverlay {
  layerId: string;
  /** 計算グリッドの縮小率（元画像 px / セル） */
  scale: number;
  territorial: boolean;
  contiguous: boolean;
  eez: boolean;
  median: boolean;
  /** 塗りの不透明度（0〜1） */
  opacity: number;
  /** この所属国（パレット ID）だけを描く。null = すべて */
  onlyOwner: number | null;
  /** 中間線の色（0〜1 の RGB） */
  medianColor: [number, number, number];
  /** 水面の色（海・湖の役割）。同じ Set を渡している間は LUT を書き換えない */
  waterKeys: ReadonlySet<number>;
}

/** 地図の外の背景色と、透過部分のチェッカー 2 色（0〜1 の RGB） */
export interface MapTheme {
  clear: [number, number, number];
  checkerA: [number, number, number];
  checkerB: [number, number, number];
}

const hex3 = (h: string): [number, number, number] => [
  parseInt(h.slice(1, 3), 16) / 255,
  parseInt(h.slice(3, 5), 16) / 255,
  parseInt(h.slice(5, 7), 16) / 255,
];

export const MAP_THEMES: Record<'light' | 'dark', MapTheme> = {
  light: {
    clear: hex3('#cbd5e1'),
    checkerA: hex3('#ffffff'),
    checkerB: hex3('#e2e8f0'),
  },
  dark: {
    clear: hex3('#0b0f17'),
    checkerA: hex3('#212429'),
    checkerB: hex3('#2b2e36'),
  },
};

export interface ExportParams {
  width: number;
  height: number;
  /** 図法で描く（出力 px 基準の枠）。null なら view（正距円筒）で描く */
  projection: ProjectionView | null;
  /** 正距円筒で描くときの表示（出力 px 基準。画像 px → 出力 px） */
  view?: View;
  layers: RenderLayer[];
  highlightKey: number | null;
  /** 選択色以外を目立たなくする */
  dim?: DimMode;
  isolateKey: number | null;
  hiddenKeys?: ReadonlySet<number> | null;
  smooth: boolean;
  /** 背景色（0〜1 の RGBA）。null なら透明 */
  background: [number, number, number, number] | null;
  /** 輪郭の太さの倍率（画面の 1 CSS px が書き出しの何 px か） */
  devPx?: number;
  /** 領海・EEZ の重ね描き */
  maritime?: MaritimeOverlay | null;
  highlightStyle?: HighlightStyle;
  selection?: SelectionMaskRef | null;
  /** 計測対象の色の代わりに描く表示用テクスチャ（setBaseImage の key） */
  base?: string | null;
  /** 地図の上に重ねる地球全体 */
  earth?: EarthOverlay | null;
}

export interface RendererOptions {
  /** タイルの一辺の上限（既定 4096。MAX_TEXTURE_SIZE とこの値の小さいほう） */
  maxTileSize?: number;
}

const PROJ_CODE: Record<ProjectionKind, number> = {
  laea: 1,
  aeqd: 2,
  ortho: 3,
};

const VERT = `#version 300 es
in vec2 aPos;          // 0..1 の単位正方形
uniform vec4 uRect;    // 描画する矩形（クリップ座標 x0, y0, x1, y1）
void main() { gl_Position = vec4(mix(uRect.xy, uRect.zw, aPos), 0.0, 1.0); }
`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
uniform highp usampler2DArray uTiles; // 色 ID のタイル配列
uniform sampler2D uPalette;           // ID → RGB ＋ 表示フラグ
uniform ivec2 uImgSizeI;   // レイヤー画像のサイズ（px）
uniform vec2 uImgSize;
uniform ivec2 uTileSize;   // タイルの大きさ
uniform int uTilesX;       // 横方向のタイル数
uniform int uLutShift;     // LUT の幅 = 2^uLutShift（通常 8 = 256）
uniform vec2 uWorldSize;
uniform vec2 uOffset;
uniform float uScale;
uniform float uCanvasH;
uniform float uOpacity;
uniform int uKind;       // 0: 背景（市松）, 1: 画像
uniform int uChecker;    // 背景パスで市松を描くか
uniform int uSmooth;
uniform int uHighlightOn;
uniform int uDim;        // 0: なし, 1: 暗く, 2: 薄く
uniform int uIsolateOn;
uniform vec3 uHL;        // 選択ハイライトの蛍光色
uniform float uHLFill;   // 選択範囲の塗りの不透明度
uniform float uDevPx;    // 1 CSS px のデバイス px 数
uniform vec3 uCheckerA;
uniform vec3 uCheckerB;
// 図法表示
uniform int uProj;       // 0: 正距円筒（2D）, 1: LAEA, 2: AEQD, 3: 正射（地球儀）
uniform mat3 uRot;       // 視点座標 → 世界座標
uniform vec2 uCenter;    // 投影中心（デバイス px、上が 0）
uniform float uZoom;     // デバイス px / 平面単位
uniform int uNeedGrad;
// 領海・EEZ
uniform highp usampler2DArray uMar; // 区分（上位 2bit）＋所属国（下位 14bit）のタイル配列
uniform int uMarOn;
uniform ivec2 uMarSize;     // 計算グリッドのセル数
uniform ivec2 uMarTileSize;
uniform int uMarTilesX;
uniform int uMarScale;      // 元画像 px / セル
uniform int uMarShow;       // 1: 領海, 2: 接続水域, 4: EEZ, 8: 中間線
uniform float uMarOpacity;
uniform int uMarOwner;      // この所属国だけ（-1 = すべて）
uniform vec3 uMarMedian;    // 中間線の色
// 選択中の水塊のマスク（1 bit / 画素、横 8 画素で 1 バイト）
uniform highp usampler2DArray uSel;
uniform int uSelMode;       // 0: 色（LUT のフラグ）, 1: 水塊のマスク
uniform ivec4 uSelBox;      // 外接矩形 x0, y0, w, h（px、x は巡回）
uniform ivec2 uSelTileSize;
uniform int uSelTilesX;
// 逆投影の一時プレビュー（正距円筒の RGBA、プリマルチプライ）
uniform sampler2D uRgba;
// 表示用テクスチャ（衛星写真など。正距円筒の RGBA、ミップマップつき）。計測対象の色の代わりに描く
uniform sampler2D uBase;
uniform int uBaseOn;
uniform int uEarthLand;     // 地球の重ね描き（uKind 3）：1 なら陸だけを単色で描く
uniform vec3 uEarthSea;
uniform vec3 uEarthLandRgb;
uniform vec3 uEarthTint;
uniform vec2 uBaseSize;     // 表示用テクスチャの大きさ（px。測定データと違ってもよい）
out vec4 outColor;

const float PI = 3.141592653589793;
const uint F_OPAQUE = 1u;
const uint F_HIGHLIGHT = 2u;
const uint F_ISOLATE = 4u;
const uint F_HIDDEN = 8u;
const uint F_WATER = 16u;

// テクセル座標 → 画素（経度方向は巡回、緯度方向はクランプ）。
// GLSL の % は負数で未定義なので、巡回は float の mod で行う（整数値なので誤差なし）
ivec2 pixelOf(vec2 texel) {
  int px = clamp(int(mod(floor(texel.x), uImgSize.x)), 0, uImgSizeI.x - 1);
  int py = clamp(int(floor(texel.y)), 0, uImgSizeI.y - 1);
  return ivec2(px, py);
}

// 画素 → タイル配列の ID（tileGrid.ts の tileOfPixel と同じ）
uint idAt(ivec2 p) {
  int tx = p.x / uTileSize.x;
  int ty = p.y / uTileSize.y;
  int layer = ty * uTilesX + tx;
  return texelFetch(uTiles, ivec3(p.x - tx * uTileSize.x, p.y - ty * uTileSize.y, layer), 0).r;
}

vec4 lutAt(uint id) {
  uint mask = (1u << uint(uLutShift)) - 1u;
  return texelFetch(uPalette, ivec2(int(id & mask), int(id >> uint(uLutShift))), 0);
}

uint flagsOf(vec4 e) { return uint(e.a * 255.0 + 0.5); }

uint flagsAt(vec2 texel) { return flagsOf(lutAt(idAt(pixelOf(texel)))); }

// その画素の色（透過・非表示は a = 0）
vec4 colorAt(vec2 texel) {
  vec4 e = lutAt(idAt(pixelOf(texel)));
  uint f = flagsOf(e);
  float a = ((f & F_OPAQUE) != 0u && (f & F_HIDDEN) == 0u) ? 1.0 : 0.0;
  return vec4(e.rgb, a);
}

// なめらか表示：LUT の色をプリマルチプライして補間する
vec4 smoothColor(vec2 texel, vec2 fp) {
  vec4 acc = vec4(0.0);
  float fmax = max(fp.x, fp.y);
  if (fmax <= 1.0) {
    vec2 t = texel - 0.5;
    vec2 b = floor(t);
    vec2 f = t - b;
    vec4 c00 = colorAt(b + vec2(0.5, 0.5));
    vec4 c10 = colorAt(b + vec2(1.5, 0.5));
    vec4 c01 = colorAt(b + vec2(0.5, 1.5));
    vec4 c11 = colorAt(b + vec2(1.5, 1.5));
    c00.rgb *= c00.a; c10.rgb *= c10.a; c01.rgb *= c01.a; c11.rgb *= c11.a;
    acc = mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
  } else {
    int steps = int(min(4.0, ceil(fmax)));
    vec2 start = texel - fp * 0.5;
    for (int i = 0; i < 4; i++) {
      if (i >= steps) break;
      for (int j = 0; j < 4; j++) {
        if (j >= steps) break;
        vec2 p = start + (vec2(float(i), float(j)) + 0.5) / float(steps) * fp;
        vec4 c = colorAt(p);
        acc += vec4(c.rgb * c.a, c.a);
      }
    }
    acc /= float(steps * steps);
  }
  return acc.a > 0.0 ? vec4(acc.rgb / acc.a, acc.a) : vec4(0.0);
}

// 表示用テクスチャの色。透過・非表示（海の透過など）は測定データのフラグで決める。
// ミップマップの段は、画面 1 デバイス px あたりのテクセルの変化（gx, gy）を textureGrad に渡して選ぶ
// （暗黙の微分だと経度 ±180° の継ぎ目で値が跳び、線が出るため）
vec4 baseColor(vec2 texel, vec2 gx, vec2 gy, vec2 fp) {
  vec4 e = lutAt(idAt(pixelOf(texel)));
  uint f = flagsOf(e);
  float a = ((f & F_OPAQUE) != 0u && (f & F_HIDDEN) == 0u) ? 1.0 : 0.0;
  vec2 uv = texel / uImgSize;
  vec3 rgb;
  if (uSmooth == 0 && max(fp.x, fp.y) <= 1.0) {
    // ドット表示で拡大中：最も近い画素（経度方向は巡回）
    float qx = mod(floor(uv.x * uBaseSize.x), uBaseSize.x);
    float qy = clamp(floor(uv.y * uBaseSize.y), 0.0, uBaseSize.y - 1.0);
    rgb = texelFetch(uBase, ivec2(int(qx), int(qy)), 0).rgb;
  } else {
    rgb = textureGrad(uBase, uv, gx / uImgSize, gy / uImgSize).rgb;
  }
  return vec4(rgb, a);
}

// 平面 (X, Y)（単位球）→ 視点座標の単位ベクトル。定義域外なら w = 0
vec4 planeToView(vec2 P) {
  float r2 = dot(P, P);
  if (uProj == 1) {
    // LAEA: ρ = 2 sin(c/2) → (X√(1−ρ²/4), Y√(1−ρ²/4), 1−ρ²/2)
    if (r2 > 4.0) return vec4(0.0);
    return vec4(P * sqrt(max(0.0, 1.0 - 0.25 * r2)), 1.0 - 0.5 * r2, 1.0);
  }
  if (uProj == 2) {
    // AEQD: ρ = c → (X sinρ/ρ, Y sinρ/ρ, cosρ)
    float r = sqrt(r2);
    if (r > PI) return vec4(0.0);
    float k = r < 1e-6 ? 1.0 : sin(r) / r;
    return vec4(P * k, cos(r), 1.0);
  }
  // 正射: ρ = sin c → (X, Y, √(1−ρ²))
  if (r2 > 1.0) return vec4(0.0);
  return vec4(P, sqrt(max(0.0, 1.0 - r2)), 1.0);
}

// 画面（デバイス px、上が 0）→ 画像テクセル座標 (u, v)。写らなければ z = 0
vec3 texelAtProj(vec2 frag) {
  vec2 P = vec2(frag.x - uCenter.x, uCenter.y - frag.y) / uZoom;
  vec4 v = planeToView(P);
  if (v.w == 0.0) return vec3(0.0);
  vec3 w = uRot * v.xyz;
  float h = length(w.xy);
  float lat = atan(w.z, h);
  float lon = h < 1e-20 ? 0.0 : atan(w.y, w.x);
  float u = (lon + PI) / (2.0 * PI) * uImgSize.x;
  u = mod(u, uImgSize.x);
  float t = clamp((0.5 * PI - lat) / PI * uImgSize.y, 0.0, uImgSize.y - 0.5);
  return vec3(u, t, 1.0);
}

// テクセル座標の差（経度方向は近いほうを取る）
vec2 wrapDiff(vec2 d) {
  if (d.x > 0.5 * uImgSize.x) d.x -= uImgSize.x;
  else if (d.x < -0.5 * uImgSize.x) d.x += uImgSize.x;
  return d;
}

vec2 projGrad(vec2 frag, vec2 texel, vec2 dir) {
  vec3 a = texelAtProj(frag + dir);
  if (a.z != 0.0) return wrapDiff(a.xy - texel);
  vec3 b = texelAtProj(frag - dir);
  if (b.z != 0.0) return wrapDiff(texel - b.xy);
  return vec2(0.0);
}

vec4 checker(vec2 frag) {
  vec2 cell = floor(frag / (10.0 * uDevPx));
  float k = mod(cell.x + cell.y, 2.0);
  return vec4(mix(uCheckerA, uCheckerB, k), 1.0);
}

// 画素がマスクの水塊か（外接矩形の外は false）
bool selMaskAt(ivec2 p) {
  int dx = p.x - uSelBox.x;
  if (dx < 0) dx += uImgSizeI.x;
  int dy = p.y - uSelBox.y;
  if (dx >= uSelBox.z || dy < 0 || dy >= uSelBox.w) return false;
  int bx = dx >> 3;
  int tx = bx / uSelTileSize.x;
  int ty = dy / uSelTileSize.y;
  uint v = texelFetch(uSel, ivec3(bx - tx * uSelTileSize.x, dy - ty * uSelTileSize.y, ty * uSelTilesX + tx), 0).r;
  return ((v >> uint(dx & 7)) & 1u) != 0u;
}

bool isHL(vec2 texel) {
  if (uSelMode == 1) return selMaskAt(pixelOf(texel));
  return (flagsAt(texel) & F_HIGHLIGHT) != 0u;
}

// 画素 → 計算グリッドの値（タイル配列の引き方は idAt と同じ）
uint marRaw(ivec2 p) {
  ivec2 c = ivec2(min(p.x / uMarScale, uMarSize.x - 1), min(p.y / uMarScale, uMarSize.y - 1));
  int tx = c.x / uMarTileSize.x;
  int ty = c.y / uMarTileSize.y;
  return texelFetch(uMar, ivec3(c.x - tx * uMarTileSize.x, c.y - ty * uMarTileSize.y, ty * uMarTilesX + tx), 0).r;
}

// 表示する値：-1 = 水面でない（線を引かない）、0 = 表示しない水面、それ以外 = 区分 << 14 | 所属国
int marAt(vec2 texel) {
  ivec2 p = pixelOf(texel);
  if ((flagsOf(lutAt(idAt(p))) & F_WATER) == 0u) return -1;
  uint v = marRaw(p);
  int z = int(v >> 14u);
  if (z == 0) return 0;
  if ((uMarShow & (1 << (z - 1))) == 0) return 0;
  if (uMarOwner >= 0 && int(v & 16383u) != uMarOwner) return 0;
  return int(v);
}

// 隣の値 w から線の種類（2 = 中間線、1 = 外縁線、0 = なし）
int marLine(int w, int owner, int z) {
  if (w < 0) return 0;
  if (w > 0 && (w & 16383) != owner) return 2;
  int zw = w == 0 ? 4 : (w >> 14);
  return zw > z ? 1 : 0;
}

// 領海・EEZ を重ねる（塗りは所属国の色。領海 濃・接続水域 中・EEZ 淡、外縁は暗い線、国どうしの境は中間線）
vec4 overlayMaritime(vec4 c, vec2 texel, vec2 gx, vec2 gy) {
  int v = marAt(texel);
  if (v <= 0) return c;
  int z = v >> 14;
  int owner = v & 16383;
  vec3 oc = lutAt(uint(owner)).rgb;
  float r = uDevPx;
  int f = marLine(marAt(texel + gx * r), owner, z) | marLine(marAt(texel - gx * r), owner, z) |
          marLine(marAt(texel + gy * r), owner, z) | marLine(marAt(texel - gy * r), owner, z);
  vec4 o;
  if ((f & 2) != 0 && (uMarShow & 8) != 0) o = vec4(uMarMedian, 0.95);
  else if ((f & 1) != 0) o = vec4(oc * 0.55, 0.95);
  else o = vec4(oc, (z == 1 ? 0.62 : z == 2 ? 0.42 : 0.26) * uMarOpacity);
  float a = o.a + c.a * (1.0 - o.a);
  return vec4((o.rgb * o.a + c.rgb * c.a * (1.0 - o.a)) / max(a, 1e-6), a);
}

// 選択範囲の境界から約 2.5 CSS px 以内か（蛍光色の縁取り）。細い部分を取りこぼさないよう 2 つの半径で調べる。
// gx, gy は画面 1 デバイス px あたりのテクセルの変化（図法ビューは近傍で線形近似）
bool onHLEdge(vec2 texel, vec2 gx, vec2 gy) {
  const vec2 dirs[8] = vec2[8](
    vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0),
    vec2(0.7071, 0.7071), vec2(-0.7071, 0.7071), vec2(0.7071, -0.7071), vec2(-0.7071, -0.7071)
  );
  float r1 = 1.25 * uDevPx;
  float r2 = 2.5 * uDevPx;
  for (int i = 0; i < 8; i++) {
    vec2 d = gx * dirs[i].x + gy * dirs[i].y;
    if (!isHL(texel + d * r1) || !isHL(texel + d * r2)) return true;
  }
  return false;
}

void main() {
  vec2 frag = vec2(gl_FragCoord.x, uCanvasH - gl_FragCoord.y);
  vec2 texel;
  vec2 gx = vec2(0.0);
  vec2 gy = vec2(0.0);

  if (uProj == 0) {
    vec2 w = (frag - uOffset) / uScale;
    if (w.x < 0.0 || w.y < 0.0 || w.x >= uWorldSize.x || w.y >= uWorldSize.y) discard;
    if (uKind == 0) {
      if (uChecker == 0) discard;
      outColor = checker(frag);
      return;
    }
    texel = w / uWorldSize * uImgSize;
    gx = vec2(uImgSize.x / uWorldSize.x / uScale, 0.0);
    gy = vec2(0.0, uImgSize.y / uWorldSize.y / uScale);
  } else {
    vec3 t0 = texelAtProj(frag);
    if (t0.z == 0.0) discard;
    if (uKind == 0) {
      if (uChecker == 0) discard;
      outColor = checker(frag);
      return;
    }
    texel = t0.xy;
    if (uNeedGrad == 1) {
      gx = projGrad(frag, texel, vec2(1.0, 0.0));
      gy = projGrad(frag, texel, vec2(0.0, 1.0));
    }
  }

  if (uKind == 2) {
    // 逆投影のプレビュー：プリマルチプライの RGBA を線形補間して、割り戻して重ねる
    vec4 s = texture(uRgba, vec2(texel.x / uImgSize.x, texel.y / uImgSize.y));
    if (s.a <= 0.0) discard;
    outColor = vec4(s.rgb / s.a, s.a * uOpacity);
    return;
  }

  if (uKind == 3) {
    // 地球全体の重ね描き。陸だけのときは、海の色 → 陸の色の割合（縮小した海岸線では中間）を不透明度にする
    vec3 e = textureGrad(uBase, texel / uImgSize, gx / uImgSize, gy / uImgSize).rgb;
    if (uEarthLand == 1) {
      vec3 d = uEarthLandRgb - uEarthSea;
      float land = clamp(dot(e - uEarthSea, d) / dot(d, d), 0.0, 1.0);
      if (land <= 0.0) discard;
      outColor = vec4(uEarthTint, land * uOpacity);
    } else outColor = vec4(e, uOpacity);
    return;
  }

  if (uIsolateOn == 1 && (flagsAt(texel) & F_ISOLATE) == 0u) discard;

  // 1 画面ピクセルあたりのテクセル数
  vec2 fp = vec2(max(abs(gx.x), abs(gy.x)), max(abs(gx.y), abs(gy.y)));
  vec4 c = uBaseOn == 1 ? baseColor(texel, gx, gy, fp) : uSmooth == 1 ? smoothColor(texel, fp) : colorAt(texel);
  if (uMarOn == 1) c = overlayMaritime(c, texel, gx, gy);

  if (uHighlightOn == 1) {
    float fmax = max(fp.x, fp.y);
    bool hit = false;
    if (fmax <= 1.0) {
      hit = isHL(texel);
    } else {
      int steps = int(min(4.0, ceil(fmax)));
      vec2 start = texel - fp * 0.5;
      for (int i = 0; i < 4; i++) {
        if (i >= steps || hit) break;
        for (int j = 0; j < 4; j++) {
          if (j >= steps) break;
          vec2 p = start + (vec2(float(i), float(j)) + 0.5) / float(steps) * fp;
          if (isHL(p)) { hit = true; break; }
        }
      }
    }
    if (hit) {
      // 蛍光ペン風：境界はくっきりした蛍光色、内側は蛍光色を半透明で重ねる。
      // 中心が選択範囲でない（縮小表示で 1 画面 px に収まる小島）なら蛍光色の点として見せる
      if (!isHL(texel) || onHLEdge(texel, gx, gy)) {
        c = vec4(uHL, 1.0);
      } else {
        c = vec4(mix(c.rgb, uHL, uHLFill), max(c.a, uHLFill));
      }
    } else if (uDim == 1) {
      c.rgb *= 0.35;
    } else if (uDim == 2) {
      c.rgb = mix(c.rgb, vec3(1.0), 0.7);
    }
  }
  outColor = vec4(c.rgb, c.a * uOpacity);
}
`;

const UNIFORM_NAMES = [
  'uRect',
  'uTiles',
  'uPalette',
  'uImgSizeI',
  'uImgSize',
  'uTileSize',
  'uTilesX',
  'uLutShift',
  'uWorldSize',
  'uOffset',
  'uScale',
  'uCanvasH',
  'uOpacity',
  'uKind',
  'uChecker',
  'uSmooth',
  'uHighlightOn',
  'uDim',
  'uIsolateOn',
  'uHL',
  'uHLFill',
  'uDevPx',
  'uCheckerA',
  'uCheckerB',
  'uProj',
  'uRot',
  'uCenter',
  'uZoom',
  'uNeedGrad',
  'uMar',
  'uMarOn',
  'uMarSize',
  'uMarTileSize',
  'uMarTilesX',
  'uMarScale',
  'uMarShow',
  'uMarOpacity',
  'uMarOwner',
  'uMarMedian',
  'uSel',
  'uSelMode',
  'uSelBox',
  'uSelTileSize',
  'uSelTilesX',
  'uRgba',
  'uBase',
  'uBaseOn',
  'uBaseSize',
  'uEarthLand',
  'uEarthSea',
  'uEarthLandRgb',
  'uEarthTint',
] as const;

type Uniforms = Record<(typeof UNIFORM_NAMES)[number], WebGLUniformLocation | null>;

interface LayerEntry {
  src: IndexedLayerSource;
  grid: TileGrid;
  tex: WebGLTexture;
  lutTex: WebGLTexture;
  layout: LutLayout;
  /** LUT の CPU 側の写し（フラグの書き換え用） */
  lut: Uint8Array<ArrayBuffer>;
  /** タイルごとの転送済みフラグ */
  uploaded: Uint8Array;
  /** 0xRRGGBB → ID（フラグの書き換えで使う。必要になったら作る） */
  idOfKey: Map<number, number> | null;
  applied: {
    highlight: number | null;
    isolate: number | null;
    hidden: ReadonlySet<number> | null;
    water: ReadonlySet<number> | null;
  };
}

const FORMAT: Record<IndexBits, { internal: number; type: number }> = {
  8: { internal: 0x8232 /* R8UI */, type: 0x1401 /* UNSIGNED_BYTE */ },
  16: { internal: 0x8234 /* R16UI */, type: 0x1403 /* UNSIGNED_SHORT */ },
  32: { internal: 0x8236 /* R32UI */, type: 0x1405 /* UNSIGNED_INT */ },
};

export const FORMAT_NAME: Record<IndexBits, string> = {
  8: 'R8UI',
  16: 'R16UI',
  32: 'R32UI',
};

/** 1 回の描画パスの設定（画面描画と書き出しで共通） */
interface PassParams {
  /** 描画先のデバイス px サイズ */
  w: number;
  h: number;
  /** 2D 表示（デバイス px 基準） */
  scale: number;
  ox: number;
  oy: number;
  /** 図法表示（デバイス px 基準） */
  proj: {
    code: number;
    m: Float32Array;
    zoom: number;
    cx: number;
    cy: number;
    rMax: number;
  } | null;
  worldWidth: number;
  worldHeight: number;
  layers: RenderLayer[];
  highlightKey: number | null;
  dim: DimMode;
  isolateKey: number | null;
  hiddenKeys: ReadonlySet<number> | null;
  checker: boolean;
  smooth: boolean;
  /** 1 CSS px のデバイス px 数（輪郭の太さ・チェッカーの大きさ） */
  devPx: number;
  theme: MapTheme;
  maritime: MaritimeOverlay | null;
  hl: HighlightStyle;
  selection: SelectionMaskRef | null;
  preview?: { opacity: number } | null;
  base: string | null;
  earth: EarthOverlay | null;
}

/** 表示用テクスチャ（ミップマップつきの TEXTURE_2D） */
interface BaseImageEntry {
  tex: WebGLTexture;
  w: number;
  h: number;
}

export class MapRenderer {
  private gl: WebGL2RenderingContext;
  private program!: WebGLProgram;
  private vao!: WebGLVertexArrayObject;
  private u!: Uniforms;
  private layers = new Map<string, LayerEntry>();
  /** コンテキスト復帰時に作り直すためのレイヤー情報（画素データは持たない） */
  private sources = new Map<string, IndexedLayerSource>();
  private readFbo: WebGLFramebuffer | null = null;
  /** 画像を描かないパスでも、サンプラーの型に合うテクスチャをつないでおくための 1×1 のダミー */
  private dummyTiles!: WebGLTexture;
  private dummyLut!: WebGLTexture;
  private readBuf = new Uint32Array(4);
  private lost = false;
  /** 逆投影の一時プレビュー（正距円筒の RGBA テクスチャ） */
  private previewTex: WebGLTexture | null = null;
  private previewSize = { w: 0, h: 0 };
  /** 表示用テクスチャ（衛星写真など）。key は呼び出し側が決める（画像の URL） */
  private baseImages = new Map<string, BaseImageEntry>();
  readonly maxTextureSize: number;
  readonly maxArrayLayers: number;
  /** 書き出しできる最大辺（px） */
  readonly maxExportSize: number;
  /** タイルの一辺の上限 */
  readonly tileLimit: number;
  /** コンテキストが復帰したとき（レイヤーを作り直してタイルを Worker から送り直してもらう） */
  onRestored: ((layers: [string, IndexedLayerSource][]) => void) | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    options: RendererOptions = {},
  ) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      depth: false,
      stencil: false,
    });
    if (!gl) throw new Error('このブラウザは WebGL2 に対応していません。');
    this.gl = gl;
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.maxArrayLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number;
    const vp = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    this.maxExportSize = Math.min(16384, vp[0], this.maxTextureSize);
    this.tileLimit = Math.min(this.maxTextureSize, options.maxTileSize ?? 4096);
    this.init();
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestoredEvent);
  }

  private onLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
    // 失われたテクスチャの参照を捨てる（削除は無効な呼び出しになるだけで害はない）
    for (const l of this.layers.values()) {
      this.gl.deleteTexture(l.tex);
      this.gl.deleteTexture(l.lutTex);
    }
    this.layers.clear();
    this.readFbo = null;
    this.previewTex = null;
    for (const b of this.baseImages.values()) this.gl.deleteTexture(b.tex);
    this.baseImages.clear();
  };

  private onRestoredEvent = () => {
    this.lost = false;
    this.layers.clear();
    this.baseImages.clear(); // 表示用テクスチャは呼び出し側（displayTextures）が取得済みの画像から載せ直す
    this.init();
    const entries = [...this.sources];
    this.sources.clear();
    this.onRestored?.(entries);
  };

  private init(): void {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(`シェーダーのコンパイルに失敗: ${gl.getShaderInfoLog(s)}`);
      }
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`シェーダーのリンクに失敗: ${gl.getProgramInfoLog(prog)}`);
    }
    this.program = prog;
    this.u = Object.fromEntries(UNIFORM_NAMES.map((n) => [n, gl.getUniformLocation(prog, n)])) as Uniforms;

    // 単位正方形（TRIANGLE_STRIP）。位置と大きさは uRect で決める
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.dummyTiles = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.dummyTiles);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8UI, 1, 1, 1);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    this.dummyLut = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.dummyLut);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private bindDummies(): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.dummyTiles);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.dummyLut);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.dummyTiles);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.dummyTiles);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.dummyLut);
    gl.activeTexture(gl.TEXTURE0);
  }

  has(id: string): boolean {
    return this.layers.has(id);
  }

  /** WebGL コンテキストが失われているか（復帰すると onRestored が呼ばれる） */
  get isLost(): boolean {
    return this.lost;
  }

  /** すべてのタイルを転送し終えたか */
  isComplete(id: string): boolean {
    const l = this.layers.get(id);
    return !!l && l.uploaded.every((v) => v === 1);
  }

  ids(): string[] {
    return [...this.layers.keys()];
  }

  /** そのレイヤーのタイル構成 */
  gridOf(id: string): TileGrid | null {
    return this.layers.get(id)?.grid ?? null;
  }

  /** そのレイヤーを何枚のタイル（配列のレイヤー）に分けて載せたか */
  tileCount(id: string): number {
    return this.layers.get(id)?.grid.layers ?? 0;
  }

  /** 画像 width×height のタイル構成（確保はしない） */
  planGrid(width: number, height: number): TileGrid {
    return planTileGrid(width, height, this.maxTextureSize, this.maxArrayLayers, this.tileLimit);
  }

  private clearErrors(): void {
    const gl = this.gl;
    for (let i = 0; i < 16 && gl.getError() !== gl.NO_ERROR; i++);
  }

  private glFail(what: string, mb: number): Error {
    const err = this.gl.getError();
    if (err === this.gl.NO_ERROR) return new Error(what);
    return new Error(
      err === this.gl.OUT_OF_MEMORY
        ? `${what}に必要な GPU メモリ（約 ${mb} MB）を確保できませんでした（面積集計・計測は有効です）。`
        : `${what}で WebGL エラー 0x${err.toString(16)} が発生しました（面積集計・計測は有効です）。`,
    );
  }

  /**
   * レイヤーのテクスチャ配列と LUT を確保する（タイルの中身は uploadTile で流し込む）。
   * 同じ id のレイヤーがあれば削除して作り直す。
   */
  createLayer(id: string, src: IndexedLayerSource): TileGrid {
    const gl = this.gl;
    if (this.lost) throw new Error('WebGL コンテキストが失われています。');
    this.remove(id);
    const grid = this.planGrid(src.width, src.height);
    const layout = lutLayout(src.palette.length, this.maxTextureSize);
    const fmt = FORMAT[src.bits];
    this.clearErrors();

    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, fmt.internal, grid.tileW, grid.tileH, grid.layers);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    const mb = Math.round((grid.tileW * grid.tileH * grid.layers * (src.bits / 8)) / 1024 / 1024);
    if (gl.getError() !== gl.NO_ERROR) {
      gl.deleteTexture(tex);
      throw this.glFail(`画像 ${src.width}×${src.height}px の表示`, mb);
    }

    const lut = buildPaletteLut(src.palette, layout);
    const lutTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, layout.width, layout.height);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, layout.width, layout.height, gl.RGBA, gl.UNSIGNED_BYTE, lut);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (gl.getError() !== gl.NO_ERROR) {
      gl.deleteTexture(tex);
      gl.deleteTexture(lutTex);
      throw this.glFail('パレット表の転送', Math.round(lut.byteLength / 1024 / 1024));
    }

    this.layers.set(id, {
      src,
      grid,
      tex,
      lutTex,
      layout,
      lut,
      uploaded: new Uint8Array(grid.layers),
      idOfKey: null,
      applied: { highlight: null, isolate: null, hidden: null, water: null },
    });
    this.sources.set(id, src);
    return grid;
  }

  /** タイル 1 枚（tileRect の矩形ぶんのインデックス）を流し込む */
  uploadTile(id: string, layer: number, data: IndexArray): void {
    const gl = this.gl;
    const l = this.layers.get(id);
    if (!l || this.lost) return;
    const r = tileRect(l.grid, layer);
    if (data.length !== r.w * r.h) throw new Error('タイルの大きさが合いません。');
    const fmt = FORMAT[l.src.bits];
    this.clearErrors();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, l.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, r.w, r.h, 1, gl.RED_INTEGER, fmt.type, data);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    if (gl.getError() !== gl.NO_ERROR) throw this.glFail('タイルの転送', Math.round(data.byteLength / 1024 / 1024));
    l.uploaded[layer] = 1;
  }

  remove(id: string): void {
    const l = this.layers.get(id);
    if (l) {
      this.gl.deleteTexture(l.tex);
      this.gl.deleteTexture(l.lutTex);
    }
    this.layers.delete(id);
    this.sources.delete(id);
  }

  /**
   * 表示用テクスチャ（衛星写真など、正距円筒の画像）を key で載せる。同じ key があれば置き換える。
   * ミップマップを作り、経度方向は巡回させる（縮小表示・図法ビューでもちらつかない）。
   * 画素は ImageBitmap のまま GPU に渡す（UI スレッドで RGBA 配列を持たない）。一辺が maxTextureSize を超える画像は呼び出し側で縮めておく。
   */
  setBaseImage(key: string, img: ImageBitmap): void {
    if (this.lost) throw new Error('WebGL コンテキストが失われています。');
    if (img.width < 1 || img.height < 1 || img.width > this.maxTextureSize || img.height > this.maxTextureSize) {
      throw new Error(`表示用の画像（${img.width}×${img.height}px）が GPU の上限 ${this.maxTextureSize}px を超えています。`);
    }
    this.removeBaseImage(key);
    const gl = this.gl;
    this.clearErrors();
    const tex = gl.createTexture()!;
    const levels = Math.floor(Math.log2(Math.max(img.width, img.height))) + 1;
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, img.width, img.height);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    if (gl.getError() !== gl.NO_ERROR) {
      gl.deleteTexture(tex);
      throw this.glFail('表示用の画像の転送', Math.ceil((img.width * img.height * 16) / 3 / 1024 / 1024));
    }
    this.baseImages.set(key, { tex, w: img.width, h: img.height });
  }

  hasBaseImage(key: string): boolean {
    return this.baseImages.has(key);
  }

  baseImageKeys(): string[] {
    return [...this.baseImages.keys()];
  }

  removeBaseImage(key: string): void {
    const b = this.baseImages.get(key);
    if (b) this.gl.deleteTexture(b.tex);
    this.baseImages.delete(key);
  }

  /**
   * 画素 (px, py) の色 ID を GPU のテクスチャから 1 texel だけ読み戻す（カーソル直下の色）。
   * まだ転送していない・読めないときは null。
   */
  readIndex(id: string, px: number, py: number): number | null {
    const gl = this.gl;
    const l = this.layers.get(id);
    if (!l || this.lost) return null;
    const a = tileOfPixel(l.grid, px, py);
    if (!l.uploaded[a.layer]) return null;
    try {
      if (!this.readFbo) this.readFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.readFbo);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, l.tex, 0, a.layer);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
      gl.readPixels(a.lx, a.ly, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, this.readBuf);
      return this.readBuf[0];
    } catch {
      return null;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  }

  /** 表示状態（ハイライト・切り抜き・非表示）を LUT のフラグに反映する。変わった行だけ転送する */
  private applyState(
    l: LayerEntry,
    highlight: number | null,
    isolate: number | null,
    hidden: ReadonlySet<number> | null,
    water: ReadonlySet<number> | null = l.applied.water,
  ): void {
    const a = l.applied;
    if (a.highlight === highlight && a.isolate === isolate && a.hidden === hidden && a.water === water) return;
    if (!l.idOfKey) {
      l.idOfKey = new Map();
      for (let i = 1; i < l.src.palette.length; i++) l.idOfKey.set(l.src.palette[i], i);
    }
    const lut = l.lut;
    let rowMin = Infinity;
    let rowMax = -1;
    const touch = (id: number) => {
      const r = id >>> l.layout.shift;
      if (r < rowMin) rowMin = r;
      if (r > rowMax) rowMax = r;
    };
    const setBit = (key: number | null, bit: number, on: boolean) => {
      if (key === null) return;
      const id = l.idOfKey!.get(key);
      if (id === undefined) return;
      const o = id * 4 + 3;
      lut[o] = on ? lut[o] | bit : lut[o] & ~bit;
      touch(id);
    };
    if (a.highlight !== highlight) {
      setBit(a.highlight, LUT_HIGHLIGHT, false);
      setBit(highlight, LUT_HIGHLIGHT, true);
    }
    if (a.isolate !== isolate) {
      setBit(a.isolate, LUT_ISOLATE, false);
      setBit(isolate, LUT_ISOLATE, true);
    }
    if (a.hidden !== hidden) {
      const pal = l.src.palette;
      for (let id = 1; id < pal.length; id++) {
        const o = id * 4 + 3;
        const on = hidden !== null && hidden.has(pal[id]);
        const v = on ? lut[o] | LUT_HIDDEN : lut[o] & ~LUT_HIDDEN;
        if (v !== lut[o]) {
          lut[o] = v;
          touch(id);
        }
      }
    }
    if (a.water !== water) {
      const pal = l.src.palette;
      for (let id = 1; id < pal.length; id++) {
        const o = id * 4 + 3;
        const on = water !== null && water.has(pal[id]);
        const v = on ? lut[o] | LUT_WATER : lut[o] & ~LUT_WATER;
        if (v !== lut[o]) {
          lut[o] = v;
          touch(id);
        }
      }
    }
    l.applied = { highlight, isolate, hidden, water };
    if (rowMax < 0) return;
    const gl = this.gl;
    const w = l.layout.width;
    gl.bindTexture(gl.TEXTURE_2D, l.lutTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, rowMin, w, rowMax - rowMin + 1, gl.RGBA, gl.UNSIGNED_BYTE, lut, rowMin * w * 4);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private projPass(v: ProjectionView, dpr: number, yShift = 0): PassParams['proj'] {
    return {
      code: PROJ_CODE[v.kind],
      m: Float32Array.from(v.m),
      zoom: v.zoom * dpr,
      cx: v.cx * dpr,
      cy: v.cy * dpr - yShift,
      rMax: maxPlaneRadius(v.kind),
    };
  }

  /** 現在バインドされている描画先（サイズ p.w × p.h）に地図を描く */
  private drawPass(p: PassParams): void {
    const gl = this.gl;
    const { w, h } = p;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const u = this.u;
    gl.uniform2f(u.uWorldSize, p.worldWidth, p.worldHeight);
    gl.uniform2f(u.uOffset, p.ox, p.oy);
    gl.uniform1f(u.uScale, p.scale);
    gl.uniform1f(u.uCanvasH, h);
    gl.uniform3f(u.uHL, p.hl.color[0], p.hl.color[1], p.hl.color[2]);
    gl.uniform1f(u.uHLFill, Math.min(1, Math.max(0, p.hl.fill)));
    gl.uniform1f(u.uDevPx, p.devPx);
    gl.uniform3f(u.uCheckerA, p.theme.checkerA[0], p.theme.checkerA[1], p.theme.checkerA[2]);
    gl.uniform3f(u.uCheckerB, p.theme.checkerB[0], p.theme.checkerB[1], p.theme.checkerB[2]);
    gl.uniform1i(u.uTiles, 0);
    gl.uniform1i(u.uPalette, 1);
    gl.uniform1i(u.uSmooth, p.smooth ? 1 : 0);
    gl.uniform1i(u.uDim, p.dim === 'darken' ? 1 : p.dim === 'lighten' ? 2 : 0);
    gl.uniform1i(u.uChecker, p.checker ? 1 : 0);
    gl.uniform1i(u.uMar, 2);
    gl.uniform1i(u.uSel, 3);
    gl.uniform1i(u.uRgba, 4);
    gl.uniform1i(u.uBase, 5);
    const baseEntry = p.base ? this.baseImages.get(p.base) : undefined;
    const mar = p.maritime;
    const marEntry = mar ? this.layers.get(mar.layerId) : undefined;
    const sel = p.selection && p.selection.w > 0 && p.selection.h > 0 ? p.selection : null;
    const selEntry = sel && this.isComplete(sel.layerId) ? this.layers.get(sel.layerId) : undefined;
    gl.uniform1i(u.uNeedGrad, p.smooth || p.highlightKey !== null || selEntry || marEntry || baseEntry ? 1 : 0);
    gl.uniform1i(u.uProj, p.proj ? p.proj.code : 0);
    if (p.proj) {
      gl.uniformMatrix3fv(u.uRot, false, p.proj.m);
      gl.uniform2f(u.uCenter, p.proj.cx, p.proj.cy);
      gl.uniform1f(u.uZoom, p.proj.zoom);
    }

    /** デバイス px の矩形を描く（範囲外は切り詰め）。空なら false */
    const drawScreenRect = (sx0: number, sy0: number, sx1: number, sy1: number): boolean => {
      sx0 = Math.max(0, sx0);
      sy0 = Math.max(0, sy0);
      sx1 = Math.min(w, sx1);
      sy1 = Math.min(h, sy1);
      if (sx1 <= sx0 || sy1 <= sy0) return false;
      gl.uniform4f(u.uRect, (sx0 / w) * 2 - 1, 1 - (sy0 / h) * 2, (sx1 / w) * 2 - 1, 1 - (sy1 / h) * 2);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return true;
    };
    /** 世界座標の矩形を描く。境界の画素を取りこぼさないよう 1 デバイス px 広げ、正確な境界はシェーダーに任せる */
    const drawWorldRect = (wx0: number, wy0: number, wx1: number, wy1: number) =>
      drawScreenRect(p.ox + wx0 * p.scale - 1, p.oy + wy0 * p.scale - 1, p.ox + wx1 * p.scale + 1, p.oy + wy1 * p.scale + 1);
    /** 図法の定義域（円）を囲む矩形 */
    const drawDomain = () => {
      const pr = p.proj!;
      const r = pr.rMax * pr.zoom + 2;
      return drawScreenRect(pr.cx - r, pr.cy - r, pr.cx + r, pr.cy + r);
    };
    const drawWorld = () => (p.proj ? drawDomain() : drawWorldRect(0, 0, p.worldWidth, p.worldHeight));

    // 背景（市松模様）
    this.bindDummies();
    gl.uniform1i(u.uKind, 0);
    gl.uniform1i(u.uHighlightOn, 0);
    gl.uniform1i(u.uSelMode, 0);
    gl.uniform1i(u.uIsolateOn, 0);
    if (p.checker) drawWorld();

    gl.uniform1i(u.uKind, 1);
    for (const layer of p.layers) {
      const entry = this.layers.get(layer.id);
      if (!entry || layer.opacity <= 0) continue;
      if (p.isolateKey !== null && !layer.isTarget) continue; // 切り抜き表示では計測対象だけ
      const selOn = layer.isTarget && !!sel && !!selEntry;
      const hl = layer.isTarget && p.highlightKey !== null && !selOn;
      const iso = layer.isTarget && p.isolateKey !== null;
      this.applyState(entry, hl ? p.highlightKey : null, iso ? p.isolateKey : null, layer.isTarget ? p.hiddenKeys : null);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, entry.tex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, entry.lutTex);
      gl.uniform2i(u.uImgSizeI, entry.src.width, entry.src.height);
      gl.uniform2f(u.uImgSize, entry.src.width, entry.src.height);
      gl.uniform2i(u.uTileSize, entry.grid.tileW, entry.grid.tileH);
      gl.uniform1i(u.uTilesX, entry.grid.tilesX);
      gl.uniform1i(u.uLutShift, entry.layout.shift);
      gl.uniform1f(u.uOpacity, layer.opacity);
      gl.uniform1i(u.uHighlightOn, hl || selOn ? 1 : 0);
      gl.uniform1i(u.uSelMode, selOn ? 1 : 0);
      if (selOn && sel && selEntry) {
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, selEntry.tex);
        gl.activeTexture(gl.TEXTURE0);
        gl.uniform4i(u.uSelBox, sel.x0, sel.y0, sel.w, sel.h);
        gl.uniform2i(u.uSelTileSize, selEntry.grid.tileW, selEntry.grid.tileH);
        gl.uniform1i(u.uSelTilesX, selEntry.grid.tilesX);
      }
      gl.uniform1i(u.uIsolateOn, iso ? 1 : 0);
      // 計測対象は、表示用テクスチャがあればその色で描く（透過・ハイライト・領海などの判定は測定データのまま）
      const baseOn = layer.isTarget && !!baseEntry;
      gl.uniform1i(u.uBaseOn, baseOn ? 1 : 0);
      if (baseOn && baseEntry) {
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, baseEntry.tex);
        gl.activeTexture(gl.TEXTURE0);
        gl.uniform2f(u.uBaseSize, baseEntry.w, baseEntry.h);
      }
      const marOn = layer.isTarget && !!mar && !!marEntry;
      gl.uniform1i(u.uMarOn, marOn ? 1 : 0);
      if (marOn) {
        this.applyState(entry, hl ? p.highlightKey : null, iso ? p.isolateKey : null, p.hiddenKeys, mar.waterKeys);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, marEntry.tex);
        gl.activeTexture(gl.TEXTURE0);
        gl.uniform2i(u.uMarSize, marEntry.src.width, marEntry.src.height);
        gl.uniform2i(u.uMarTileSize, marEntry.grid.tileW, marEntry.grid.tileH);
        gl.uniform1i(u.uMarTilesX, marEntry.grid.tilesX);
        gl.uniform1i(u.uMarScale, Math.max(1, Math.round(mar.scale)));
        gl.uniform1i(u.uMarShow, (mar.territorial ? 1 : 0) | (mar.contiguous ? 2 : 0) | (mar.eez ? 4 : 0) | (mar.median ? 8 : 0));
        gl.uniform1f(u.uMarOpacity, mar.opacity);
        gl.uniform1i(u.uMarOwner, mar.onlyOwner ?? -1);
        gl.uniform3f(u.uMarMedian, mar.medianColor[0], mar.medianColor[1], mar.medianColor[2]);
      }
      // 参照オーバーレイは世界サイズに引き伸ばして重ねる（シェーダーで画像 px に換算）
      drawWorld();
    }
    // 地球全体の重ね描き（緯度・経度をそろえて重ねる）
    const earth = p.earth ? this.baseImages.get(p.earth.key) : undefined;
    if (p.earth && earth && p.earth.opacity > 0) {
      gl.uniform1i(u.uKind, 3);
      gl.uniform1i(u.uNeedGrad, 1);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, earth.tex);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform2i(u.uImgSizeI, earth.w, earth.h);
      gl.uniform2f(u.uImgSize, earth.w, earth.h);
      gl.uniform1f(u.uOpacity, Math.min(1, p.earth.opacity));
      gl.uniform1i(u.uEarthLand, p.earth.land ? 1 : 0);
      gl.uniform3f(u.uEarthSea, ...EARTH_SEA);
      gl.uniform3f(u.uEarthLandRgb, ...EARTH_LAND);
      gl.uniform3f(u.uEarthTint, ...EARTH_TINT);
      drawWorld();
    }
    // 逆投影の一時プレビュー（いちばん上に重ねる）
    if (p.preview && p.preview.opacity > 0 && this.previewTex) {
      gl.uniform1i(u.uKind, 2);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, this.previewTex);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform2i(u.uImgSizeI, this.previewSize.w, this.previewSize.h);
      gl.uniform2f(u.uImgSize, this.previewSize.w, this.previewSize.h);
      gl.uniform1f(u.uOpacity, Math.min(1, p.preview.opacity));
      gl.uniform1i(u.uHighlightOn, 0);
      gl.uniform1i(u.uSelMode, 0);
      gl.uniform1i(u.uIsolateOn, 0);
      gl.uniform1i(u.uMarOn, 0);
      drawWorld();
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
    }
    this.bindDummies();
    gl.bindVertexArray(null);
  }

  render(p: RenderParams): void {
    if (this.lost) return;
    const gl = this.gl;
    const w = Math.max(1, Math.round(p.cssWidth * p.dpr));
    const h = Math.max(1, Math.round(p.cssHeight * p.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    const theme = p.theme ?? MAP_THEMES.dark;
    gl.clearColor(theme.clear[0], theme.clear[1], theme.clear[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (p.worldWidth <= 0 || p.worldHeight <= 0) return;
    this.drawPass({
      w,
      h,
      scale: p.view.scale * p.dpr,
      ox: p.view.ox * p.dpr,
      oy: p.view.oy * p.dpr,
      proj: p.projection ? this.projPass(p.projection, p.dpr) : null,
      worldWidth: p.worldWidth,
      worldHeight: p.worldHeight,
      layers: p.layers,
      highlightKey: p.highlightKey,
      dim: p.dim ?? 'none',
      isolateKey: p.isolateKey ?? null,
      hiddenKeys: p.hiddenKeys ?? null,
      checker: true,
      smooth: p.smooth,
      devPx: p.dpr,
      theme,
      maritime: p.maritime ?? null,
      hl: p.highlightStyle ?? DEFAULT_HIGHLIGHT_STYLE,
      selection: p.selection ?? null,
      preview: p.preview ?? null,
      base: p.base ?? null,
      earth: p.earth ?? null,
    });
  }

  /**
   * 図法表示（または正距円筒の表示）を任意サイズでオフスクリーン描画し、上から下への非プリマルチプライ RGBA を返す。
   * 画面の render と同じ drawPass・projPass（同じシェーダー・uniform）を通る。
   * GPU メモリを抑えるため、横長の帯ごとに描いて読み戻す。
   */
  renderToPixels(p: ExportParams, worldWidth: number, worldHeight: number): Uint8Array<ArrayBuffer> {
    if (this.lost) throw new Error('WebGL コンテキストが失われています。ページを再読み込みしてください。');
    const gl = this.gl;
    const { width, height } = p;
    if (!p.projection && !p.view) throw new Error('書き出しの視点（図法または正距円筒の表示）がありません。');
    if (width < 1 || height < 1 || width > this.maxExportSize || height > this.maxExportSize) {
      throw new Error(`書き出しサイズは 1〜${this.maxExportSize}px の範囲で指定してください。`);
    }
    const bandH = Math.max(1, Math.min(height, Math.floor((16 * 1024 * 1024) / width)));
    const out = new Uint8Array(width * height * 4);
    const band = new Uint8Array(width * bandH * 4);

    const tex = gl.createTexture()!;
    const fbo = gl.createFramebuffer()!;
    try {
      this.clearErrors();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, bandH);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error('書き出し用のフレームバッファを作れませんでした。サイズを小さくしてください。');
      }
      gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
      const bg = p.background ?? [0, 0, 0, 0];
      for (let y0 = 0; y0 < height; y0 += bandH) {
        const rows = Math.min(bandH, height - y0);
        gl.viewport(0, 0, width, rows);
        gl.clearColor(bg[0], bg[1], bg[2], bg[3]);
        gl.clear(gl.COLOR_BUFFER_BIT);
        const v = p.view ?? { scale: 1, ox: 0, oy: 0 };
        this.drawPass({
          w: width,
          h: rows,
          scale: v.scale,
          ox: v.ox,
          oy: v.oy - y0,
          proj: p.projection ? this.projPass(p.projection, 1, y0) : null,
          worldWidth,
          worldHeight,
          layers: p.layers,
          highlightKey: p.highlightKey,
          dim: p.dim ?? 'none',
          isolateKey: p.isolateKey,
          hiddenKeys: p.hiddenKeys ?? null,
          checker: false,
          smooth: p.smooth,
          devPx: p.devPx ?? 1,
          theme: MAP_THEMES.dark,
          maritime: p.maritime ?? null,
          hl: p.highlightStyle ?? DEFAULT_HIGHLIGHT_STYLE,
          selection: p.selection ?? null,
          base: p.base ?? null,
          earth: p.earth ?? null,
        });
        gl.readPixels(0, 0, width, rows, gl.RGBA, gl.UNSIGNED_BYTE, band);
        // GL は下から上へ並ぶので上下を入れ替えて格納
        const rowBytes = width * 4;
        for (let r = 0; r < rows; r++) {
          const src = (rows - 1 - r) * rowBytes;
          out.set(band.subarray(src, src + rowBytes), (y0 + r) * rowBytes);
        }
      }
      const err = gl.getError();
      if (err !== gl.NO_ERROR) {
        throw new Error(
          err === gl.OUT_OF_MEMORY
            ? 'GPU メモリが足りず書き出せませんでした。サイズを小さくしてください。'
            : `書き出し中に WebGL エラー 0x${err.toString(16)} が発生しました。`,
        );
      }
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
    }

    // 透明背景に合成した結果はプリマルチプライ済みなので、PNG 用に戻す
    if (!p.background || p.background[3] < 1) {
      for (let i = 0; i < out.length; i += 4) {
        const a = out[i + 3];
        if (a === 0 || a === 255) continue;
        out[i] = Math.min(255, Math.round((out[i] * 255) / a));
        out[i + 1] = Math.min(255, Math.round((out[i + 1] * 255) / a));
        out[i + 2] = Math.min(255, Math.round((out[i + 2] * 255) / a));
      }
    }
    return out;
  }

  /**
   * 逆投影の一時プレビュー（正距円筒・プリマルチプライの ImageBitmap）を載せる。null で外す。
   * 画素は Worker で作った ImageBitmap のまま GPU に渡す（UI スレッドで RGBA 配列を持たない）。
   */
  setPreviewImage(img: ImageBitmap | null): void {
    const gl = this.gl;
    if (this.previewTex) gl.deleteTexture(this.previewTex);
    this.previewTex = null;
    if (!img || this.lost) return;
    const tex = gl.createTexture();
    if (!tex) return;
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    // ImageBitmap は作ったときの premultiplyAlpha の指定のまま載る（プリマルチプライ済み）
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    this.previewTex = tex;
    this.previewSize = { w: img.width, h: img.height };
  }

  dispose(): void {
    this.setPreviewImage(null);
    for (const key of [...this.baseImages.keys()]) this.removeBaseImage(key);
    for (const id of [...this.layers.keys()]) this.remove(id);
    if (this.readFbo) this.gl.deleteFramebuffer(this.readFbo);
    this.readFbo = null;
    this.gl.deleteTexture(this.dummyTiles);
    this.gl.deleteTexture(this.dummyLut);
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestoredEvent);
  }
}
