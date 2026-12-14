/**
 * GPU の TEXTURE_2D_ARRAY に画像を載せるためのタイル分割と、画素 ⇔（レイヤー, タイル内座標）の対応。
 *
 * - タイルの大きさは min(4096, MAX_TEXTURE_SIZE)（画像のほうが小さければ画像の大きさ）。
 * - タイル (tx, ty) はレイヤー ty·tilesX + tx。右端・下端のタイルは画像の残りだけを使う（部分タイル）。
 * - 各画素はちょうど 1 枚のタイルに入るので、のりしろは要らず継ぎ目も出ない。
 * - 経度方向（px）は画像幅で巡回（px = -1 → W-1、px = W → 0）、緯度方向（py）は [0, H-1] にクランプする。
 *   シェーダー（glRenderer.ts）の tileFetch と同じ式。
 */

export const PREFERRED_TILE = 4096;

export interface TileGrid {
  width: number;
  height: number;
  tileW: number;
  tileH: number;
  tilesX: number;
  tilesY: number;
  layers: number;
}

export interface TileAddress {
  layer: number;
  lx: number;
  ly: number;
  /** 巡回・クランプ後の画素座標 */
  px: number;
  py: number;
}

/**
 * @param maxTexSize gl.MAX_TEXTURE_SIZE
 * @param maxLayers gl.MAX_ARRAY_TEXTURE_LAYERS
 */
export function planTileGrid(width: number, height: number, maxTexSize: number, maxLayers: number, preferred = PREFERRED_TILE): TileGrid {
  if (!(width > 0 && height > 0)) throw new Error('画像サイズが不正です');
  const make = (t: number): TileGrid => {
    const tileW = Math.min(t, width);
    const tileH = Math.min(t, height);
    const tilesX = Math.ceil(width / tileW);
    const tilesY = Math.ceil(height / tileH);
    return { width, height, tileW, tileH, tilesX, tilesY, layers: tilesX * tilesY };
  };
  let g = make(Math.min(preferred, maxTexSize));
  if (g.layers > maxLayers) g = make(maxTexSize); // 層数が足りなければタイルを最大まで大きくする
  if (g.layers > maxLayers) {
    throw new Error(`画像 ${width}×${height}px は GPU のテクスチャ配列（最大 ${maxLayers} 層 × ${maxTexSize}px）に収まりません。`);
  }
  return g;
}

/** 画素 (px, py) → タイルのレイヤーとタイル内座標 */
export function tileOfPixel(g: TileGrid, px: number, py: number): TileAddress {
  const W = g.width;
  const x = ((px % W) + W) % W;
  const y = py < 0 ? 0 : py > g.height - 1 ? g.height - 1 : py;
  const tx = Math.floor(x / g.tileW);
  const ty = Math.floor(y / g.tileH);
  return { layer: ty * g.tilesX + tx, lx: x - tx * g.tileW, ly: y - ty * g.tileH, px: x, py: y };
}

/** レイヤーが受け持つ画像の矩形（部分タイルは小さくなる） */
export function tileRect(g: TileGrid, layer: number): { x0: number; y0: number; w: number; h: number } {
  const tx = layer % g.tilesX;
  const ty = Math.floor(layer / g.tilesX);
  const x0 = tx * g.tileW;
  const y0 = ty * g.tileH;
  return { x0, y0, w: Math.min(g.tileW, g.width - x0), h: Math.min(g.tileH, g.height - y0) };
}

/** タイル内座標 → 画素座標（tileOfPixel の逆） */
export function pixelOfTile(g: TileGrid, layer: number, lx: number, ly: number): { px: number; py: number } {
  const r = tileRect(g, layer);
  return { px: r.x0 + lx, py: r.y0 + ly };
}

/** インデックス配列（行優先、幅 width）から 1 タイルぶんを切り出す（転送用の新しい配列） */
export function sliceTile<T extends Uint8Array | Uint16Array | Uint32Array>(index: T, g: TileGrid, layer: number): T {
  const r = tileRect(g, layer);
  const Ctor = index.constructor as { new (n: number): T };
  const out = new Ctor(r.w * r.h);
  for (let row = 0; row < r.h; row++) {
    const s = (r.y0 + row) * g.width + r.x0;
    out.set(index.subarray(s, s + r.w) as unknown as ArrayLike<number>, row * r.w);
  }
  return out;
}
