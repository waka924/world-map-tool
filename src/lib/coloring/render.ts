/** 塗り分けの書き出し（行のまとまりごとに RGBA を作る純関数） */

import type { LineKind, Rgba } from './lineMask';
import type { Segmentation } from './segment';

export interface FillSpec {
  /** 区画ごとの色 0xRRGGBB（−1 = 塗らない）。0 番は未使用 */
  colors: ArrayLike<number>;
  /** 線の下へ塗り太らせる px。線の中心で必ず止まる */
  spread: number;
}

type Seg = Pick<Segmentation, 'width' | 'owner' | 'dist'>;

/** 塗りだけ（線なし・透過）。塗った所は α = 255、ほかは完全な透明 */
export function renderFillRows(seg: Seg, spec: FillSpec, y0: number, rows: number, out: Uint8Array): void {
  const W = seg.width;
  for (let i = y0 * W, o = 0; i < (y0 + rows) * W; i++, o += 4) {
    const c = seg.owner[i] && seg.dist[i] <= spec.spread ? spec.colors[seg.owner[i]] : -1;
    if (c < 0) {
      out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
      continue;
    }
    out[o] = (c >> 16) & 255;
    out[o + 1] = (c >> 8) & 255;
    out[o + 2] = c & 255;
    out[o + 3] = 255;
  }
}

/**
 * 線画＋塗り。透過の線画は塗りの上に重ね、白背景の線画は乗算で重ねる（白い地が塗りを隠さない）。
 * white = true なら、何も描かれていない所を白で埋める。
 */
export function renderCompositeRows(
  seg: Seg,
  img: Rgba,
  kind: LineKind,
  spec: FillSpec,
  white: boolean,
  y0: number,
  rows: number,
  out: Uint8Array,
): void {
  renderFillRows(seg, spec, y0, rows, out);
  const d = img.data;
  const n = rows * seg.width * 4;
  for (let o = 0, s = y0 * seg.width * 4; o < n; o += 4, s += 4) {
    const a = d[s + 3];
    const filled = out[o + 3] === 255;
    if (kind === 'luma' && filled) {
      for (let j = 0; j < 3; j++) out[o + j] = Math.round((out[o + j] * ((d[s + j] * a) / 255 + 255 - a)) / 255);
    } else if (filled || white) {
      for (let j = 0; j < 3; j++) out[o + j] = Math.round((d[s + j] * a + (filled ? out[o + j] : 255) * (255 - a)) / 255);
      out[o + 3] = 255;
    } else {
      out[o] = d[s];
      out[o + 1] = d[s + 1];
      out[o + 2] = d[s + 2];
      out[o + 3] = a;
    }
  }
}
