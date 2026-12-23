import { describe, expect, it } from 'vitest';
import { colorGraph, countConflicts, makeRng } from './colorize';
import { NO_EDITS, remapEdits } from './edits';
import { buildRegionGraph, DEFAULT_MIN_SHARED, type RegionGraph } from './graph';
import { buildLineMask, DEFAULT_THRESHOLD, dilateMask, guessLineKind, type Rgba } from './lineMask';
import { PALETTE_THEMES, slotColor, uniqueColors } from './palettes';
import { readPhysChunk, withPhysChunk } from './pngResolution';
import { renderCompositeRows, renderFillRows } from './render';
import { sampleBlankMap } from './sample';
import { segmentRegions, UNREACHED, type SegmentParams, type Segmentation } from './segment';

const PARAMS: SegmentParams = { closeGap: 0, minArea: 16 };

/** 線画マスクを描くための小さなキャンバス */
class Pad {
  mask: Uint8Array;
  constructor(
    readonly W: number,
    readonly H: number,
  ) {
    this.mask = new Uint8Array(W * H);
  }
  fill(x: number, y: number, w: number, h: number, v = 1): this {
    for (let j = Math.max(0, y); j < Math.min(this.H, y + h); j++)
      for (let i = Math.max(0, x); i < Math.min(this.W, x + w); i++) this.mask[j * this.W + i] = v;
    return this;
  }
  /** 太さ t の枠。(x, y, w, h) は枠の外側 */
  box(x: number, y: number, w: number, h: number, t: number): this {
    return this.fill(x, y, w, t)
      .fill(x, y + h - t, w, t)
      .fill(x, y, t, h)
      .fill(x + w - t, y, t, h);
  }
  segment(p: Partial<SegmentParams> = {}): Segmentation {
    return segmentRegions(this.mask, this.W, this.H, { ...PARAMS, ...p });
  }
}

const at = (s: Segmentation, x: number, y: number) => {
  const i = y * s.width + x;
  expect(s.dist[i]).toBe(0);
  return s.owner[i];
};
const graphOf = (s: Segmentation, group: Record<number, number> = {}, minShared = DEFAULT_MIN_SHARED): RegionGraph =>
  buildRegionGraph({
    count: s.count,
    area: s.area,
    contacts: s.contacts,
    excluded: s.touchesEdge,
    group: Array.from({ length: s.count + 1 }, (_, r) => group[r] ?? 0),
    minSharedBorderPx: minShared,
  });
const adjacent = (g: RegionGraph, a: number, b: number) => [...g.adj[g.nodeOf[a]]].includes(g.nodeOf[b]);
const solve = (g: { adj: ArrayLike<number>[]; area: ArrayLike<number> }, target = 4, seed = 1, more = {}) =>
  colorGraph({ adj: g.adj, area: g.area, target, seed, ...more });

/** 完全グラフなどを辺の一覧から作る */
function graphFromEdges(n: number, edges: [number, number][]): { adj: number[][]; area: number[] } {
  const adj: number[][] = Array.from({ length: n }, () => []);
  for (const [a, b] of edges) {
    adj[a].push(b);
    adj[b].push(a);
  }
  return { adj, area: new Array(n).fill(100) };
}

/** 横に 3 区画 A|B|C と、離れた島 D。線の太さ t */
function stripWithIsle(t: number) {
  const pad = new Pad(260, 100);
  const w = 50;
  for (let k = 0; k < 3; k++) pad.box(10 + k * (w - t), 20, w, 60, t);
  pad.box(200, 30, 40, 40, t);
  const s = pad.segment();
  const mid = (k: number) => 10 + k * (w - t) + 25;
  return { s, A: at(s, mid(0), 50), B: at(s, mid(1), 50), C: at(s, mid(2), 50), D: at(s, 220, 50), sea: at(s, 2, 2) };
}

