import { describe, expect, it } from 'vitest';
import { labelWaterBodies } from '../coast/water';
import { pixelRowAreaTable } from '../geo/area';
import { parseLands, serializeWaters } from '../io/watersIO';
import { KEY_EXCLUDED, KEY_LAND, landComponents } from '../maritime/compute';
import type { ColorRole } from '../model';
import { compareLandToRealWorld, HONSHU_AREA_KM2 } from '../realWorld';
import { buildColorRuns, type ColorRuns } from '../raster/runs';
import { landAt, labelLandMasses, landSeedKey, landStatsCopy, type LandLabels } from './landLabels';
import {
  autoLandKind,
  buildLandView,
  DEFAULT_CONTINENT_MIN_KM2,
  filterLand,
  landBreakdown,
  landName,
  landRankText,
  landRow,
  landTable,
  sanitizeLandMeta,
  sanitizeLandSettings,
  setLandMetaEntry,
} from './landTable';

const SEA = 0x2060a0;
const LAKE = 0x3070b0;
const EXC = 0x888888;
const CA = 0xcc3333;
const CB = 0x33cc33;
const CC = 0x3333cc;

/** 色の関数から画像（色ラン表現）を作る（-1 は透過） */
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

const ROLES = new Map<number, ColorRole>([
  [SEA, 'sea'],
  [LAKE, 'lake'],
  [EXC, 'excluded'],
]);
const roleOf = (k: number): ColorRole => ROLES.get(k) ?? 'land';
const isLand = (k: number) => roleOf(k) === 'land';
const isLandOrExc = (k: number) => roleOf(k) === 'land' || roleOf(k) === 'excluded';

/** 画素ごとの塗り分けから、色ごとの面積（単位球）を直接数える（照合用） */
function colorAreas(runs: ColorRuns, f: (x: number, y: number) => number): Map<number, number> {
  const rowArea = pixelRowAreaTable(runs.width, runs.height, 1);
  const m = new Map<number, number>();
  for (let y = 0; y < runs.height; y++)
    for (let x = 0; x < runs.width; x++) {
      const k = f(x, y);
      m.set(k, (m.get(k) ?? 0) + rowArea[y]);
    }
  return m;
}

/** 陸塊 i の構成色の面積の合計 */
function sumColorArea(l: LandLabels, i: number): number {
  let s = 0;
  for (let j = l.colorStart[i]; j < l.colorStart[i + 1]; j++) s += l.colorArea[j];
  return s;
}

function sumAll(a: Float64Array): number {
  let s = 0;
  for (const v of a) s += v;
  return s;
}

