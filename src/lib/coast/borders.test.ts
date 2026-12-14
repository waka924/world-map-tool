import { describe, expect, it } from 'vitest';
import { latLonToVec3 } from '../geo/coords';
import type { ColorRole } from '../model';
import { buildColorRuns, type ColorRuns } from '../raster/runs';
import { categoryTotals, extractClassifiedEdges, measureClassifiedEdges, type GroupMeasure } from './boundary';
import { measureAllBorderPairs } from './borders';
import { labelWaterBodies } from './water';

const D = Math.PI / 180;
const SEA = 0x0000ff;
const A = 0xff0000;
const B = 0x00ff00;
const C = 0xffff00;
const X = 0x888888; // その他除外（未所属地）
const EPS_LIST = [1e-12, 0.002, 0.01, 0.05, 0.3];

const roles: Record<number, ColorRole> = { [SEA]: 'sea', [X]: 'excluded' };
const roleOf = (k: number): ColorRole => roles[k] ?? 'land';
const isLand = (k: number) => roleOf(k) === 'land';

/** 色の関数から画像（色ラン表現）を作る。-1 は透過 */
function image(W: number, H: number, f: (x: number, y: number) => number): ColorRuns {
  const rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const k = f(x, y);
      if (k < 0) continue;
      const i = (y * W + x) * 4;
      rgba[i] = (k >> 16) & 255;
      rgba[i + 1] = (k >> 8) & 255;
      rgba[i + 2] = k & 255;
      rgba[i + 3] = 255;
    }
  }
  return buildColorRuns(rgba, W, H);
}

