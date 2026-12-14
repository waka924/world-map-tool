/**
 * 逆投影：図法画像（3D地球儀 = 正射 / LAEA / AEQD）→ 正距円筒。
 *
 * 出力の正距円筒の画素 (x, y) の中心ごとに
 *   緯度経度 (φ, λ) → 単位ベクトル p → 書き出しと逆の回転 p' = Mᵀ·p → 図法の順投影で平面 (X, Y)
 *   → planeBounds から編集済み画像の連続座標 (u, v) → サンプリング
 * を行う。範囲外・正射の裏側（z' ≤ 0）・最大中心角より外は完全透過（α = 0）。
 *
 * - (u, v) は編集済み画像の大きさで正規化するので、2 倍などに拡大して描き込んだ画像でもずれない。
 * - 最近傍は元の RGBA をそのまま写す（1 bit も滲ませない）。
 * - バイリニアはプリマルチプライして補間し、透明との境界が黒ずまないようにする。
 * - 三角関数は行（緯度）と列（経度）で表にしておき、画素ごとは回転の積和と図法の式だけにする。
 */

import { maxViewAngle, planeRadiusForAngle } from '../geo/projection';
import { DEG2RAD } from '../geo/constants';
import { kindOfMeta, metaRotation, type MetaProjection, type ProjectionExportMeta } from '../geo/projectionMeta';
import { circularCover, type CropRect } from './cropGuide';

export interface RgbaImage {
  width: number;
  height: number;
  /** 行優先・上端から、1 画素 4 バイト（R, G, B, A。プリマルチプライしていない値） */
  data: Uint8Array | Uint8ClampedArray;
}

export type ReprojectInterp = 'bilinear' | 'nearest';

export interface ReprojectOptions {
  interp: ReprojectInterp;
  /** 有効範囲の縁をなじませる幅（書き出し時の画像 px。0 でしない） */
  featherPx: number;
  /** 中心からこの角度（度）より外は使わない（正射は 90° が上限） */
  maxAngleDeg: number;
}

/** 最大中心角の既定値：地球儀は縁の引き伸ばしを避けて 85°、LAEA / AEQD は制限なし */
export const DEFAULT_MAX_ANGLE_DEG: Record<MetaProjection, number> = { orthographic: 85, laea: 180, aeqd: 180 };

export interface Reprojector {
  readonly outW: number;
  readonly outH: number;
  /**
   * 行 y の列 x0 から count 画素（経度方向は巡回）を out[off..] に RGBA で書く。
   * 描いた画素（α > 0）の数を返す。
   */
  row(y: number, x0: number, count: number, out: Uint8Array | Uint8ClampedArray, off: number): number;
}

/** バイリニア（プリマルチプライ）で (u, v)（画素の中心が i + 0.5）を 1 画素ぶん取る。範囲外のタップは縁の画素を使う */
export function sampleBilinear(src: RgbaImage, u: number, v: number, out: Uint8Array | Uint8ClampedArray, o: number): void {
  const W = src.width;
  const H = src.height;
  const d = src.data;
  const fx = u - 0.5;
  const fy = v - 0.5;
  let x0 = Math.floor(fx);
  let y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  let x1 = x0 + 1;
  let y1 = y0 + 1;
  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x1 > W - 1) x1 = W - 1;
  if (y1 > H - 1) y1 = H - 1;
  if (x0 > W - 1) x0 = W - 1;
  if (y0 > H - 1) y0 = H - 1;
  const i00 = (y0 * W + x0) * 4;
  const i10 = (y0 * W + x1) * 4;
  const i01 = (y1 * W + x0) * 4;
  const i11 = (y1 * W + x1) * 4;
  const w00 = (1 - tx) * (1 - ty) * d[i00 + 3];
  const w10 = tx * (1 - ty) * d[i10 + 3];
  const w01 = (1 - tx) * ty * d[i01 + 3];
  const w11 = tx * ty * d[i11 + 3];
  const A = w00 + w10 + w01 + w11;
  const a = Math.round(A);
  if (a <= 0) {
    out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
    return;
  }
  // α で重み付けした平均（= プリマルチプライして補間し、α で割り戻す）
  out[o] = Math.round((w00 * d[i00] + w10 * d[i10] + w01 * d[i01] + w11 * d[i11]) / A);
  out[o + 1] = Math.round((w00 * d[i00 + 1] + w10 * d[i10 + 1] + w01 * d[i01 + 1] + w11 * d[i11 + 1]) / A);
  out[o + 2] = Math.round((w00 * d[i00 + 2] + w10 * d[i10 + 2] + w01 * d[i01 + 2] + w11 * d[i11 + 2]) / A);
  out[o + 3] = a > 255 ? 255 : a;
}