describe('labelLandMasses: 国境をまたいだ連結', () => {
  // 3 か国（A・B・C）が隣り合う 1 つの大陸と、A の飛び地の島
  const W = 40;
  const H = 20;
  const f = (x: number, y: number) => {
    if (y >= 4 && y < 14 && x >= 4 && x < 10) return CA;
    if (y >= 4 && y < 14 && x >= 10 && x < 18) return CB;
    if (y >= 8 && y < 16 && x >= 18 && x < 24) return CC;
    if (y >= 3 && y < 5 && x >= 30 && x < 33) return CA; // 飛び地の島
    return SEA;
  };
  const runs = image(W, H, f);
  const l = labelLandMasses(runs, isLand);

  it('色が違っても陸どうしなら 1 つの陸塊になる（大陸 + 島 = 2）', () => {
    expect(l.count).toBe(2);
    // 面積の大きい順：0 が大陸
    expect(l.colorStart[1] - l.colorStart[0]).toBe(3);
    expect(l.colorStart[2] - l.colorStart[1]).toBe(1);
    expect(landAt(runs, l.runComp, 5, 5)).toBe(0);
    expect(landAt(runs, l.runComp, 20, 10)).toBe(0);
    expect(landAt(runs, l.runComp, 31, 3)).toBe(1);
    expect(landAt(runs, l.runComp, 0, 0)).toBe(-1);
  });

  it('陸塊の面積 = 構成色の面積の合計、シェアの合計は 100%', () => {
    for (let i = 0; i < l.count; i++) {
      expect(sumColorArea(l, i)).toBeCloseTo(l.areaUnit[i], 12);
      let share = 0;
      for (let j = l.colorStart[i]; j < l.colorStart[i + 1]; j++) share += (l.colorArea[j] / l.areaUnit[i]) * 100;
      expect(share).toBeCloseTo(100, 9);
    }
    // 大陸の構成色は面積の大きい順（B > A > C）
    expect(Array.from(l.colorKey.slice(l.colorStart[0], l.colorStart[1]))).toEqual([CB, CA, CC]);
    // A の面積は大陸側と島側に分かれる
    const a = colorAreas(runs, f).get(CA)!;
    const aMain = l.colorArea[l.colorStart[0] + 1];
    const aIsland = l.colorArea[l.colorStart[1]];
    expect(aMain + aIsland).toBeCloseTo(a, 12);
  });

  it('画素数・外接矩形・目印', () => {
    expect(l.pixels[0]).toBe(6 * 10 + 8 * 10 + 6 * 8);
    expect(l.pixels[1]).toBe(6);
    expect(l.bx0[0]).toBe(4);
    expect(l.bw[0]).toBe(20);
    expect(l.minY[0]).toBe(4);
    expect(l.maxY[0]).toBe(15);
    expect([l.seedX[1], l.seedY[1]]).toEqual([30, 3]);
    expect(landSeedKey(W, H, l.seedX[1], l.seedY[1])).toBe('40x20:30,3');
  });

  it('統計の複製は runComp を含まない', () => {
    const c = landStatsCopy(l);
    expect('runComp' in c).toBe(false);
    expect(Array.from(c.areaUnit)).toEqual(Array.from(l.areaUnit));
  });
});

describe('labelLandMasses: 日付変更線の巡回と極点', () => {
  it('左端（x = 0）と右端（x = W−1）にまたがる島は 1 つ。外接矩形は巡回して最小', () => {
    const W = 30;
    const H = 12;
    const f = (x: number, y: number) => (y >= 4 && y < 8 && (x < 3 || x >= 26) ? (x < 3 ? CA : CB) : SEA);
    const runs = image(W, H, f);
    const l = labelLandMasses(runs, isLand);
    expect(l.count).toBe(1);
    expect(l.pixels[0]).toBe(4 * 7);
    // 26..29 → 0..2 の 7 列
    expect(l.bx0[0]).toBe(26);
    expect(l.bw[0]).toBe(7);
    expect(landAt(runs, l.runComp, 1, 5)).toBe(0);
    expect(landAt(runs, l.runComp, 28, 5)).toBe(0);
    // 重心は経度 180° 付近（x 方向の和が負で、y 方向はほぼ 0）
    expect(l.sx[0]).toBeLessThan(0);
    expect(Math.abs(l.sy[0] / l.sx[0])).toBeLessThan(0.2);
  });

  it('北極行（y = 0）の陸はすべて 1 つの陸塊、南極行（y = H−1）も同様', () => {
    const W = 24;
    const H = 10;
    // 北極行に離れた 3 つの陸（下へ伸びるが互いには接しない）、南極行に離れた 2 つの陸
    const f = (x: number, y: number) => {
      if (y <= 2 && (x === 1 || x === 9 || x === 13)) return x === 9 ? CB : CA;
      if (y >= 8 && (x === 4 || x === 14)) return CC;
      return SEA;
    };
    const runs = image(W, H, f);
    const l = labelLandMasses(runs, isLand);
    expect(l.count).toBe(2);
    const north = landAt(runs, l.runComp, 1, 0);
    expect(landAt(runs, l.runComp, 9, 2)).toBe(north);
    expect(landAt(runs, l.runComp, 13, 1)).toBe(north);
    const south = landAt(runs, l.runComp, 4, 9);
    expect(south).not.toBe(north);
    expect(landAt(runs, l.runComp, 14, 8)).toBe(south);
    expect(l.pixels[north]).toBe(9);
    expect(l.pixels[south]).toBe(4);
    // 極点でつないだ成分の外接矩形は列の占有から（1・9・13 列 → いちばん広い隙間 14〜0 を外した 1〜13）
    expect(l.bx0[north]).toBe(1);
    expect(l.bw[north]).toBe(13);
  });

  it('極以外の行では離れた陸はつながらない（対照）', () => {
    const W = 24;
    const H = 10;
    const f = (x: number, y: number) => (y >= 3 && y <= 5 && (x === 1 || x === 9) ? CA : SEA);
    const l = labelLandMasses(image(W, H, f), isLand);
    expect(l.count).toBe(2);
  });
});

