import { describe, expect, it } from 'vitest';
import { regionMaxAngle } from '../analysis/extent';
import { rgbToKey } from '../color';
import { centralAngleRad } from '../geo/distance';
import { LABEL_OTHER, LABEL_SEA, LABEL_TARGET, labelBand, traceBoundary, type BoundaryMode } from './contour';
import { chainVectors, pathAngle, rawBoundaryAngle, simplifyBoundary, sphericalDouglasPeucker } from './simplify';

const D = Math.PI / 180;

/** ラベル格子を述語から作る */
function grid(W: number, H: number, f: (x: number, y: number) => number): Uint8Array {
  const g = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) g[y * W + x] = f(x, y);
  return g;
}

function trace(labels: Uint8Array, W: number, H: number, mode: BoundaryMode = 'perimeter') {
  return traceBoundary(labels, W, H, 0, H, mode);
}

/** 緯度 φ（度）の緯線上で、経度差 dλ（度）の 2 頂点を結ぶ大円の中心角 */
function chord(latDeg: number, dLonDeg: number): number {
  return 2 * Math.asin(Math.cos(latDeg * D) * Math.sin((dLonDeg * D) / 2));
}

describe('SPEC 7-6 海岸線抽出：単純図形', () => {
  it('1 ピクセルは 4 辺の閉じた輪郭になる', () => {
    const W = 360,
      H = 180;
    const ch = trace(
      grid(W, H, (x, y) => (x === 100 && y === 90 ? LABEL_TARGET : LABEL_OTHER)),
      W,
      H,
    );
    expect(ch.edgeCount).toBe(4);
    expect(ch.offsets.length - 1).toBe(1);
    expect(ch.closed[0]).toBe(1);
    expect(ch.offsets[1]).toBe(5); // 先頭 = 末尾
    // 上辺は緯度 0°、下辺は緯度 −1°、左右は 1° の経線
    const expected = 2 * D + chord(0, 1) + chord(-1, 1);
    expect(rawBoundaryAngle(ch, W, H)).toBeCloseTo(expected, 14);
  });

  it('長方形：辺の数・ピクセル辺の長さが理論値と一致し、ε が極小なら平滑化しても変わらない', () => {
    const W = 360,
      H = 180;
    // x: 50〜79（経度 −130°〜−100°）, y: 40〜59（緯度 50°〜30°）
    const ch = trace(
      grid(W, H, (x, y) => (x >= 50 && x < 80 && y >= 40 && y < 60 ? LABEL_TARGET : LABEL_OTHER)),
      W,
      H,
    );
    expect(ch.edgeCount).toBe(2 * (30 + 20));
    expect(ch.offsets.length - 1).toBe(1);
    expect(ch.closed[0]).toBe(1);
    const expected = 2 * 20 * D + 30 * chord(50, 1) + 30 * chord(30, 1);
    const raw = rawBoundaryAngle(ch, W, H);
    expect(raw).toBeCloseTo(expected, 12);
    expect(simplifyBoundary(ch, W, H, 1e-12).lengthRad).toBeCloseTo(raw, 12);
    // ε を大きくすると角の 4 点（＋閉じる点）だけが残る
    const coarse = simplifyBoundary(ch, W, H, 2 * D);
    expect(coarse.pointCount).toBeLessThanOrEqual(6);
    expect(coarse.lengthRad).toBeLessThan(raw);
  });

  it('階段状の斜辺は平滑化で過大評価が取れる（マンハッタン距離 → 直線）', () => {
    const W = 3600,
      H = 1800; // 1 px = 0.1°
    const x0 = 1800,
      y0 = 850,
      n = 100;
    // 直角三角形：左辺と下辺は格子に沿い、斜辺は階段
    const ch = trace(
      grid(W, H, (x, y) => (x >= x0 && y < y0 + n && x - x0 <= y - y0 ? LABEL_TARGET : LABEL_OTHER)),
      W,
      H,
    );
    expect(ch.offsets.length - 1).toBe(1);
    const corner = (i: number, j: number) => ({ lat: 90 - j * 0.1, lon: -180 + i * 0.1 });
    const a = corner(x0, y0),
      b = corner(x0, y0 + n),
      c = corner(x0 + n + 1, y0 + n);
    const dist = (p: typeof a, q: typeof a) => centralAngleRad(p.lat * D, p.lon * D, q.lat * D, q.lon * D);
    const triangle = dist(a, b) + dist(b, c) + dist(c, a);
    const raw = rawBoundaryAngle(ch, W, H);
    const smooth = simplifyBoundary(ch, W, H, 0.15 * D).lengthRad; // ε = 1.5 px
    // 生のピクセル辺は斜辺を √2 倍に数える（三角形全体で約 1.17 倍）
    expect(raw / triangle).toBeGreaterThan(1.15);
    expect(Math.abs(smooth / triangle - 1)).toBeLessThan(0.01);
  });

  it('円（半径 5°）：ピクセル辺は約 4/π 倍に過大評価され、平滑化すると円周 2π sin r に近づく', () => {
    const W = 3600,
      H = 1800;
    const r = 5 * D;
    const ch = trace(
      grid(W, H, (x, y) => {
        const lat = 90 - (y + 0.5) * 0.1;
        const lon = -180 + (x + 0.5) * 0.1;
        return centralAngleRad(0, 0, lat * D, lon * D) <= r ? LABEL_TARGET : LABEL_OTHER;
      }),
      W,
      H,
    );
    expect(ch.offsets.length - 1).toBe(1);
    const circle = 2 * Math.PI * Math.sin(r);
    const raw = rawBoundaryAngle(ch, W, H);
    expect(raw / circle).toBeGreaterThan(1.2);
    expect(raw / circle).toBeLessThan(1.4);
    const smooth = simplifyBoundary(ch, W, H, 0.1 * D).lengthRad;
    expect(Math.abs(smooth / circle - 1)).toBeLessThan(0.02);
  });

  it('海岸線モード：海（除外色）に接する辺だけを開いたチェーンとして数える', () => {
    const W = 360,
      H = 180;
    // 島 x: 100〜109, y: 80〜89。左隣の列と上の行が海、右隣と下は他国
    const labels = grid(W, H, (x, y) => {
      if (x >= 100 && x < 110 && y >= 80 && y < 90) return LABEL_TARGET;
      if (x === 99 && y >= 80 && y < 90) return LABEL_SEA;
      if (y === 79 && x >= 100 && x < 110) return LABEL_SEA;
      return LABEL_OTHER;
    });
    const coast = trace(labels, W, H, 'coast');
    expect(coast.edgeCount).toBe(20);
    expect(coast.offsets.length - 1).toBe(1);
    expect(coast.closed[0]).toBe(0);
    // 左辺（経度 −80°、緯度 10°〜0°）を北上し、上辺（緯度 10°）を東へ
    const expected = 10 * D + 10 * chord(10, 1);
    expect(rawBoundaryAngle(coast, W, H)).toBeCloseTo(expected, 12);
    // 外周全体なら 40 辺の閉じた輪郭
    const all = trace(labels, W, H, 'perimeter');
    expect(all.edgeCount).toBe(40);
    expect(all.closed[0]).toBe(1);
  });

  it('日付変更線をまたぐ領域も 1 本の閉じた輪郭になり、同じ形を中央に置いたときと長さが一致する', () => {
    const W = 360,
      H = 180;
    const wrap = trace(
      grid(W, H, (x, y) => ((x >= 358 || x <= 1) && y >= 85 && y < 95 ? LABEL_TARGET : LABEL_OTHER)),
      W,
      H,
    );
    const mid = trace(
      grid(W, H, (x, y) => (x >= 178 && x < 182 && y >= 85 && y < 95 ? LABEL_TARGET : LABEL_OTHER)),
      W,
      H,
    );
    expect(wrap.offsets.length - 1).toBe(1);
    expect(wrap.closed[0]).toBe(1);
    expect(wrap.edgeCount).toBe(28);
    expect(rawBoundaryAngle(wrap, W, H)).toBeCloseTo(rawBoundaryAngle(mid, W, H), 13);
    // 平滑化後は、閉じた輪郭の開始頂点の違いで Douglas-Peucker の分割点がわずかに変わりうる（手法の性質）
    const a = simplifyBoundary(wrap, W, H, 0.3 * D).lengthRad;
    const b = simplifyBoundary(mid, W, H, 0.3 * D).lengthRad;
    expect(Math.abs(a / b - 1)).toBeLessThan(1e-5);
  });

  it('極冠：極には辺を作らず、緯線 1 周の輪郭になる', () => {
    const W = 360,
      H = 180;
    const cap = trace(
      grid(W, H, (_x, y) => (y < 10 ? LABEL_TARGET : LABEL_OTHER)),
      W,
      H,
    );
    expect(cap.edgeCount).toBe(360);
    expect(cap.offsets.length - 1).toBe(1);
    expect(cap.closed[0]).toBe(1);
    expect(rawBoundaryAngle(cap, W, H)).toBeCloseTo(360 * chord(80, 1), 12);
  });

  it('極に接する扇形は極を通って 1 本につながる', () => {
    const W = 360,
      H = 180;
    const fan = trace(
      grid(W, H, (x, y) => (x < 30 && y < 5 ? LABEL_TARGET : LABEL_OTHER)),
      W,
      H,
    );
    expect(fan.edgeCount).toBe(30 + 5 + 5);
    expect(fan.offsets.length - 1).toBe(1);
    expect(fan.closed[0]).toBe(1);
    expect(rawBoundaryAngle(fan, W, H)).toBeCloseTo(2 * 5 * D + 30 * chord(85, 1), 12);
  });

  it('湖（穴）は別の閉じた輪郭として数える', () => {
    const W = 360,
      H = 180;
    const labels = grid(W, H, (x, y) => {
      const inBlock = x >= 100 && x < 120 && y >= 60 && y < 80;
      const inHole = x >= 108 && x < 112 && y >= 68 && y < 72;
      if (inBlock && !inHole) return LABEL_TARGET;
      return LABEL_SEA;
    });
    const ch = trace(labels, W, H, 'coast');
    expect(ch.offsets.length - 1).toBe(2);
    expect([...ch.closed]).toEqual([1, 1]);
    expect(ch.edgeCount).toBe(80 + 16);
  });

  it('labelBand：透過は「その他」、除外色は「海」、対象色は「対象」', () => {
    const target = rgbToKey(200, 10, 10);
    const sea = rgbToKey(0, 0, 200);
    const px = [
      [200, 10, 10, 255],
      [0, 0, 200, 255],
      [5, 5, 5, 255],
      [200, 10, 10, 0], // 透過（RGB は対象色と同じでも対象にしない）
    ];
    const rgba = Uint8Array.from(px.flat());
    expect([...labelBand(rgba, 4, 1, target, new Set([sea]))]).toEqual([LABEL_TARGET, LABEL_SEA, LABEL_OTHER, LABEL_OTHER]);
  });
});