const PROJ_ORTHO = 0;
const PROJ_LAEA = 1;
const PROJ_AEQD = 2;

/** 逆投影の準備（回転行列・列の表・平面 → 画像の換算）。出力は outW × outH の正距円筒 */
export function createReprojector(
  meta: ProjectionExportMeta,
  src: RgbaImage,
  outW: number,
  outH: number,
  opts: ReprojectOptions,
): Reprojector {
  const kind = kindOfMeta(meta.projection);
  const code = kind === 'ortho' ? PROJ_ORTHO : kind === 'laea' ? PROJ_LAEA : PROJ_AEQD;
  const m = metaRotation(meta);
  const { minX, maxX, minY, maxY } = meta.planeBounds;
  const W = src.width;
  const H = src.height;
  const d = src.data;
  const sx = W / (maxX - minX);
  const sy = H / (maxY - minY);
  const cut = Math.min(Math.max(opts.maxAngleDeg, 0.01) * DEG2RAD, maxViewAngle(kind));
  const cosCut = Math.cos(cut);
  const rCut = planeRadiusForAngle(kind, cut);
  // なじませる幅は書き出し時の px で指定（拡大して描き込んだ画像では同じ見た目の幅になるよう換算）
  const feather = Math.max(0, opts.featherPx) * (W / meta.imageWidth);
  const nearest = opts.interp === 'nearest';

  // 列（経度）の表：Mᵀ·p の経度にかかわる部分
  const A0 = new Float64Array(outW);
  const A1 = new Float64Array(outW);
  const A2 = new Float64Array(outW);
  for (let x = 0; x < outW; x++) {
    const lon = ((x + 0.5) / outW) * 2 * Math.PI - Math.PI;
    const c = Math.cos(lon);
    const s = Math.sin(lon);
    A0[x] = m[0] * c + m[1] * s;
    A1[x] = m[3] * c + m[4] * s;
    A2[x] = m[6] * c + m[7] * s;
  }

  return {
    outW,
    outH,
    row(y, x0, count, out, off) {
      const lat = Math.PI / 2 - ((y + 0.5) / outH) * Math.PI;
      const cl = Math.cos(lat);
      const sl = Math.sin(lat);
      const B0 = m[2] * sl;
      const B1 = m[5] * sl;
      const B2 = m[8] * sl;
      let drawn = 0;
      let x = x0 % outW;
      if (x < 0) x += outW;
      for (let i = 0; i < count; i++, off += 4) {
        const vx = cl * A0[x] + B0;
        const vy = cl * A1[x] + B1;
        const vz = cl * A2[x] + B2;
        if (++x === outW) x = 0;
        // 裏側（正射）・最大中心角より外
        if (!(vz > cosCut) || (code === PROJ_ORTHO && !(vz > 0))) {
          out[off] = out[off + 1] = out[off + 2] = out[off + 3] = 0;
          continue;
        }
        let X: number;
        let Y: number;
        if (code === PROJ_ORTHO) {
          X = vx;
          Y = vy;
        } else {
          const r = Math.sqrt(vx * vx + vy * vy);
          if (r < 1e-15) {
            X = 0;
            Y = 0;
          } else {
            const c = Math.atan2(r, vz);
            const k = (code === PROJ_LAEA ? 2 * Math.sin(c / 2) : c) / r;
            X = vx * k;
            Y = vy * k;
          }
        }
        const u = (X - minX) * sx;
        const v = (maxY - Y) * sy;
        if (!(u >= 0 && u < W && v >= 0 && v < H)) {
          out[off] = out[off + 1] = out[off + 2] = out[off + 3] = 0;
          continue;
        }
        if (nearest) {
          const j = ((v | 0) * W + (u | 0)) * 4;
          out[off] = d[j];
          out[off + 1] = d[j + 1];
          out[off + 2] = d[j + 2];
          out[off + 3] = d[j + 3];
        } else {
          sampleBilinear(src, u, v, out, off);
        }
        if (feather > 0 && out[off + 3] > 0) {
          // 画像の四辺と、地平線・最大中心角の円までの距離（編集済み画像 px）
          let e = Math.min(u, W - u, v, H - v);
          const rh = (rCut - Math.sqrt(X * X + Y * Y)) * sx;
          if (rh < e) e = rh;
          if (e < feather) {
            const t = e <= 0 ? 0 : e / feather;
            const a = Math.round(out[off + 3] * t * t * (3 - 2 * t));
            out[off + 3] = a;
            if (a === 0) out[off] = out[off + 1] = out[off + 2] = 0;
          }
        }
        if (out[off + 3] > 0) drawn++;
      }
      return drawn;
    },
  };
}