describe('線画をまたぐ隣接の検出', () => {
  for (const t of [1, 2, 3, 4, 5, 8])
    it(`太さ ${t}px の線で区切られた区画を隣接とみなし、飛び地とは隣接しない`, () => {
      const { s, A, B, C, D, sea } = stripWithIsle(t);
      expect(s.count).toBe(5);
      expect(s.touchesEdge[sea]).toBe(1);
      expect([A, B, C, D].map((r) => s.touchesEdge[r])).toEqual([0, 0, 0, 0]);
      const g = graphOf(s);
      expect(g.n).toBe(4); // 外洋は入らない
      expect(adjacent(g, A, B)).toBe(true);
      expect(adjacent(g, B, C)).toBe(true);
      expect(adjacent(g, A, C)).toBe(false);
      expect(g.adj[g.nodeOf[D]]).toHaveLength(0);
      expect(g.edges).toBe(2);
      // 区画の面積に線は含まれない
      expect(s.area[A]).toBe((50 - 2 * t) * (60 - 2 * t));
    });

  it('広げる上限（24px）より太い線の両側は隣接しない', () => {
    const pad = new Pad(200, 80).box(5, 5, 190, 70, 4).fill(70, 5, 60, 70);
    const g = graphOf(pad.segment());
    expect(g.n).toBe(2);
    expect(g.edges).toBe(0);
  });

  it('4 近傍で分けるので、斜め 1px の線でも領域が漏れない', () => {
    const pad = new Pad(60, 60).box(5, 5, 50, 50, 1);
    for (let i = 5; i < 55; i++) pad.fill(i, i, 1, 1);
    const s = pad.segment();
    expect(s.count).toBe(3);
    expect(graphOf(s).edges).toBe(1);
  });
});

/** 2×2 の格子 */
function fourCorners(t: number) {
  const pad = new Pad(160, 160).box(10, 10, 140, 140, t);
  pad.fill(78, 10, t, 140).fill(10, 78, 140, t);
  const s = pad.segment();
  return { s, TL: at(s, 40, 40), TR: at(s, 120, 40), BL: at(s, 40, 120), BR: at(s, 120, 120) };
}

describe('角で接する 4 区画（フォー・コーナーズ）', () => {
  for (const t of [1, 2, 3, 4, 5, 6, 9, 12])
    it(`太さ ${t}px：斜め向かいは隣接せず、2 色で塗り分けられる`, () => {
      const { s, TL, TR, BL, BR } = fourCorners(t);
      const g = graphOf(s);
      expect(adjacent(g, TL, BR)).toBe(false);
      expect(adjacent(g, TR, BL)).toBe(false);
      expect(g.edges).toBe(4);
      const c = solve(g, 2);
      expect(c.fallback).toBe(false);
      expect(c.used).toBe(2);
      expect(c.colors[g.nodeOf[TL]]).toBe(c.colors[g.nodeOf[BR]]);
      expect(c.colors[g.nodeOf[TR]]).toBe(c.colors[g.nodeOf[BL]]);
    });

  it('どの向き・太さで交わる線でも、斜め向かいの区画は隣接しない', () => {
    const W = 141;
    for (const t of [2, 3, 5, 8])
      for (const deg of [15, 30, 37.5, 45, 52.5, 75]) {
        const th = (deg * Math.PI) / 180;
        const pad = new Pad(W, W);
        for (let y = 0; y < W; y++)
          for (let x = 0; x < W; x++) {
            const u = (x - 70) * Math.cos(th) + (y - 70) * Math.sin(th);
            const v = (y - 70) * Math.cos(th) - (x - 70) * Math.sin(th);
            const r = Math.hypot(u, v);
            if (r >= 60 ? r < 64 : Math.abs(u) <= t / 2 || Math.abs(v) <= t / 2) pad.fill(x, y, 1, 1);
          }
        const s = pad.segment();
        const q = [45, 135, 225, 315].map((d) => {
          const a = th + (d * Math.PI) / 180;
          return at(s, Math.round(70 + 35 * Math.cos(a)), Math.round(70 + 35 * Math.sin(a)));
        });
        const g = graphOf(s);
        expect([adjacent(g, q[0], q[2]), adjacent(g, q[1], q[3])]).toEqual([false, false]);
        expect(q.map((_, k) => adjacent(g, q[k], q[(k + 1) % 4]))).toEqual([true, true, true, true]);
        expect(solve(g, 2).fallback).toBe(false);
      }
  });

  it('グループの中の「角で接しただけ」を足し合わせて隣とみなさない', () => {
    const base = { count: 4, area: [0, 9, 9, 9, 9], excluded: [0, 0, 0, 0, 0], minSharedBorderPx: 3 };
    const contacts = [1, 3, 2, 2, 3, 2, 1, 4, 5];
    const g = buildRegionGraph({ ...base, contacts, group: [0, 1, 1, 0, 0] });
    expect(g.n).toBe(3);
    expect(g.edges).toBe(1);
  });
});