describe('球面 Douglas-Peucker', () => {
  it('大円（経線）上の中間点は ε > 0 で取り除かれ、端点は必ず残る', () => {
    const v = new Float64Array(11 * 3);
    for (let k = 0; k <= 10; k++) {
      const lat = (k * 5 - 25) * D;
      v.set([Math.cos(lat), 0, Math.sin(lat)], k * 3);
    }
    expect([...sphericalDouglasPeucker(v, 1e-9)]).toEqual([0, 10]);
    expect(pathAngle(v)).toBeCloseTo(50 * D, 13);
  });

  it('ε より大きく外れた点は残る', () => {
    const v = new Float64Array([
      1,
      0,
      0,
      Math.cos(0.01),
      Math.sin(0.01) * Math.cos(0.3),
      Math.sin(0.01) * Math.sin(0.3),
      Math.cos(0.02),
      Math.sin(0.02),
      0,
    ]);
    // 中間点は弧から約 0.003 rad 外れている
    expect([...sphericalDouglasPeucker(v, 0.001)]).toEqual([0, 1, 2]);
    expect([...sphericalDouglasPeucker(v, 0.01)]).toEqual([0, 2]);
  });

  it('chainVectors は単位ベクトルを返す', () => {
    const W = 360,
      H = 180;
    const ch = trace(
      grid(W, H, (x, y) => (x === 0 && y === 0 ? LABEL_TARGET : LABEL_OTHER)),
      W,
      H,
    );
    const v = chainVectors(ch, 0, W, H);
    for (let o = 0; o < v.length; o += 3) expect(Math.hypot(v[o], v[o + 1], v[o + 2])).toBeCloseTo(1, 14);
  });
});

