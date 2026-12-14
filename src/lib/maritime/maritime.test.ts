import { describe, expect, it } from 'vitest';
import { labelWaterBodies, type WaterLabels } from '../coast/water';
import { pixelRowAreaTable } from '../geo/area';
import type { ColorRole } from '../model';
import { buildColorRuns, type ColorRuns } from '../raster/runs';
import {
  computeMaritime,
  KEY_EXCLUDED,
  KEY_LAND,
  KEY_NONE,
  KEY_WATER,
  MODE_MEDIAN,
  MODE_OFF,
  MODE_STANDARD,
  type MaritimeOutput,
  type MaritimeParams,
} from './compute';
import { buildMaritimeLayer } from './layerImage';
import { NM_KM, ownerOf, ZONE_CONTIGUOUS, ZONE_EEZ, zoneOf, ZONE_TERRITORIAL } from './zones';

const SEA = 0x2060a0;
const LAKE = 0x3070b0;
const EXC = 0x888888;
const CA = 0xcc3333;
const CB = 0x33cc33;
const CC = 0x3333cc;
const CD = 0xcccc33;

/** 色の関数から画像（色ラン表現）を作る */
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
const OWNER = new Map<number, number>([
  [CA, 1],
  [CB, 2],
  [CC, 3],
  [CD, 4],
]);

interface Setup {
  runs: ColorRuns;
  labels: WaterLabels;
}

function setup(runs: ColorRuns): Setup {
  return { runs, labels: labelWaterBodies(runs, roleOf) };
}

function run(
  s: Setup,
  modeOf: (bodyId: number, labels: WaterLabels) => number,
  params: Partial<MaritimeParams> & { radiusKm: number },
): MaritimeOutput {
  const bodyMode = new Uint8Array(s.labels.bodies.length);
  for (const b of s.labels.bodies) bodyMode[b.id] = modeOf(b.id, s.labels);
  return computeMaritime(
    {
      runs: s.runs,
      runComp: s.labels.runComp,
      bodies: s.labels.bodies,
      bodyMode,
      classOf: (k) => (k < 0 ? KEY_NONE : roleOf(k) === 'land' ? KEY_LAND : roleOf(k) === 'excluded' ? KEY_EXCLUDED : KEY_WATER),
      ownerOf: (k) => OWNER.get(k) ?? 0,
    },
    {
      territorialKm: 12 * NM_KM,
      contiguousKm: 24 * NM_KM,
      eezKm: 200 * NM_KM,
      scale: 1,
      ...params,
    },
  );
}

const cell = (o: MaritimeOutput, x: number, y: number) => o.data[y * o.gridW + (((x % o.gridW) + o.gridW) % o.gridW)];

/** 画素中心どうしの大円距離（中心角） */
function angle(W: number, H: number, x1: number, y1: number, x2: number, y2: number): number {
  const p1 = Math.PI / 2 - ((y1 + 0.5) / H) * Math.PI;
  const p2 = Math.PI / 2 - ((y2 + 0.5) / H) * Math.PI;
  const dl = ((x2 - x1) / W) * 2 * Math.PI;
  const c = Math.sin(p1) * Math.sin(p2) + Math.cos(p1) * Math.cos(p2) * Math.cos(dl);
  return Math.acos(Math.min(1, Math.max(-1, c)));
}