describe('種別：島・湖中島・大陸', () => {
  // 海に浮かぶ島、湖（陸に囲まれた水域）の中の島、大きな大陸
  const W = 60;
  const H = 30;
  const f = (x: number, y: number) => {
    // 大陸（A）の中に湖があり、その中に島（B）
    if (x >= 5 && x < 35 && y >= 5 && y < 25) {
      if (x >= 12 && x < 28 && y >= 10 && y < 20) {
        if (x >= 18 && x < 22 && y >= 13 && y < 17) return CB;
        return LAKE;
      }
      return CA;
    }
    // 海に浮かぶ島（C）
    if (x >= 45 && x < 49 && y >= 10 && y < 13) return CC;
    return SEA;
  };
  const runs = image(W, H, f);
  const water = labelWaterBodies(runs, roleOf);
  const l = labelLandMasses(runs, isLand, water.runComp);
  const isSeaBody = (id: number) => water.bodies[id].role !== 'lake';

  it('接する水塊を数える（大陸 = 海 + 湖、湖中島 = 湖だけ、島 = 海だけ）', () => {
    const cont = landAt(runs, l.runComp, 6, 6);
    const lakeIsland = landAt(runs, l.runComp, 19, 14);
    const island = landAt(runs, l.runComp, 46, 11);
    const kindsOf = (i: number) =>
      Array.from(l.waterIds.slice(l.waterStart[i], l.waterStart[i + 1]))
        .map((b) => water.bodies[b].role)
        .sort();
    expect(kindsOf(cont)).toEqual(['lake', 'sea']);
    expect(kindsOf(lakeIsland)).toEqual(['lake']);
    expect(kindsOf(island)).toEqual(['sea']);
  });

  it('自動判定：湖にだけ接する → 湖中島、海に囲まれた → 島、閾値以上 → 大陸', () => {
    const R = 6371;
    // 大陸 A の面積より小さい閾値にして、A を大陸と判定させる
    const contArea = l.areaUnit[0] * R * R;
    const view = buildLandView(l, { width: W, height: H, meta: {}, radiusKm: R, continentMinKm2: contArea * 0.999, isSeaBody });
    const cont = landAt(runs, l.runComp, 6, 6);
    const lakeIsland = landAt(runs, l.runComp, 19, 14);
    const island = landAt(runs, l.runComp, 46, 11);
    expect(view.kind[cont]).toBe(0);
    expect(view.kind[lakeIsland]).toBe(2);
    expect(view.kind[island]).toBe(1);
    expect(view.totals).toMatchObject({ count: 3, continents: 1, islands: 1, lakeIslands: 1, largestId: 0 });
    expect(landName(view, lakeIsland)).toBe(`湖中島 #${lakeIsland + 1}`);
    expect(landName(view, island)).toBe(`島 #${island + 1}`);
    expect(landRankText(view, island)).toBe(`世界で ${island + 1} 番目の陸塊 / 島として 1 位`);
    // 島の合計面積（湖中島を含む）
    expect(view.totals.islandKm2).toBeCloseTo(view.areaKm2[island] + view.areaKm2[lakeIsland], 6);
  });

  it('手動指定の種別が自動判定より優先される', () => {
    const R = 6371;
    const island = landAt(runs, l.runComp, 46, 11);
    const seed = landSeedKey(W, H, l.seedX[island], l.seedY[island]);
    const meta = setLandMetaEntry({}, seed, { kind: 'continent', name: 'テスト大陸' });
    // 画素が粗い（1 画素が数十万 km²）ので、閾値を十分大きくして島と判定させる
    const view = buildLandView(l, { width: W, height: H, meta, radiusKm: R, continentMinKm2: 1e12, isSeaBody });
    expect(view.kind[island]).toBe(0);
    expect(view.autoKind[island]).toBe(1);
    expect(landName(view, island)).toBe('テスト大陸');
    expect(landRow(view, l, island)).toMatchObject({ kind: 'continent', autoKind: 'island', named: true, seedKey: seed });
  });

  it('autoLandKind の境界', () => {
    expect(autoLandKind(3_000_000, false, 3_000_000)).toBe('continent');
    expect(autoLandKind(2_999_999, false, 3_000_000)).toBe('island');
    expect(autoLandKind(9_000_000, true, 3_000_000)).toBe('lakeIsland');
  });
});

