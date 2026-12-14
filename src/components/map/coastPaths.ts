/**
 * 海岸線（境界）チェーンの描画用データ。
 * 平滑化後の頂点は大円（測地線）で結ばれているものとして描く。
 */

import { DEG2RAD } from '../../lib/geo/constants';

export interface CoastLines {
  /** [lat, lon, lat, lon, …]（度） */
  latlon: Float64Array;
  offsets: Uint32Array;
  closed: Uint8Array;
}

/** この角度（rad）より長い区間は、正距円筒上で大円に沿うよう補間点を入れる */
const MAX_STRAIGHT = 0.5 * DEG2RAD;
const STEP = 0.25 * DEG2RAD;

const vecCache = new WeakMap<Float64Array, Float64Array>();

/** 頂点の単位ベクトル（x, y, z の連続）。結果はキャッシュする */
export function coastVectors(c: CoastLines): Float64Array {
  let v = vecCache.get(c.latlon);
  if (!v) {
    const n = c.latlon.length / 2;
    v = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const lat = c.latlon[i * 2] * DEG2RAD;
      const lon = c.latlon[i * 2 + 1] * DEG2RAD;
      const cl = Math.cos(lat);
      v[i * 3] = cl * Math.cos(lon);
      v[i * 3 + 1] = cl * Math.sin(lon);
      v[i * 3 + 2] = Math.sin(lat);
    }
    vecCache.set(c.latlon, v);
  }
  return v;
}

const equirectCache = new WeakMap<Float64Array, { w: number; h: number; path: Path2D }>();

/** 正距円筒の世界座標（0〜w, 0〜h）での Path2D。日付変更線で分割する */
export function coastToEquirectPath(c: CoastLines, w: number, h: number): Path2D {
  const hit = equirectCache.get(c.latlon);
  if (hit && hit.w === w && hit.h === h) return hit.path;
  const path = new Path2D();
  const kx = w / 360;
  const ky = h / 180;
  const v = coastVectors(c);
  let prevLon = 0;
  let lastLat = 0;
  let pen = false;
  const put = (lat: number, lon: number) => {
    const x = (lon + 180) * kx;
    const y = (90 - lat) * ky;
    if (pen && Math.abs(lon - prevLon) > 180) {
      // 日付変更線またぎ：地図の端まで引いて反対側から続ける
      const edge = prevLon >= 0 ? 180 : -180;
      const lonU = lon + (lon < prevLon ? 360 : -360);
      const t = lonU === prevLon ? 0 : (edge - prevLon) / (lonU - prevLon);
      const latE = lastLat + (lat - lastLat) * t;
      path.lineTo((edge + 180) * kx, (90 - latE) * ky);
      path.moveTo((-edge + 180) * kx, (90 - latE) * ky);
    }
    if (pen) path.lineTo(x, y);
    else path.moveTo(x, y);
    pen = true;
    prevLon = lon;
    lastLat = lat;
  };
  const nChains = c.offsets.length - 1;
  for (let k = 0; k < nChains; k++) {
    pen = false;
    const from = c.offsets[k];
    const to = c.offsets[k + 1];
    for (let i = from; i < to; i++) {
      if (i > from) {
        // 長い区間は大円に沿って補間
        const a = (i - 1) * 3;
        const b = i * 3;
        const d = v[a] * v[b] + v[a + 1] * v[b + 1] + v[a + 2] * v[b + 2];
        const omega = Math.acos(Math.max(-1, Math.min(1, d)));
        if (omega > MAX_STRAIGHT) {
          const n = Math.ceil(omega / STEP);
          const s = Math.sin(omega);
          for (let j = 1; j < n; j++) {
            const t = j / n;
            const wa = Math.sin((1 - t) * omega) / s;
            const wb = Math.sin(t * omega) / s;
            const x = wa * v[a] + wb * v[b];
            const y = wa * v[a + 1] + wb * v[b + 1];
            const z = wa * v[a + 2] + wb * v[b + 2];
            put(Math.atan2(z, Math.hypot(x, y)) / DEG2RAD, Math.atan2(y, x) / DEG2RAD);
          }
        }
      }
      put(c.latlon[i * 2], c.latlon[i * 2 + 1]);
    }
  }
  equirectCache.set(c.latlon, { w, h, path });
  return path;
}
