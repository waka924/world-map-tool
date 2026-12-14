/**
 * 境界チェーンの球面化・平滑化・長さ計算（SPEC 4.6 手順 2〜4）。
 *
 * - 頂点 (i, j) を単位球上の 3D ベクトルにする（λ = -π + i/W·2π, φ = π/2 - j/H·π）。
 * - 球面上の Douglas-Peucker 法で、許容誤差 ε（中心角）以内の階段状のずれを取り除く。
 *   点と弧の距離は「大円への垂線の足が弧の上にあればクロストラック距離、なければ端点までの距離」。
 * - 長さは各線分の大円距離（中心角）の和。単位球の値なので、表示時に惑星半径を掛ける。
 */

import type { BoundaryChains } from './contour';

const RAD2DEG = 180 / Math.PI;

/** チェーン k の頂点を単位ベクトル列（x, y, z の連続）にする */
export function chainVectors(chains: BoundaryChains, k: number, width: number, height: number): Float64Array {
  const from = chains.offsets[k];
  const to = chains.offsets[k + 1];
  const out = new Float64Array((to - from) * 3);
  const dl = (2 * Math.PI) / width;
  const dp = Math.PI / height;
  for (let p = from, o = 0; p < to; p++, o += 3) {
    const lon = -Math.PI + chains.coords[p * 2] * dl;
    const lat = Math.PI / 2 - chains.coords[p * 2 + 1] * dp;
    const c = Math.cos(lat);
    out[o] = c * Math.cos(lon);
    out[o + 1] = c * Math.sin(lon);
    out[o + 2] = Math.sin(lat);
  }
  return out;
}

function angle(v: Float64Array, a: number, b: number): number {
  const ax = v[a],
    ay = v[a + 1],
    az = v[a + 2];
  const bx = v[b],
    by = v[b + 1],
    bz = v[b + 2];
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  return Math.atan2(Math.hypot(cx, cy, cz), ax * bx + ay * by + az * bz);
}

/** 単位ベクトル列の折れ線の長さ（中心角の和、rad） */
export function pathAngle(v: Float64Array, indices?: ArrayLike<number>): number {
  let s = 0;
  if (indices) {
    for (let k = 1; k < indices.length; k++) s += angle(v, indices[k - 1] * 3, indices[k] * 3);
  } else {
    for (let o = 3; o < v.length; o += 3) s += angle(v, o - 3, o);
  }
  return s;
}

/**
 * 球面 Douglas-Peucker。残す頂点のインデックスを昇順で返す（先頭と末尾は必ず残す）。
 * 閉じたチェーン（先頭 = 末尾）もそのまま渡せる（弦が退化するので最遠点で 2 分割される）。
 * 再帰は使わず、区間 [a, b] を Int32Array の明示スタック（伸長式）に積んで処理する。
 * 数百万頂点のチェーンや、分割が片側に偏り続けるジグザグでもスタックオーバーフローしない。
 */
export function sphericalDouglasPeucker(v: Float64Array, epsRad: number): Uint32Array {
  const n = v.length / 3;
  if (n <= 2) return Uint32Array.from({ length: n }, (_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  let stack = new Int32Array(256);
  let sp = 0;
  stack[sp++] = 0;
  stack[sp++] = n - 1;
  while (sp > 0) {
    const b = stack[--sp];
    const a = stack[--sp];
    if (b - a < 2) continue;
    const ao = a * 3,
      bo = b * 3;
    const ax = v[ao],
      ay = v[ao + 1],
      az = v[ao + 2];
    const bx = v[bo],
      by = v[bo + 1],
      bz = v[bo + 2];
    // 弧 AB を含む大円の法線
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const nl = Math.hypot(nx, ny, nz);
    const degenerate = nl < 1e-15;
    if (!degenerate) {
      nx /= nl;
      ny /= nl;
      nz /= nl;
    }
    let maxD = -1;
    let maxI = -1;
    for (let i = a + 1; i < b; i++) {
      const o = i * 3;
      const px = v[o],
        py = v[o + 1],
        pz = v[o + 2];
      let d: number;
      if (degenerate) {
        d = angle(v, o, ao);
      } else {
        // 垂線の足が弧 AB 上にあるか：(A×P)·n ≥ 0 かつ (P×B)·n ≥ 0
        const apn = (ay * pz - az * py) * nx + (az * px - ax * pz) * ny + (ax * py - ay * px) * nz;
        const pbn = (py * bz - pz * by) * nx + (pz * bx - px * bz) * ny + (px * by - py * bx) * nz;
        if (apn >= 0 && pbn >= 0) {
          d = Math.asin(Math.min(1, Math.abs(px * nx + py * ny + pz * nz)));
        } else {
          d = Math.min(angle(v, o, ao), angle(v, o, bo));
        }
      }
      if (d > maxD) {
        maxD = d;
        maxI = i;
      }
    }
    if (maxD > epsRad) {
      keep[maxI] = 1;
      if (sp + 4 > stack.length) {
        const grown = new Int32Array(stack.length * 2);
        grown.set(stack);
        stack = grown;
      }
      stack[sp++] = a;
      stack[sp++] = maxI;
      stack[sp++] = maxI;
      stack[sp++] = b;
    }
  }
  let count = 0;
  for (let i = 0; i < n; i++) count += keep[i];
  const out = new Uint32Array(count);
  for (let i = 0, k = 0; i < n; i++) if (keep[i]) out[k++] = i;
  return out;
}

/** 境界チェーンの「ピクセル辺そのまま」の長さ（rad、階段効果を含む） */
export function rawBoundaryAngle(chains: BoundaryChains, width: number, height: number): number {
  let s = 0;
  for (let k = 0; k + 1 < chains.offsets.length; k++) s += pathAngle(chainVectors(chains, k, width, height));
  return s;
}

export interface SimplifiedBoundary {
  /** 平滑化後の総延長（rad） */
  lengthRad: number;
  /** 平滑化後の頂点の緯度経度（度）を [lat, lon, lat, lon, …] でつなげたもの */
  latlon: Float64Array;
  /** チェーン k の頂点は offsets[k] 〜 offsets[k+1]-1 */
  offsets: Uint32Array;
  closed: Uint8Array;
  pointCount: number;
}

export function simplifyBoundary(chains: BoundaryChains, width: number, height: number, epsRad: number): SimplifiedBoundary {
  const parts: Float64Array[] = [];
  const offsets = [0];
  let lengthRad = 0;
  let total = 0;
  const nChains = chains.offsets.length - 1;
  for (let k = 0; k < nChains; k++) {
    const v = chainVectors(chains, k, width, height);
    const idx = sphericalDouglasPeucker(v, epsRad);
    lengthRad += pathAngle(v, idx);
    // 緯度経度は元の格子座標から直接求める（ベクトル経由の丸め誤差を避ける）
    const ll = new Float64Array(idx.length * 2);
    const base = chains.offsets[k];
    for (let t = 0; t < idx.length; t++) {
      const p = base + idx[t];
      ll[t * 2] = 90 - (chains.coords[p * 2 + 1] / height) * 180;
      ll[t * 2 + 1] = -180 + (chains.coords[p * 2] / width) * 360;
    }
    parts.push(ll);
    total += idx.length;
    offsets.push(total);
  }
  const latlon = new Float64Array(total * 2);
  let o = 0;
  for (const p of parts) {
    latlon.set(p, o);
    o += p.length;
  }
  return { lengthRad, latlon, offsets: Uint32Array.from(offsets), closed: chains.closed.slice(), pointCount: total };
}

export { RAD2DEG };