describe('4 色の自動配色と、色を増やす処理', () => {
  it('中心 1 ＋ 奇数の輪（車輪グラフ）は 4 色ちょうどで塗れる', () => {
    for (const ring of [3, 5, 7, 9]) {
      const edges: [number, number][] = [];
      for (let i = 0; i < ring; i++) edges.push([0, i + 1], [i + 1, ((i + 1) % ring) + 1]);
      const g = graphFromEdges(ring + 1, edges);
      for (let seed = 0; seed < 10; seed++) {
        const c = solve(g, 4, seed);
        expect(countConflicts(g.adj, c.colors)).toBe(0);
        expect([c.k, c.used, c.fallback]).toEqual([4, 4, false]);
      }
      expect(solve(g, 3).fallback).toBe(true);
    }
  });

  it('飛び地のグループ化で 5 区画が互いに接する（K5）と、自動で 5 色になり衝突しない', () => {
    // 中心の区画を上・右・下・左の 4 区画が囲む。下の中に「上」の飛び地、左の中に「右」の飛び地を置く
    const t = 3;
    const pad = new Pad(300, 240).box(20, 20, 200, 200, t).box(90, 90, 60, 60, t);
    pad.fill(90, 20, t, 72).fill(147, 90, 73, t).fill(147, 148, t, 72).fill(20, 147, 72, t);
    pad.box(60, 175, 24, 24, t).box(35, 60, 24, 24, t);
    const s = pad.segment();
    const [top, right, bottom, left, mid] = [at(s, 150, 50), at(s, 190, 150), at(s, 110, 200), at(s, 70, 110), at(s, 120, 120)];
    const [exTop, exRight] = [at(s, 72, 187), at(s, 47, 72)];
    expect(new Set([top, right, bottom, left, mid, exTop, exRight]).size).toBe(7);

    const plain = graphOf(s);
    expect(plain.n).toBe(7);
    expect(adjacent(plain, top, bottom) || adjacent(plain, left, right)).toBe(false);
    expect(solve(plain)).toMatchObject({ k: 4, fallback: false });

    const g = graphOf(s, { [top]: 1, [exTop]: 1, [right]: 2, [exRight]: 2 });
    expect([g.n, g.edges]).toEqual([5, 10]); // K5
    expect(g.nodeOf[top]).toBe(g.nodeOf[exTop]); // グループは同じ点 = 同じ色
    for (let seed = 0; seed < 5; seed++) {
      const c = solve(g, 4, seed);
      expect([c.k, c.used, c.fallback]).toEqual([5, 5, true]);
      expect(countConflicts(g.adj, c.colors)).toBe(0);
    }
    expect(solve(g, 5).fallback).toBe(false);
  });

  it('大きな平面グラフの中に K5・K6 があっても、止まらずに必要な分だけ色を増やす', () => {
    const seg = segmentRegions(...maskOf(sampleBlankMap(700, 520, 90, 3)), PARAMS);
    const g = graphOf(seg);
    for (const size of [5, 6]) {
      const adj = g.adj.map((a) => new Set(a));
      for (let i = 0; i < size; i++)
        for (let j = 0; j < size; j++)
          if (i !== j) {
            adj[i * 7].add(j * 7);
            adj[j * 7].add(i * 7);
          }
      const list = adj.map((a) => [...a]);
      const c = solve({ adj: list, area: g.area }, 4);
      expect(c.k).toBe(size);
      expect(c.fallback).toBe(true);
      expect(countConflicts(list, c.colors)).toBe(0);
    }
  });

  it('2,000 区画の三角形だらけの平面グラフ（市区町村の規模）も、どの seed でも 4 色で塗り切る', () => {
    const side = 45;
    const rng = makeRng(5);
    const edges: [number, number][] = [];
    for (let y = 0; y < side; y++)
      for (let x = 0; x < side; x++) {
        const i = y * side + x;
        if (x + 1 < side) edges.push([i, i + 1]);
        if (y + 1 < side) edges.push([i, i + side]);
        if (x + 1 < side && y + 1 < side) edges.push(rng() < 0.5 ? [i, i + side + 1] : [i + 1, i + side]);
      }
    const g = graphFromEdges(side * side, edges);
    for (let seed = 1; seed <= 8; seed++) {
      const c = solve(g, 4, seed);
      expect([c.k, countConflicts(g.adj, c.colors)]).toEqual([4, 0]);
    }
  });

  it('架空の白地図（区画 48〜600）を、どの seed でも 4 色・衝突なし・面積の偏りなしで塗る', () => {
    for (const [w, h, sites] of [
      [900, 650, 48],
      [1400, 1000, 600],
    ]) {
      const seg = segmentRegions(...maskOf(sampleBlankMap(w, h, sites, 11)), PARAMS);
      const g = graphOf(seg);
      expect(g.n).toBeGreaterThan(sites * 0.9);
      const total = g.area.reduce((a, b) => a + b, 0);
      const seen = new Set<string>();
      for (let seed = 1; seed <= 5; seed++) {
        const c = solve(g, 4, seed);
        expect([c.k, c.fallback]).toEqual([4, false]);
        expect(countConflicts(g.adj, c.colors)).toBe(0);
        const load = [0, 0, 0, 0];
        c.colors.forEach((k, v) => (load[k] += g.area[v]));
        for (const l of load) expect(Math.abs(l / total - 0.25)).toBeLessThan(0.04);
        seen.add(c.colors.join());
      }
      expect(seen.size).toBe(5); // 別パターンになる
      expect(solve(g, 4, 3).colors).toEqual(solve(g, 4, 3).colors); // 同じ seed なら同じ結果
    }
  }, 20_000); // 遅い CI でも時間切れにならないように

  it('色のピン留めを守り、ほかの区画はできるだけそのまま残す', () => {
    const seg = segmentRegions(...maskOf(sampleBlankMap(900, 650, 48, 5)), PARAMS);
    const g = graphOf(seg);
    const before = solve(g, 4, 2);
    for (const v of [0, 9, 20, 33]) {
      const pins = new Int32Array(g.n).fill(-1);
      pins[v] = (before.colors[v] + 1) % 4;
      const after = solve(g, 4, 2, { pins, keep: before.colors });
      expect(after.colors[v]).toBe(pins[v]);
      expect(after.k).toBe(4);
      expect(countConflicts(g.adj, after.colors)).toBe(0);
      const changed = [...after.colors].filter((c, i) => c !== before.colors[i]).length;
      expect(changed).toBeLessThan(g.n / 2);
      const full = solve(g, 4, 9, { pins });
      expect(full.colors[v]).toBe(pins[v]);
      expect(countConflicts(g.adj, full.colors)).toBe(0);
    }
  });

  it('隣どうしを同じ色に固定したら、その組だけを矛盾として返し、残りは塗り切る', () => {
    const g = graphFromEdges(4, [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 0],
    ]);
    const c = solve(g, 4, 1, { pins: [1, 1, -1, -1] });
    expect(c.pinConflicts).toEqual([[0, 1]]);
    expect(countConflicts(g.adj, c.colors)).toBe(1);
  });

  it('区画がないときも終わる', () => {
    expect(solve({ adj: [], area: [] }).colors).toHaveLength(0);
  });
});