describe('領域の最大中心角（図法ビューの自動フィット）', () => {
  const W = 72,
    H = 36; // 1 px = 5°
  const key = rgbToKey(10, 200, 30);
  function image(f: (x: number, y: number) => boolean): Uint8Array {
    const rgba = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!f(x, y)) continue;
        rgba.set([10, 200, 30, 255], (y * W + x) * 4);
      }
    }
    return rgba;
  }
  const vec = (latDeg: number, lonDeg: number): [number, number, number] => [
    Math.cos(latDeg * D) * Math.cos(lonDeg * D),
    Math.cos(latDeg * D) * Math.sin(lonDeg * D),
    Math.sin(latDeg * D),
  ];

  it('総当たり（ピクセル内を細かく標本化）の最大値と一致する', () => {
    let seed = 7;
    const rand = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296;
    for (let t = 0; t < 30; t++) {
      const cells = new Set<number>();
      const cx = Math.floor(rand() * W),
        cy = 4 + Math.floor(rand() * (H - 8));
      for (let k = 0; k < 12; k++) cells.add((cy + Math.floor(rand() * 7) - 3) * W + ((cx + Math.floor(rand() * 9) - 4 + W) % W));
      const rgba = image((x, y) => cells.has(y * W + x));
      const center = vec(rand() * 160 - 80, rand() * 360 - 180);
      const got = regionMaxAngle(rgba, W, H, 0, H, key, center)!;
      let brute = 0;
      for (const c of cells) {
        const x = c % W,
          y = Math.floor(c / W);
        for (let a = 0; a <= 20; a++) {
          for (let b = 0; b <= 20; b++) {
            const lat = 90 - (y + a / 20) * 5;
            const lon = -180 + (x + b / 20) * 5;
            const v = vec(lat, lon);
            const ang = Math.acos(Math.max(-1, Math.min(1, v[0] * center[0] + v[1] * center[1] + v[2] * center[2])));
            brute = Math.max(brute, ang);
          }
        }
      }
      expect(got).toBeGreaterThanOrEqual(brute - 1e-12);
      expect(got - brute).toBeLessThan(0.02 * D * 5); // 標本化の細かさ（1/20 px）程度の差
    }
  });

  it('日付変更線をまたぐ領域を経度 180° から見ると小さい角度になる', () => {
    const rgba = image((x, y) => (x >= W - 2 || x < 2) && y >= 17 && y < 19);
    const got = regionMaxAngle(rgba, W, H, 0, H, key, vec(0, 180))!;
    // 4 px（20°）× 2 px（10°）の矩形：中心から角まで約 11.2°
    expect(got / D).toBeGreaterThan(10);
    expect(got / D).toBeLessThan(12);
  });

  it('該当色がなければ null', () => {
    expect(regionMaxAngle(new Uint8Array(W * H * 4), W, H, 0, H, key, vec(0, 0))).toBeNull();
  });
});