describe('面積の保存（全陸地の合計 = 全陸色の合計）', () => {
  it('ランダムな塗り分けでも、陸塊の合計面積・画素数は陸の色の合計と一致する', () => {
    const W = 97;
    const H = 53;
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const colors = [SEA, SEA, SEA, CA, CB, CC, EXC, LAKE];
    const grid = new Int32Array(W * H);
    for (let i = 0; i < grid.length; i++) grid[i] = colors[Math.floor(rnd() * colors.length)];
    const f = (x: number, y: number) => grid[y * W + x];
    const runs = image(W, H, f);
    const byColor = colorAreas(runs, f);
    let pxLand = 0;
    for (const k of grid) if (isLand(k)) pxLand++;

    const l = labelLandMasses(runs, isLand);
    const landArea = (byColor.get(CA) ?? 0) + (byColor.get(CB) ?? 0) + (byColor.get(CC) ?? 0);
    expect(sumAll(l.areaUnit)).toBeCloseTo(landArea, 10);
    expect(sumAll(l.pixels)).toBe(pxLand);
    // 色ごとの合計も一致する
    const perColor = new Map<number, number>();
    for (let j = 0; j < l.colorKey.length; j++) perColor.set(l.colorKey[j], (perColor.get(l.colorKey[j]) ?? 0) + l.colorArea[j]);
    for (const k of [CA, CB, CC]) expect(perColor.get(k)).toBeCloseTo(byColor.get(k)!, 10);
    expect(perColor.has(EXC)).toBe(false);

    // 未所属地を含めると、その分だけ増える（陸塊の数は同じか減る）
    const lx = labelLandMasses(runs, isLandOrExc);
    expect(sumAll(lx.areaUnit)).toBeCloseTo(landArea + (byColor.get(EXC) ?? 0), 10);
    expect(lx.count).toBeLessThanOrEqual(l.count + countComponentsBrute(W, H, grid, (k) => k === EXC));

    // 面積の大きい順に番号が振られている
    for (let i = 1; i < l.count; i++) expect(l.areaUnit[i - 1]).toBeGreaterThanOrEqual(l.areaUnit[i]);

    // 総当たり（画素の BFS）と成分の数が一致する
    expect(l.count).toBe(countComponentsBrute(W, H, grid, isLand));
    expect(lx.count).toBe(countComponentsBrute(W, H, grid, isLandOrExc));

    // 全陸地比の合計は 100%
    const view = buildLandView(l, { width: W, height: H, meta: {}, radiusKm: 1000, continentMinKm2: 1e12, isSeaBody: () => true });
    let pct = 0;
    for (let i = 0; i < view.count; i++) pct += landRow(view, l, i).landPct;
    expect(pct).toBeCloseTo(100, 8);
  });

  it('EEZ の小島判定用（未所属地も陸）は、同じラベリングの結果を使う', () => {
    const W = 20;
    const H = 10;
    const f = (x: number, y: number) => (y >= 3 && y < 6 && x >= 2 && x < 8 ? (x < 5 ? CA : EXC) : SEA);
    const runs = image(W, H, f);
    const classOf = (k: number) => (roleOf(k) === 'land' ? KEY_LAND : roleOf(k) === 'excluded' ? KEY_EXCLUDED : 0);
    const c = landComponents(runs, classOf);
    const l = labelLandMasses(runs, isLandOrExc);
    expect(Array.from(c.comp)).toEqual(Array.from(l.runComp));
    expect(Array.from(c.areaUnit)).toEqual(Array.from(l.areaUnit));
    expect(c.pixels[0]).toBe(18);
  });
});