function maskOf(img: Rgba): [Uint8Array, number, number] {
  return [buildLineMask(img, 'alpha', DEFAULT_THRESHOLD.alpha), img.width, img.height];
}

const RED = 0xff0000;
const BLUE = 0x0000ff;

/** 塗り出力の 1 行を、色の記号（R/B/.）の文字列にする */
function fillRow(s: Segmentation, colors: ArrayLike<number>, spread: number, y: number, x0: number, x1: number): string {
  const out = new Uint8Array(s.width * 4);
  renderFillRows(s, { colors, spread }, y, 1, out);
  let t = '';
  for (let x = x0; x < x1; x++) {
    const o = x * 4;
    t += out[o + 3] === 0 ? '.' : out[o] === 255 ? 'R' : 'B';
    if (out[o + 3] !== 0) expect(out[o + 3]).toBe(255);
  }
  return t;
}

describe('領域拡張（線の下への塗り太らせ）', () => {
  const twoRooms = (t: number) => {
    const pad = new Pad(80, 40).box(5, 5, 70, 30, t).fill(38, 5, t, 30);
    const s = pad.segment();
    const colors = new Int32Array(s.count + 1).fill(-1);
    colors[at(s, 20, 20)] = RED;
    colors[at(s, 60, 20)] = BLUE;
    return { s, colors };
  };

  it('線の両側から指定した px だけ入り、線の中心を越えない', () => {
    const { s, colors } = twoRooms(5);
    expect(fillRow(s, colors, 0, 20, 36, 45)).toBe('RR.....BB');
    expect(fillRow(s, colors, 1, 20, 36, 45)).toBe('RRR...BBB');
    expect(fillRow(s, colors, 2, 20, 36, 45)).toBe('RRRR.BBBB');
    // 3px でも中心の 1 画素を片方が取るだけで、相手の側には入らない
    expect(fillRow(s, colors, 3, 20, 36, 45)).toBe('RRRRRBBBB');
    const even = twoRooms(4);
    expect(fillRow(even.s, even.colors, 3, 20, 36, 44)).toBe('RRRRBBBB');
  });

  it('太らせても、隣の区画の中の画素は 1 つも塗らない（線画全体で確認）', () => {
    const [mask, W, H] = maskOf(sampleBlankMap(900, 650, 48, 4));
    const s = segmentRegions(mask, W, H, PARAMS);
    const colors = Int32Array.from({ length: s.count + 1 }, (_, r) => (r && !s.touchesEdge[r] ? r : -1));
    const thin = new Uint8Array(W * H * 4);
    const fat = new Uint8Array(W * H * 4);
    renderFillRows(s, { colors, spread: 0 }, 0, H, thin);
    renderFillRows(s, { colors, spread: 3 }, 0, H, fat);
    let grown = 0;
    let wrong = 0;
    for (let i = 0; i < W * H; i++) {
      const a = thin[i * 4 + 3];
      const b = fat[i * 4 + 3];
      if (!mask[i]) {
        // 線以外の画素は、太らせる前と完全に同じ（海にも、隣の区画にも出ない）
        if (a !== b || thin[i * 4 + 2] !== fat[i * 4 + 2] || thin[i * 4 + 1] !== fat[i * 4 + 1]) wrong++;
      } else if (b && !a) grown++;
    }
    expect(wrong).toBe(0);
    expect(grown).toBeGreaterThan(1000);
  });

  it('海岸線でも線の中心で止まる（海側の縁に色が出ない）', () => {
    const { s, colors } = twoRooms(5);
    // 外枠の左の線は x = 5〜9。3px 太らせても x = 5・6 は塗らない
    expect(fillRow(s, colors, 3, 20, 3, 12)).toMatch(/^\.{4,5}R+$/);
  });

  it('線の交点の極小のすき間は区画にせず、隣の色で埋める', () => {
    const pad = new Pad(80, 40).box(5, 5, 70, 30, 7).fill(36, 5, 7, 30).fill(38, 18, 3, 3, 0);
    const s = pad.segment();
    expect(s.specks).toBe(1);
    expect(s.count).toBe(3);
    const colors = new Int32Array(s.count + 1).fill(RED);
    colors[at(s, 1, 1)] = -1;
    expect(fillRow(s, colors, 1, 19, 37, 42)).toBe('.RRR.');
    expect(pad.segment({ minArea: 1 }).count).toBe(4);
  });
});