/** 国 subject から見た計測結果（全種別） */
function measureFrom(runs: ColorRuns, subject: number, epsRad: number): GroupMeasure[] {
  let minY = runs.height;
  let maxY = -1;
  for (let y = 0; y < runs.height; y++) {
    for (let r = runs.rowStart[y]; r < runs.rowStart[y + 1]; r++) {
      if (runs.key[r] === subject) {
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  const water = labelWaterBodies(runs, roleOf);
  const edges = extractClassifiedEdges(
    { runs, roleOf, water, kindOf: (id) => water.bodies[id].defaultKind, regions: null },
    { kind: 'color', key: subject, minY, maxY },
  );
  return measureClassifiedEdges(edges, { epsRad });
}

function border(runs: ColorRuns, from: number, to: number, epsRad: number): GroupMeasure {
  const g = measureFrom(runs, from, epsRad).find((x) => x.cat === 'border' && x.nb === to);
  if (!g) throw new Error(`${from.toString(16)} と ${to.toString(16)} の国境がありません`);
  return g;
}

/** 画素を総当たりして、領土どうしの辺の数をペアごとに数える（検算用） */
function bruteForcePairs(runs: ColorRuns, W: number, H: number, f: (x: number, y: number) => number): Map<string, number> {
  const m = new Map<string, number>();
  const add = (p: number, q: number) => {
    if (p === q || !isLand(p) || !isLand(q) || p < 0 || q < 0) return;
    const k = `${Math.min(p, q)}:${Math.max(p, q)}`;
    m.set(k, (m.get(k) ?? 0) + 1);
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      add(f(x, y), f((x + 1) % W, y));
      if (y + 1 < H) add(f(x, y), f(x, y + 1));
    }
  }
  void runs;
  return m;
}

/** 擬似乱数（再現性のある LCG） */
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe('国別国境長：対称性', () => {
  // 非対称なギザギザの国境（右下がりの階段・斜め接触・半島）で接する 2 国
  const W = 360,
    H = 180;
  const rnd = lcg(7);
  const edgeX: number[] = [];
  let bx = 170;
  for (let y = 0; y < H; y++) {
    bx += Math.floor(rnd() * 5) - 2 + (y % 7 === 0 ? 1 : 0);
    edgeX.push(bx);
  }
  const f = (x: number, y: number) => {
    if (y < 30 || y >= 150 || x < 100 || x >= 260) return SEA;
    // A の半島（B 側に食い込む）と、斜めにだけ接する市松模様
    if (y >= 70 && y < 74 && x >= edgeX[y] && x < edgeX[y] + 25) return A;
    if (y >= 110 && y < 112 && x >= 200 && x < 202) return (x + y) % 2 === 0 ? A : B;
    return x < edgeX[y] ? A : B;
  };
  const runs = image(W, H, f);

  it('複数の ε で L(A→B) と L(B→A) がビット単位で一致し、全ペア書き出しとも一致する', () => {
    for (const eps of EPS_LIST) {
      const ab = border(runs, A, B, eps);
      const ba = border(runs, B, A, eps);
      expect(ab.lengthRad).toBe(ba.lengthRad);
      expect(ab.rawLengthRad).toBe(ba.rawLengthRad);
      expect(ab.segmentCount).toBe(ba.segmentCount);
      expect(ab.edgeCount).toBe(ba.edgeCount);
      // 平滑化後の頂点列も同じ
      expect(Array.from(ab.latlon)).toEqual(Array.from(ba.latlon));
      const world = measureAllBorderPairs(runs, isLand, eps).find((p) => p.a === Math.min(A, B) && p.b === Math.max(A, B))!;
      expect(world.lengthRad).toBe(ab.lengthRad);
    }
    // ε を大きくすると短くなる（平滑化が効いている）
    expect(border(runs, A, B, 0.3).lengthRad).toBeLessThan(border(runs, A, B, 1e-12).lengthRad);
  });

  it('辺の数は総当たりの検算と一致する', () => {
    const brute = bruteForcePairs(runs, W, H, f);
    expect(border(runs, A, B, 0.01).edgeCount).toBe(brute.get(`${Math.min(A, B)}:${Math.max(A, B)}`));
  });
});

describe('国別国境長：三国国境', () => {
  // 中心 (180, 90) で 3 国が Y 字に接する（半径 50 px の円、外側は海）
  const W = 360,
    H = 180;
  const f = (x: number, y: number) => {
    const dx = x + 0.5 - 180;
    const dy = y + 0.5 - 90;
    if (dx * dx + dy * dy > 50 * 50) return SEA;
    const t = (Math.atan2(-dy, dx) * 180) / Math.PI; // 東 0°・北 90°
    const th = (t + 360) % 360;
    if (th >= 90 && th < 210) return A;
    if (th >= 210 && th < 330) return C;
    return B;
  };
  const runs = image(W, H, f);
  const pairs: [number, number][] = [
    [A, B],
    [A, C],
    [B, C],
  ];

  /** 区間の端点に (lat, lon) があるか */
  const hasEndpoint = (g: GroupMeasure, lat: number, lon: number) => {
    for (let k = 0; k + 1 < g.offsets.length; k++) {
      for (const p of [g.offsets[k], g.offsets[k + 1] - 1]) {
        if (Math.abs(g.latlon[p * 2] - lat) < 1e-12 && Math.abs(g.latlon[p * 2 + 1] - lon) < 1e-12) return true;
      }
    }
    return false;
  };

  it('三国国境の頂点（緯度 0°・経度 0°）は平滑化後もすべてのペアの端点に残る', () => {
    for (const eps of [1e-12, 0.05, 1]) {
      for (const [p, q] of pairs) {
        const g = border(runs, p, q, eps);
        expect(hasEndpoint(g, 0, 0)).toBe(true);
        expect(g.segmentCount).toBe(1);
        // ε が大きいと、三国国境と海岸の 2 点だけの直線になる
        if (eps === 1) expect(g.pointCount).toBe(2);
        expect(border(runs, q, p, eps).lengthRad).toBe(g.lengthRad);
      }
    }
  });

  it('3 ペアの境界が過不足なく分かれる（辺の数が総当たりと一致し、合計は国境の総数）', () => {
    const brute = bruteForcePairs(runs, W, H, f);
    let sum = 0;
    for (const [p, q] of pairs) {
      const n = border(runs, p, q, 0.01).edgeCount;
      expect(n).toBe(brute.get(`${Math.min(p, q)}:${Math.max(p, q)}`));
      sum += n;
    }
    expect(sum).toBe([...brute.values()].reduce((s, v) => s + v, 0));
    // A から見た国境の合計 = A-B + A-C
    const t = categoryTotals(measureFrom(runs, A, 0.01)).border.edgeCount;
    expect(t).toBe(border(runs, A, B, 0.01).edgeCount + border(runs, A, C, 0.01).edgeCount);
  });
});

describe('国別国境長：分断・飛び地', () => {
  const W = 360,
    H = 180;

  it('離れた 2 箇所で接すると区間数 2 で、合計は 2 区間の和', () => {
    // B は「コ」の字形で、A の東側に上下 2 箇所だけ接する
    const f = (x: number, y: number) => {
      if (x >= 100 && x < 150 && y >= 60 && y < 120) return A;
      if (x >= 150 && x < 200 && ((y >= 60 && y < 80) || (y >= 100 && y < 120))) return B;
      if (x >= 170 && x < 200 && y >= 80 && y < 100) return B;
      return SEA;
    };
    const runs = image(W, H, f);
    for (const eps of EPS_LIST) {
      const g = border(runs, A, B, eps);
      expect(g.segmentCount).toBe(2);
      expect(g.edgeCount).toBe(40);
      const ba = border(runs, B, A, eps);
      expect(ba.lengthRad).toBe(g.lengthRad);
      expect(ba.segmentCount).toBe(2);
    }
    // 区間ごとの長さ：どちらも経線に沿った 20° なので ε によらず 20°
    const g = border(runs, A, B, 0.01);
    expect(g.lengthRad).toBeCloseTo(40 * D, 12);
  });

  it('区間ごとの長さの和は合計と一致する（measureBorderPair の区間別の値）', async () => {
    const { measureBorderPair } = await import('./borders');
    // 縦の 2 本の国境（離れている）
    const i0: number[] = [],
      j0: number[] = [],
      i1: number[] = [],
      j1: number[] = [];
    for (let y = 60; y < 80; y++) (i0.push(150), j0.push(y), i1.push(150), j1.push(y + 1));
    for (let y = 100; y < 125; y++) (i0.push(150), j0.push(y + 1), i1.push(150), j1.push(y));
    const m = measureBorderPair({ count: i0.length, i0, j0, i1, j1 }, W, H, 0.01, null);
    expect(m.segmentCount).toBe(2);
    expect(m.segmentLengthsRad).toHaveLength(2);
    expect(m.segmentLengthsRad[0]).toBeCloseTo(20 * D, 12);
    expect(m.segmentLengthsRad[1]).toBeCloseTo(25 * D, 12);
    expect(m.segmentLengthsRad[0] + m.segmentLengthsRad[1]).toBeCloseTo(m.lengthRad, 14);
  });

  it('完全包囲（閉ループ）の飛び地でも対称で、区間数は 1', () => {
    // F の中に、不規則な形の E が完全に囲まれている
    const rnd = lcg(3);
    const r: number[] = [];
    for (let k = 0; k < 64; k++) r.push(14 + Math.floor(rnd() * 8));
    const f = (x: number, y: number) => {
      if (x < 80 || x >= 280 || y < 30 || y >= 150) return SEA;
      const dx = x + 0.5 - 170;
      const dy = y + 0.5 - 85;
      const a = Math.floor(((Math.atan2(dy, dx) + Math.PI) / (2 * Math.PI)) * 64) % 64;
      return dx * dx + dy * dy < r[a] * r[a] ? C : B;
    };
    const runs = image(W, H, f);
    for (const eps of EPS_LIST) {
      const eb = border(runs, C, B, eps);
      const be = border(runs, B, C, eps);
      expect(eb.lengthRad).toBe(be.lengthRad);
      expect(Array.from(eb.latlon)).toEqual(Array.from(be.latlon));
      expect(eb.segmentCount).toBe(1);
      expect(eb.lengthRad).toBeGreaterThan(0);
    }
    // 飛び地の国は国境しか持たない（海岸線なし）
    const t = categoryTotals(measureFrom(runs, C, 0.01));
    expect(t.coast.edgeCount).toBe(0);
    expect(t.border.edgeCount).toBeGreaterThan(0);
  });
});

describe('国別国境長：日付変更線またぎ', () => {
  const W = 360,
    H = 180;
  /** 緯度 φ の緯線上で経度差 dλ の 2 点の大円距離 */
  const chord = (latDeg: number, dLonDeg: number) => 2 * Math.asin(Math.cos(latDeg * D) * Math.sin((dLonDeg * D) / 2));

  it('±180° をまたぐ東西方向の国境が 1 区間のまま、正しい大円距離で測られる', () => {
    // 経度 160°E〜160°W（x = 340〜359, 0〜19）。A は北緯 30〜60°、B は北緯 0〜30°、国境は北緯 30°
    const inBand = (x: number) => x >= 340 || x < 20;
    const f = (x: number, y: number) => (inBand(x) && y >= 30 && y < 60 ? A : inBand(x) && y >= 60 && y < 90 ? B : SEA);
    const runs = image(W, H, f);
    const fine = border(runs, A, B, 1e-12);
    expect(fine.segmentCount).toBe(1);
    expect(fine.chainCount).toBe(1); // 日付変更線で切れない
    expect(fine.edgeCount).toBe(40);
    expect(fine.rawLengthRad).toBeCloseTo(40 * chord(30, 1), 12);
    expect(fine.lengthRad).toBeCloseTo(40 * chord(30, 1), 12);
    // 隣り合う頂点はどれも 1° 程度しか離れていない（地図を横断する 340° の線にならない）
    for (let p = 1; p < fine.pointCount; p++) {
      const a = latLonToVec3({ lat: fine.latlon[p * 2 - 2], lon: fine.latlon[p * 2 - 1] });
      const b = latLonToVec3({ lat: fine.latlon[p * 2], lon: fine.latlon[p * 2 + 1] });
      const ang = Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
      expect(ang).toBeLessThan(1.01 * D);
    }
    // ε を大きくすると両端（160°E と 160°W）を結ぶ短い方の大円になる
    const coarse = border(runs, A, B, 1);
    expect(coarse.pointCount).toBe(2);
    expect(coarse.lengthRad).toBeCloseTo(chord(30, 40), 12);
    expect(border(runs, B, A, 1).lengthRad).toBe(coarse.lengthRad);
  });

  it('経度 ±180° の線そのものに沿った南北方向の国境も 1 区間で、経線の長さになる', () => {
    // A は x = 350〜359（170°E〜180°）、B は x = 0〜9（180°〜170°W）。国境は 180° の経線上（南緯 10°〜北緯 20°）
    const f = (x: number, y: number) => (y >= 70 && y < 100 ? (x >= 350 ? A : x < 10 ? B : SEA) : SEA);
    const runs = image(W, H, f);
    for (const eps of EPS_LIST) {
      const ab = border(runs, A, B, eps);
      const ba = border(runs, B, A, eps);
      expect(ab.segmentCount).toBe(1);
      expect(ab.edgeCount).toBe(30);
      expect(ab.lengthRad).toBeCloseTo(30 * D, 12);
      expect(ab.lengthRad).toBe(ba.lengthRad);
    }
  });
});

describe('国別国境長：除外色の分離', () => {
  it('「その他除外」の地域は国別国境リスト・陸境合計に入らず、その他として別に出る', () => {
    const W = 360,
      H = 180;
    // A | 未所属地 X | B が並び、A と B は北側でだけ直接接する
    const f = (x: number, y: number) => {
      if (y < 50 || y >= 130 || x < 100 || x >= 260) return SEA;
      if (y < 70) return x < 180 ? A : B;
      if (x < 160) return A;
      if (x < 200) return X;
      return B;
    };
    const runs = image(W, H, f);
    const groups = measureFrom(runs, A, 0.01);
    const borders = groups.filter((g) => g.cat === 'border');
    expect(borders.map((g) => g.nb)).toEqual([B]);
    expect(borders[0].edgeCount).toBe(20);
    const t = categoryTotals(groups);
    expect(t.border.edgeCount).toBe(20);
    expect(t.border.lengthRad).toBe(borders[0].lengthRad);
    // X との境界は「その他」：A の東側 60 辺 + X の上辺のうち A に接する 20 辺
    const other = groups.filter((g) => g.cat === 'other');
    expect(other.map((g) => g.nb)).toEqual([X]);
    expect(other[0].edgeCount).toBe(60 + 20);
    // 全ペア書き出しにも X は出てこない
    const world = measureAllBorderPairs(runs, isLand, 0.01);
    expect(world.map((p) => [p.a, p.b])).toEqual([[Math.min(A, B), Math.max(A, B)]]);
  });
});