/** 画素ごとの 4 近傍 BFS（明示的なキュー。左右は巡回、極行はそれぞれ 1 点） */
function countComponentsBrute(W: number, H: number, grid: Int32Array, isL: (k: number) => boolean): number {
  const seen = new Uint8Array(W * H);
  const queue = new Int32Array(W * H);
  let n = 0;
  for (let s = 0; s < W * H; s++) {
    if (seen[s] || !isL(grid[s])) continue;
    n++;
    let head = 0;
    let tail = 0;
    queue[tail++] = s;
    seen[s] = 1;
    while (head < tail) {
      const p = queue[head++];
      const x = p % W;
      const y = (p - x) / W;
      const nb: number[] = [y * W + ((x + 1) % W), y * W + ((x + W - 1) % W)];
      if (y > 0) nb.push(p - W);
      if (y + 1 < H) nb.push(p + W);
      if (y === 0 || y === H - 1) for (let xx = 0; xx < W; xx++) nb.push(y * W + xx);
      for (const q of nb) {
        if (!seen[q] && isL(grid[q])) {
          seen[q] = 1;
          queue[tail++] = q;
        }
      }
    }
  }
  return n;
}

describe('迷路・渦巻き（非再帰で正しく、スタックが溢れない）', () => {
  it('幅 1 の長い渦巻きは 1 つの陸塊（画素数・面積が一致）', () => {
    const N = 401; // 奇数
    const grid = new Int32Array(N * N).fill(SEA);
    // 外側から内側へ、1 画素の壁と 1 画素の通路を交互に巻く渦巻き
    let x0 = 1;
    let y0 = 1;
    let x1 = N - 2;
    let y1 = N - 2;
    let px = 0;
    while (x0 <= x1 && y0 <= y1) {
      for (let x = x0; x <= x1; x++) grid[y0 * N + x] = CA;
      for (let y = y0; y <= y1; y++) grid[y * N + x1] = CB;
      for (let x = x1; x >= x0; x--) grid[y1 * N + x] = CA;
      for (let y = y1; y >= y0 + 2; y--) grid[y * N + x0] = CB;
      // 次の巻きへつなぐ
      if (x0 + 2 <= x1 - 2) grid[(y0 + 2) * N + x0 + 1] = CA;
      x0 += 2;
      y0 += 2;
      x1 -= 2;
      y1 -= 2;
    }
    for (const k of grid) if (k !== SEA) px++;
    const f = (x: number, y: number) => grid[y * N + x];
    const runs = image(N, N, f);
    const l = labelLandMasses(runs, isLand);
    expect(l.count).toBe(countComponentsBrute(N, N, grid, isLand));
    expect(l.count).toBe(1);
    expect(l.pixels[0]).toBe(px);
    const byColor = colorAreas(runs, f);
    expect(l.areaUnit[0]).toBeCloseTo((byColor.get(CA) ?? 0) + (byColor.get(CB) ?? 0), 10);
  });

  it('櫛形の迷路（縦の通路が交互に上下でつながる）', () => {
    const W = 301;
    const H = 200;
    const f = (x: number, y: number) => {
      if (x === 0 || x === W - 1 || y === 0 || y === H - 1) return SEA;
      if (x % 2 === 1) return CA; // 縦の通路
      // 偶数列は壁。上端と下端を交互に開ける
      const k = x / 2;
      if (k % 2 === 1 && y === 1) return CB;
      if (k % 2 === 0 && y === H - 2) return CB;
      return SEA;
    };
    const runs = image(W, H, f);
    const l = labelLandMasses(runs, isLand);
    expect(l.count).toBe(1);
    let px = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (isLand(f(x, y))) px++;
    expect(l.pixels[0]).toBe(px);
  });

  it('市松模様（4 近傍ではすべて孤立）：成分数 = 陸の画素数', () => {
    const W = 120;
    const H = 80;
    const f = (x: number, y: number) => (y > 0 && y < H - 1 && (x + y) % 2 === 0 ? CA : SEA);
    const l = labelLandMasses(image(W, H, f), isLand);
    let px = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 0; x < W; x++) if ((x + y) % 2 === 0) px++;
    expect(l.count).toBe(px);
  });
});