describe('線画の前処理', () => {
  const image = (px: [number, number, number, number][]): Rgba => ({ width: px.length, height: 1, data: Uint8Array.from(px.flat()) });

  it('透過画素があれば透過線画、なければ白背景。内側が白塗りの透過 PNG は白背景として扱う', () => {
    const clear: [number, number, number, number] = [0, 0, 0, 0];
    const black: [number, number, number, number] = [0, 0, 0, 255];
    const white: [number, number, number, number] = [255, 255, 255, 255];
    expect(guessLineKind(image([clear, black, clear, clear]))).toEqual({ kind: 'alpha', hasAlpha: true });
    expect(guessLineKind(image([white, black, white, white]))).toEqual({ kind: 'luma', hasAlpha: false });
    expect(guessLineKind(image([clear, black, white, white, white]))).toEqual({ kind: 'luma', hasAlpha: true });
  });

  it('しきい値：α 以上・輝度以下が線になる', () => {
    const img = image([
      [0, 0, 0, 79],
      [0, 0, 0, 80],
      [0, 0, 0, 0],
    ]);
    expect([...buildLineMask(img, 'alpha', 80)]).toEqual([0, 1, 0]);
    expect([...buildLineMask(img, 'alpha', 0)]).toEqual([1, 1, 0]);
    const gray = image([
      [100, 100, 100, 255],
      [101, 101, 101, 255],
      [0, 0, 0, 0],
    ]);
    expect([...buildLineMask(gray, 'luma', 100.5)]).toEqual([1, 0, 0]);
  });

  it('膨張は正方形で、総当たりと一致する', () => {
    const W = 31;
    const H = 23;
    const rng = makeRng(3);
    const m = Uint8Array.from({ length: W * H }, () => (rng() < 0.04 ? 1 : 0));
    for (const r of [1, 2, 3]) {
      const want = new Uint8Array(W * H);
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++)
          if (m[y * W + x])
            for (let j = Math.max(0, y - r); j <= Math.min(H - 1, y + r); j++)
              for (let i = Math.max(0, x - r); i <= Math.min(W - 1, x + r); i++) want[j * W + i] = 1;
      expect(dilateMask(m, W, H, r)).toEqual(want);
    }
  });

  it('隙間閉じ：途切れた線から漏れず、塗りは元の線ぎわまで戻る', () => {
    const pad = new Pad(120, 70).box(10, 10, 100, 50, 3).fill(58, 10, 3, 50).fill(58, 30, 3, 4, 0);
    expect(pad.segment().count).toBe(2); // 4px の途切れで左右がつながり、外洋と合わせて 2 つ
    const s = pad.segment({ closeGap: 2 });
    expect(s.count).toBe(3);
    const [L, R] = [at(s, 30, 40), at(s, 90, 40)];
    expect(L).not.toBe(R);
    expect(adjacent(graphOf(s), L, R)).toBe(true);
    // 線以外の画素はすべてどれかの区画に入り、面積は元の白い部分と一致する
    let blank = 0;
    let lost = 0;
    for (let i = 0; i < pad.mask.length; i++) {
      if (pad.mask[i]) continue;
      blank++;
      if (s.dist[i] !== 0) lost++;
    }
    expect(lost).toBe(0);
    expect(s.area.reduce((a, b) => a + b, 0)).toBe(blank);
  });

  it('隙間閉じで線に埋もれる小さな区画も消えない', () => {
    const pad = new Pad(80, 60).box(10, 10, 60, 40, 2).box(30, 20, 9, 9, 2);
    const s = pad.segment({ closeGap: 3 });
    expect(s.count).toBe(3);
    expect(s.area[at(s, 34, 24)]).toBe(25);
  });

  it('どの区画からも 24px より遠い黒い面は、どの色にもならない', () => {
    const pad = new Pad(120, 120).fill(20, 20, 80, 80);
    const s = pad.segment();
    expect(s.dist[60 * 120 + 60]).toBe(UNREACHED);
    expect(s.owner[60 * 120 + 60]).toBe(0);
  });
});

