/**
 * GPU の最大テクスチャサイズを超える画像を、複数テクスチャ（タイル）に分割するための計画。
 *
 * - 各タイルは「担当領域（core）」と、その周囲に GUTTER px ずつ広げた「テクスチャ領域」を持つ。
 *   担当領域どうしは重ならず、画像全体を隙間なく覆う（各画素はちょうど 1 枚のタイルが描く）。
 * - のりしろ部分は「なめらか表示」（LINEAR / ミップマップ）で継ぎ目が出ないようにするためと、
 *   縮小時のハイライト判定が隣のタイルの画素も拾えるようにするためのもの。
 * - 画像が 1 枚に収まるときは分割しない（のりしろも不要）。
 */

/**
 * のりしろ幅（px）。ミップマップ 4 段目まで継ぎ目の補間に足り、
 * 縮小時のハイライト判定（1 画面ピクセルが最大 32 テクセルを覆う場合まで）も隣のタイルの画素を正しく拾える
 */
export const TILE_GUTTER = 16;

/** 1 枚のテクスチャの既定上限。MAX_TEXTURE_SIZE がもっと大きくても、巨大な単一確保は失敗しやすいため抑える */
export const DEFAULT_MAX_TILE = 8192;

export interface TilePlan {
  /** 担当領域 [x0, x1) × [y0, y1)（画像 px） */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** テクスチャに載せる領域（のりしろ込み、画像 px） */
  tx: number;
  ty: number;
  tw: number;
  th: number;
}

function splitEven(total: number, n: number): number[] {
  const edges: number[] = [];
  for (let i = 0; i <= n; i++) edges.push(Math.round((i * total) / n));
  return edges;
}

/**
 * @param limit 1 枚のテクスチャの最大辺（px）
 */
export function planTiles(width: number, height: number, limit: number): TilePlan[] {
  if (!(width > 0 && height > 0)) return [];
  if (width <= limit && height <= limit) {
    return [{ x0: 0, y0: 0, x1: width, y1: height, tx: 0, ty: 0, tw: width, th: height }];
  }
  const core = limit - 2 * TILE_GUTTER;
  if (core < 1) throw new Error(`タイル上限 ${limit}px が小さすぎます`);
  const xs = splitEven(width, Math.ceil(width / core));
  const ys = splitEven(height, Math.ceil(height / core));
  const tiles: TilePlan[] = [];
  for (let j = 0; j + 1 < ys.length; j++) {
    for (let i = 0; i + 1 < xs.length; i++) {
      const x0 = xs[i],
        x1 = xs[i + 1],
        y0 = ys[j],
        y1 = ys[j + 1];
      const tx = Math.max(0, x0 - TILE_GUTTER);
      const ty = Math.max(0, y0 - TILE_GUTTER);
      const tw = Math.min(width, x1 + TILE_GUTTER) - tx;
      const th = Math.min(height, y1 + TILE_GUTTER) - ty;
      tiles.push({ x0, y0, x1, y1, tx, ty, tw, th });
    }
  }
  return tiles;
}