describe('一覧：絞り込み・並べ替え・書き出し', () => {
  const W = 40;
  const H = 20;
  // 大陸（A+B）、島（C）、島（A の小島）
  const f = (x: number, y: number) => {
    if (y >= 4 && y < 14 && x >= 2 && x < 10) return CA;
    if (y >= 4 && y < 14 && x >= 10 && x < 18) return CB;
    if (y >= 5 && y < 9 && x >= 24 && x < 29) return CC;
    if (y === 16 && x >= 32 && x < 34) return CA;
    return SEA;
  };
  const runs = image(W, H, f);
  const l = labelLandMasses(runs, isLand);
  const R = 6371;
  const names: Record<number, string> = { [CA]: 'アルファ国', [CB]: 'ベータ国', [CC]: 'ガンマ国' };
  const colorName = (k: number) => names[k] ?? '?';
  const view = buildLandView(l, {
    width: W,
    height: H,
    meta: {},
    radiusKm: R,
    continentMinKm2: l.areaUnit[0] * R * R * 0.999,
    isSeaBody: () => true,
  });

  it('種別・面積・構成国名で絞り込める', () => {
    expect(filterLand(view, l, { kind: 'continent' })).toEqual([0]);
    expect(filterLand(view, l, { kind: 'island' })).toEqual([1, 2]);
    expect(filterLand(view, l, { minKm2: view.areaKm2[1] })).toEqual([0, 1]);
    expect(filterLand(view, l, { query: 'ベータ', colorName })).toEqual([0]);
    expect(filterLand(view, l, { query: 'アルファ', colorName })).toEqual([0, 2]);
    expect(filterLand(view, l, { query: '#2' })).toEqual([1]);
    // 選択中は条件に合わなくても残す
    expect(filterLand(view, l, { kind: 'continent', keepId: 2 })).toEqual([0, 2]);
  });

  it('並べ替え（面積の昇順・構成国数・名前）', () => {
    expect(filterLand(view, l, { sort: 'areaAsc' })).toEqual([2, 1, 0]);
    expect(filterLand(view, l, { sort: 'countries' })[0]).toBe(0);
    expect(filterLand(view, l, { sort: 'name' })).toEqual(
      [0, 1, 2].sort((a, b) => landName(view, a).localeCompare(landName(view, b), 'ja') || a - b),
    );
  });

  it('構成の内訳（面積・シェア）', () => {
    const parts = landBreakdown(l, 0, R);
    expect(parts.map((p) => p.key).sort()).toEqual([CA, CB].sort());
    expect(parts[0].sharePct + parts[1].sharePct).toBeCloseTo(100, 9);
    expect(parts[0].areaKm2 + parts[1].areaKm2).toBeCloseTo(view.areaKm2[0], 6);
  });

  it('CSV / TSV / Markdown（構成国数・主要占有国を含む）', () => {
    const rows = [0, 1, 2].map((i) => landRow(view, l, i));
    const csv = landTable(rows, 'csv', colorName).split('\r\n');
    expect(csv[0]).toBe('順位,名前,種別,面積(km²),ピクセル数,全陸地比(%),世界比(%),構成国数,主要占有国,主要占有国シェア(%)');
    expect(csv[1]).toMatch(/^1,大陸 #1,大陸,[\d.]+,160,[\d.]+,[\d.]+,2,(アルファ国|ベータ国),50\.00$/);
    expect(csv[2]).toMatch(/^2,島 #2,島,[\d.]+,20,[\d.]+,[\d.]+,1,ガンマ国,100\.00$/);
    const tsv = landTable(rows, 'tsv', colorName);
    expect(tsv.split('\n')[0].split('\t')).toHaveLength(10);
    const md = landTable(rows, 'markdown', colorName).split('\n');
    expect(md[1]).toBe('| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |');
  });
});

describe('実在の大陸・島との比較', () => {
  it('本州と同じ面積なら本州比 1、近い順の候補に本州が入る', () => {
    const c = compareLandToRealWorld(HONSHU_AREA_KM2, 3);
    expect(c.honshu.ratio).toBeCloseTo(1, 9);
    expect(c.lands.map((x) => x.name)).toContain('本州');
    expect(c.australia.ratio).toBeCloseTo(HONSHU_AREA_KM2 / 7_688_000, 9);
    // 面積の大きい順に並ぶ
    for (let i = 1; i < c.lands.length; i++) expect(c.lands[i - 1].areaKm2).toBeGreaterThanOrEqual(c.lands[i].areaKm2);
  });

  it('面積 0 以下なら候補なし', () => {
    expect(compareLandToRealWorld(0).lands).toEqual([]);
  });
});

describe('名前・メモ・設定の保存', () => {
  it('setLandMetaEntry：空になったら消える', () => {
    let m = setLandMetaEntry({}, '10x5:1,2', { name: 'A島', note: 'メモ' });
    expect(m).toEqual({ '10x5:1,2': { name: 'A島', note: 'メモ' } });
    m = setLandMetaEntry(m, '10x5:1,2', { name: '', note: '' });
    expect(m).toEqual({});
    m = setLandMetaEntry(m, '10x5:1,2', { kind: 'lakeIsland' });
    expect(m).toEqual({ '10x5:1,2': { kind: 'lakeIsland' } });
    m = setLandMetaEntry(m, '10x5:1,2', { kind: undefined });
    expect(m).toEqual({});
  });

  it('sanitize：不正な値を落とす', () => {
    expect(sanitizeLandSettings({ includeExcluded: 'yes', continentMinKm2: -1 })).toEqual({
      includeExcluded: false,
      continentMinKm2: DEFAULT_CONTINENT_MIN_KM2,
    });
    expect(sanitizeLandSettings({ includeExcluded: true, continentMinKm2: 1e6 })).toEqual({ includeExcluded: true, continentMinKm2: 1e6 });
    expect(sanitizeLandMeta({ bad: { name: 'x' }, '3x3:0,0': { name: 'ok', kind: 'nope' }, '3x3:1,1': 5 })).toEqual({
      '3x3:0,0': { name: 'ok' },
    });
  });

  it('waters.json に lands を含めて往復できる（含まなければ null）', () => {
    const text = serializeWaters({}, {}, undefined, {
      settings: { includeExcluded: true, continentMinKm2: 2_000_000 },
      masses: { '40x20:30,3': { name: '飛び地島', note: '', kind: 'island' } },
    });
    expect(parseLands(text)).toEqual({
      settings: { includeExcluded: true, continentMinKm2: 2_000_000 },
      masses: { '40x20:30,3': { name: '飛び地島', kind: 'island' } },
    });
    expect(parseLands(serializeWaters({}, {}))).toBeNull();
  });
});