describe('調整の引き継ぎ・書き出し', () => {
  it('しきい値を変えて抽出し直しても、除外・グループ・ピン留めが同じ場所の区画に残る', () => {
    const img = sampleBlankMap(700, 520, 30, 2);
    const seg = (t: number, closeGap: number) =>
      segmentRegions(buildLineMask(img, 'alpha', t), img.width, img.height, { closeGap, minArea: 16 });
    const a = seg(80, 0);
    const b = seg(200, 1);
    const edits = { exclude: new Map([[5, true]]), group: new Map([[7, 1], [8, 1], [9, 2]]), pin: new Map([[12, 3]]) }; // prettier-ignore
    const moved = remapEdits(edits, a, b);
    const same = (r: number, t: number) => b.owner[a.anchorY[r] * a.width + a.anchorX[r]] === t;
    expect(moved.exclude.size).toBe(1);
    expect(same(5, [...moved.exclude.keys()][0])).toBe(true);
    expect(same(12, [...moved.pin.keys()][0])).toBe(true);
    expect([...moved.group.values()]).toEqual([1, 1]); // 1 つだけのグループはなくす
    expect(remapEdits(NO_EDITS, a, b)).toBe(NO_EDITS);
    for (let r = 1; r <= a.count; r++) expect(a.owner[a.anchorY[r] * a.width + a.anchorX[r]]).toBe(r);
  });

  it('線画＋塗りの合成：透過線画は上に重ね、白背景の線画は乗算にする', () => {
    const seg = { width: 4, owner: Uint16Array.of(1, 1, 2, 2), dist: Uint8Array.of(0, 1, 1, 0) };
    const spec = { colors: [-1, 0xff8040, -1], spread: 1 };
    const out = new Uint8Array(16);
    const alpha: Rgba = { width: 4, height: 1, data: Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 128, 0, 0, 0, 255, 0, 0, 0, 0) };
    renderCompositeRows(seg, alpha, 'alpha', spec, false, 0, 1, out);
    expect([...out]).toEqual([255, 128, 64, 255, 127, 64, 32, 255, 0, 0, 0, 255, 0, 0, 0, 0]);
    renderCompositeRows(seg, alpha, 'alpha', spec, true, 0, 1, out);
    expect([...out.subarray(12)]).toEqual([255, 255, 255, 255]);
    const luma: Rgba = {
      width: 4,
      height: 1,
      data: Uint8Array.of(255, 255, 255, 255, 128, 128, 128, 255, 0, 0, 0, 255, 255, 255, 255, 255),
    };
    renderCompositeRows(seg, luma, 'luma', spec, false, 0, 1, out);
    expect([...out]).toEqual([255, 128, 64, 255, 128, 64, 32, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
  });

  it('色見本：テーマは 8 色、足りない分は自動で作る。区画別の色はすべて違う', () => {
    for (const t of PALETTE_THEMES) {
      const list = Array.from({ length: 14 }, (_, i) => slotColor(t, undefined, i));
      for (const c of list) expect(c).toMatch(/^#[0-9A-F]{6}$/);
      expect(new Set(list).size).toBe(14);
    }
    expect(slotColor(PALETTE_THEMES[0], { 1: '#123456' }, 1)).toBe('#123456');
    expect(new Set(uniqueColors(5000)).size).toBe(5000);
  });

  it('元の PNG の解像度（pHYs）を書き出しに引き継ぐ', () => {
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    const ihdr = [0, 0, 0, 13, 73, 72, 68, 82, ...new Array(17).fill(1)];
    const phys = [0, 0, 0, 9, 112, 72, 89, 115, 0, 0, 0x36, 0xee, 0, 0, 0x36, 0xee, 1, 9, 9, 9, 9];
    const idat = [0, 0, 0, 0, 73, 68, 65, 84, 0, 0, 0, 0];
    expect(readPhysChunk(Uint8Array.from([...sig, ...ihdr, ...idat]))).toBeNull();
    const chunk = readPhysChunk(Uint8Array.from([...sig, ...ihdr, ...phys, ...idat]))!;
    expect([...chunk]).toEqual(phys);
    expect([...withPhysChunk(Uint8Array.from([...sig, ...ihdr, ...idat]), chunk)]).toEqual([...sig, ...ihdr, ...phys, ...idat]);
  });
});