describe('領海・EEZ の球面計算', () => {
  it('1 点の島：赤道と北緯 60° で 12 nm / 200 nm の東西・南北の幅が理論値 ±1px', () => {
    const W = 3600;
    const H = 1800;
    const R = 1274.2; // 1px ≈ 2.22 km（12 nm ≈ 10px、200 nm ≈ 167px ≈ 16.7°。北緯 60° から北へも極を越えない）
    for (const sy of [899, 299]) {
      const sx = 1800;
      const s = setup(image(W, H, (x, y) => (x === sx && y === sy ? CA : SEA)));
      const o = run(s, (id, l) => (l.bodies[id].defaultKind === 'sea' ? MODE_STANDARD : MODE_OFF), { radiusKm: R });
      expect(o.seedCount).toBe(1);
      for (const [nm, ok] of [
        [12, (v: number) => zoneOf(v) === ZONE_TERRITORIAL],
        [200, (v: number) => zoneOf(v) !== 0],
      ] as const) {
        const theta = (nm * NM_KM) / R;
        // 理論値：同じ緯度で大円距離 ≤ θ の最大の列差、同じ経度で ≤ θ の最大の行差
        let kx = 0;
        while (angle(W, H, sx, sy, sx + kx + 1, sy) <= theta) kx++;
        const ky = Math.floor(theta / (Math.PI / H));
        const extent = (dx: number, dy: number) => {
          let k = 0;
          while (k < 2000 && ok(cell(o, sx + dx * (k + 1), sy + dy * (k + 1)))) k++;
          return k;
        };
        for (const [dx, dy, theory] of [
          [1, 0, kx],
          [-1, 0, kx],
          [0, 1, ky],
          [0, -1, ky],
        ] as const) {
          expect(Math.abs(extent(dx, dy) - theory), `${nm} nm, 行 ${sy}, 方向 (${dx},${dy})`).toBeLessThanOrEqual(1);
        }
        if (sy === 299 && nm === 200) expect(kx).toBeGreaterThan(ky * 1.9); // 北緯 60° では東西に約 2 倍
      }
      // 所属国はすべて A
      expect(ownerOf(cell(o, sx + 5, sy))).toBe(1);
    }
  });

  it('向かい合う 2 国：中間線は正確に等距離で、面積は左右対称', () => {
    const W = 720;
    const H = 360;
    const s = setup(image(W, H, (x, y) => (y >= 100 && y < 260 ? (x >= 300 && x < 340 ? CA : x >= 380 && x < 420 ? CB : SEA) : SEA)));
    const o = run(s, () => MODE_MEDIAN, { radiusKm: 6371 });
    // 中央の行：x ≤ 359 は A、x ≥ 360 は B（両岸 339 と 380 の中点 359.5）
    for (let x = 340; x < 380; x++) expect(ownerOf(cell(o, x, 180)), `x=${x}`).toBe(x <= 359 ? 1 : 2);
    // 総当たりの最近傍と一致する（海峡部）
    const coast = (k: number) => {
      const pts: [number, number][] = [];
      const x0 = k === CA ? 300 : 380;
      for (let y = 100; y < 260; y++)
        for (let x = x0; x < x0 + 40; x++) if (y === 100 || y === 259 || x === x0 || x === x0 + 39) pts.push([x, y]);
      return pts;
    };
    const ca = coast(CA);
    const cb = coast(CB);
    for (let y = 110; y < 255; y += 12) {
      for (let x = 341; x < 379; x++) {
        const da = Math.min(...ca.map(([px, py]) => angle(W, H, x, y, px, py)));
        const db = Math.min(...cb.map(([px, py]) => angle(W, H, x, y, px, py)));
        if (Math.abs(da - db) < 1e-12) continue;
        expect(ownerOf(cell(o, x, y)), `(${x},${y})`).toBe(da < db ? 1 : 2);
      }
    }
    const ia = Array.from(o.owners).indexOf(1);
    const ib = Array.from(o.owners).indexOf(2);
    const area = (i: number) => o.ownerAreas[i * 3] + o.ownerAreas[i * 3 + 1] + o.ownerAreas[i * 3 + 2];
    expect(Math.abs(area(ia) - area(ib)) / area(ia)).toBeLessThan(1e-9);
    expect(o.highSeasArea).toBe(0);
  });

  it('透過レイヤー画像：陸は透明、国境の海は中間線、外縁は暗い線', () => {
    const W = 720;
    const H = 360;
    const s = setup(image(W, H, (x, y) => (y >= 100 && y < 260 ? (x >= 300 && x < 340 ? CA : x >= 380 && x < 420 ? CB : SEA) : SEA)));
    const bodyMode = new Uint8Array(s.labels.bodies.length).fill(MODE_STANDARD);
    const o = run(s, () => MODE_STANDARD, { radiusKm: 637.1 });
    const palette = new Int32Array(5);
    palette[1] = CA;
    palette[2] = CB;
    const style = { territorial: true, contiguous: true, eez: true, median: true, opacity: 1, onlyOwner: null, medianColor: 0x111111 };
    const img = buildMaritimeLayer(
      { runs: s.runs, runComp: s.labels.runComp, bodyMode, grid: o, palette, owners: o.owners },
      style,
      'native',
    );
    expect(img.kind).toBe('indexed');
    if (img.kind !== 'indexed') return;
    const at = (x: number, y: number) => img.palette[img.data[y * W + x]];
    expect(at(320, 180)[3]).toBe(0); // 陸
    expect(at(359, 180).slice(0, 3)).toEqual([0x11, 0x11, 0x11]); // 中間線
    expect(at(360, 180).slice(0, 3)).toEqual([0x11, 0x11, 0x11]);
    expect(at(350, 180).slice(0, 3)).toEqual([(CA >> 16) & 255, (CA >> 8) & 255, CA & 255]); // A の塗り
    // 領海の外縁（西岸から西へ領海が終わる最後の画素）は暗い線、その外側は接続水域の塗り
    let ex = 299;
    while (zoneOf(cell(o, ex - 1, 180)) === ZONE_TERRITORIAL) ex--;
    expect(299 - ex).toBe(2); // 12 nm ≈ 4.0px（中心間 3px まで）
    expect(at(ex - 1, 180)[3]).toBe(Math.round(0.42 * 255));
    const edge = at(ex, 180);
    expect(edge[3]).toBeGreaterThan(200);
    expect(edge[0]).toBeLessThan((CA >> 16) & 255);
    // 計算グリッドの大きさでも作れる
    const small = buildMaritimeLayer(
      { runs: s.runs, runComp: s.labels.runComp, bodyMode, grid: o, palette, owners: o.owners },
      style,
      'grid',
    );
    expect(small.width).toBe(o.gridW);
  });

  it('日付変更線：±180° をまたぐ島の海域が途切れない', () => {
    const W = 720;
    const H = 360;
    const R = 637.1; // 1px ≈ 3 nm
    const island = (x: number, y: number) => (x >= 718 || x <= 1) && y >= 178 && y < 182;
    const s = setup(image(W, H, (x, y) => (island(x, y) ? CA : SEA)));
    const o = run(s, () => MODE_STANDARD, { radiusKm: R });
    // 中央の行で東西に同じ幅
    const east = () => {
      let k = 0;
      while (zoneOf(cell(o, 2 + k, 180)) === ZONE_TERRITORIAL) k++;
      return k;
    };
    const west = () => {
      let k = 0;
      while (zoneOf(cell(o, 717 - k, 180)) === ZONE_TERRITORIAL) k++;
      return k;
    };
    expect(east()).toBeGreaterThanOrEqual(3);
    expect(east()).toBe(west());
    // 継ぎ目の上下も領海、少し離れると両側とも EEZ（同じ国）
    for (const x of [718, 719, 0, 1]) {
      expect(zoneOf(cell(o, x, 177))).toBe(ZONE_TERRITORIAL);
      expect(zoneOf(cell(o, x, 182))).toBe(ZONE_TERRITORIAL);
      expect(zoneOf(cell(o, x, 150))).toBe(ZONE_EEZ);
      expect(ownerOf(cell(o, x, 150))).toBe(1);
    }
    expect(zoneOf(cell(o, 30, 180))).toBe(ZONE_EEZ);
    expect(zoneOf(cell(o, 689, 180))).toBe(ZONE_EEZ);
  });

  describe('湖 A・B', () => {
    const W = 720;
    const H = 360;
    const R = 637.1; // 1px ≈ 3 nm、200 nm ≈ 67px
    const inA = (x: number, y: number) => x >= 290 && x < 430 && y >= 100 && y < 260;
    const inB = (x: number, y: number) => x >= 440 && x < 520 && y >= 140 && y < 220;
    const s = setup(image(W, H, (x, y) => (inA(x, y) || inB(x, y) ? LAKE : x < 360 ? CA : CB)));
    const bodyAt = (x: number, y: number) => {
      const rs = s.runs.rowStart;
      for (let r = rs[y]; r < rs[y + 1]; r++) {
        const x1 = r + 1 < rs[y + 1] ? s.runs.x[r + 1] : W;
        if (s.runs.x[r] <= x && x < x1) return s.labels.runComp[r];
      }
      return -1;
    };
    const A = bodyAt(300, 180);
    const B = bodyAt(450, 180);

    it('A だけ ON：A の中だけに海域ができ、B には一切できない（中央は公海）', () => {
      expect(A).toBeGreaterThanOrEqual(0);
      expect(B).not.toBe(A);
      const o = run(s, (id) => (id === A ? MODE_STANDARD : MODE_OFF), { radiusKm: R });
      let inBClaimed = 0;
      for (let y = 140; y < 220; y++) for (let x = 440; x < 520; x++) if (o.data[y * W + x] !== 0) inBClaimed++;
      expect(inBClaimed).toBe(0);
      expect(zoneOf(cell(o, 291, 180))).toBe(ZONE_TERRITORIAL);
      expect(zoneOf(cell(o, 359, 180))).toBe(0); // 岸から 70px ≈ 210 nm
      expect(o.highSeasArea).toBeGreaterThan(0);
    });

    it('A を全面中間線分割：200 nm を超える中央も含めて完全に分割される', () => {
      const o = run(s, (id) => (id === A ? MODE_MEDIAN : MODE_OFF), { radiusKm: R });
      let unclaimed = 0;
      for (let y = 100; y < 260; y++) for (let x = 290; x < 430; x++) if (zoneOf(o.data[y * W + x]) === 0) unclaimed++;
      expect(unclaimed).toBe(0);
      expect(o.highSeasArea).toBe(0);
      for (let x = 340; x < 380; x++) expect(ownerOf(cell(o, x, 180)), `x=${x}`).toBe(x <= 359 ? 1 : 2);
      expect(zoneOf(cell(o, 359, 180))).toBe(ZONE_EEZ);
    });

    it('細い地峡を越えて隣の湖へ浸透しない', () => {
      // 2px の地峡（x=359 が A 国、x=360 が B 国）で隔てた湖 P・Q。どちらも ON
      const inP = (x: number, y: number) => x >= 300 && x < 359 && y >= 150 && y < 210;
      const inQ = (x: number, y: number) => x >= 361 && x < 420 && y >= 150 && y < 210;
      const s2 = setup(image(W, H, (x, y) => (inP(x, y) || inQ(x, y) ? LAKE : x < 360 ? CA : CB)));
      const o = run(s2, () => MODE_STANDARD, { radiusKm: R });
      let pWrong = 0;
      let qWrong = 0;
      let qClaimed = 0;
      for (let y = 150; y < 210; y++) {
        for (let x = 300; x < 420; x++) {
          const v = o.data[y * W + x];
          if (inP(x, y) && ownerOf(v) !== 1) pWrong++;
          if (inQ(x, y)) {
            if (ownerOf(v) !== 2) qWrong++;
            if (zoneOf(v) !== 0) qClaimed++;
          }
        }
      }
      expect(pWrong).toBe(0);
      expect(qWrong).toBe(0);
      expect(qClaimed).toBe(59 * 60);
    });
  });

  it('しきい値未満の岩：12 nm の領海はあるが EEZ はない', () => {
    const W = 720;
    const H = 360;
    const R = 637.1; // 1px ≈ 3 nm
    const s = setup(image(W, H, (x, y) => (x === 400 && y === 180 ? CC : x >= 100 && x < 200 && y >= 100 && y < 260 ? CA : SEA)));
    const withRock = run(s, () => MODE_STANDARD, { radiusKm: R, rockMinPixels: 2 });
    expect(withRock.rockIslands).toBe(1);
    expect(withRock.rockSeedCount).toBe(1);
    expect(zoneOf(cell(withRock, 402, 180))).toBe(ZONE_TERRITORIAL);
    expect(ownerOf(cell(withRock, 402, 180))).toBe(3);
    expect(withRock.data[180 * W + 410]).toBe(0); // 30 nm 先は公海（大陸から遠い）
    let rockEez = 0;
    for (let i = 0; i < withRock.data.length; i++)
      if (ownerOf(withRock.data[i]) === 3 && zoneOf(withRock.data[i]) !== ZONE_TERRITORIAL) rockEez++;
    expect(rockEez).toBe(0);
    // 大陸の EEZ はそのまま
    expect(zoneOf(cell(withRock, 230, 180))).toBe(ZONE_EEZ);
    // 除外しなければ岩にも EEZ と接続水域がある
    const plain = run(s, () => MODE_STANDARD, { radiusKm: R });
    expect(zoneOf(cell(plain, 406, 180))).toBe(ZONE_CONTIGUOUS);
    expect(zoneOf(cell(plain, 410, 180))).toBe(ZONE_EEZ);
    expect(ownerOf(cell(plain, 410, 180))).toBe(3);
  });

  describe('面積の保存と縮小グリッド', () => {
    const W = 400;
    const H = 200;
    const f = (x: number, y: number) => {
      const v = Math.sin(x * 0.07) + Math.cos(y * 0.11) + Math.sin((x + y) * 0.05) + 0.6 * Math.sin(x * 0.23 + y * 0.17);
      if (v > 1.2 && v < 1.3) return EXC;
      if (v <= 0.3) return SEA;
      return x < 200 ? (y < 100 ? CA : CB) : y < 100 ? CC : CD;
    };
    const s = setup(image(W, H, f));
    const modeOf = (id: number) => (id === 0 ? MODE_STANDARD : id % 3 === 1 ? MODE_MEDIAN : id % 3 === 2 ? MODE_STANDARD : MODE_OFF);
    const R = 637.1;

    it('領海 + 接続水域 + EEZ + 公海 = ON の水塊の厳密な面積', () => {
      expect(s.labels.bodies.length).toBeGreaterThan(3);
      const rowArea = pixelRowAreaTable(W, H, 1);
      let exact = 0;
      const { rowStart: rs, x: xs } = s.runs;
      for (let y = 0; y < H; y++) {
        for (let r = rs[y]; r < rs[y + 1]; r++) {
          const b = s.labels.runComp[r];
          if (b < 0 || modeOf(b) === MODE_OFF) continue;
          exact += ((r + 1 < rs[y + 1] ? xs[r + 1] : W) - xs[r]) * rowArea[y];
        }
      }
      for (const scale of [1, 2, 3]) {
        const o = run(s, modeOf, { radiusKm: R, scale });
        let zones = 0;
        for (const a of o.ownerAreas) zones += a;
        expect(Math.abs(o.totalArea - exact) / exact, `scale ${scale}`).toBeLessThan(1e-12);
        expect(Math.abs(zones + o.highSeasArea - exact) / exact, `scale ${scale}`).toBeLessThan(1e-12);
        expect(o.owners.length).toBeGreaterThan(1);
      }
    });

    it('緯度バンドに分けても結果は同じ', () => {
      const whole = run(s, modeOf, { radiusKm: R });
      const banded = run(s, modeOf, { radiusKm: R, bandCells: W * 100 });
      expect(banded.bands).toBeGreaterThan(1);
      let diff = 0;
      for (let i = 0; i < whole.data.length; i++) if (whole.data[i] !== banded.data[i]) diff++;
      expect(diff).toBe(0);
    });
  });
});