/**
 * 描かれる画素（α > 0）を囲む最小の矩形（出力 px）。経度方向は日付変更線をまたいでよい（x + w > outW）。
 * 何も描かれなければ null。onRow は進捗（処理した行数）。
 */
export function reprojectedBounds(rep: Reprojector, onRow?: (y: number) => void): CropRect | null {
  const { outW, outH } = rep;
  const buf = new Uint8Array(outW * 4);
  const occ = new Uint8Array(outW);
  let yMin = -1;
  let yMax = -1;
  for (let y = 0; y < outH; y++) {
    if (rep.row(y, 0, outW, buf, 0) > 0) {
      for (let x = 0; x < outW; x++) if (buf[x * 4 + 3] > 0) occ[x] = 1;
      if (yMin < 0) yMin = y;
      yMax = y;
    }
    onRow?.(y);
  }
  if (yMin < 0) return null;
  const c = circularCover(occ);
  if (!c) return null;
  return { x: c.x, y: yMin, w: c.w, h: yMax - yMin + 1 };
}

/** ベースマップ（色 ID のインデックス＋ID → 0xRRGGBB の表、[0] = 透過）の 1 行を RGBA にする（出力サイズへ最近傍で拡大縮小） */
export function baseMapRow(
  base: { width: number; height: number; index: ArrayLike<number>; palette: ArrayLike<number> },
  outW: number,
  outH: number,
  y: number,
  out: Uint8Array,
): void {
  const by = Math.min(base.height - 1, Math.floor(((y + 0.5) * base.height) / outH));
  const row = by * base.width;
  for (let x = 0, o = 0; x < outW; x++, o += 4) {
    const bx = Math.min(base.width - 1, Math.floor(((x + 0.5) * base.width) / outW));
    const key = base.palette[base.index[row + bx]];
    if (key === undefined || key < 0) {
      out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
    } else {
      out[o] = (key >> 16) & 255;
      out[o + 1] = (key >> 8) & 255;
      out[o + 2] = key & 255;
      out[o + 3] = 255;
    }
  }
}

/** top（プリマルチプライしていない RGBA）を base の上に重ねる（base を書き換える） */
export function compositeOver(base: Uint8Array, top: Uint8Array, n: number): void {
  for (let i = 0; i < n * 4; i += 4) {
    const a = top[i + 3];
    if (a === 0) continue;
    if (a === 255) {
      base[i] = top[i];
      base[i + 1] = top[i + 1];
      base[i + 2] = top[i + 2];
      base[i + 3] = 255;
      continue;
    }
    const sa = a / 255;
    const ba = (base[i + 3] / 255) * (1 - sa);
    const A = sa + ba;
    base[i] = Math.round((top[i] * sa + base[i] * ba) / A);
    base[i + 1] = Math.round((top[i + 1] * sa + base[i + 1] * ba) / A);
    base[i + 2] = Math.round((top[i + 2] * sa + base[i + 2] * ba) / A);
    base[i + 3] = Math.round(A * 255);
  }
}
