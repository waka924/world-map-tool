import { describe, expect, it } from 'vitest';
import { computeColorStats } from '../analysis/colorStats';
import {
  buildPaletteLut,
  indexImage,
  LON_BINS,
  LON_WORDS,
  lonIntervals,
  LUT_OPAQUE,
  lutLayout,
  lutTexel,
  statsFromIndexed,
} from './indexer';
import { buildColorRuns } from './runs';

function rgbaOf(width: number, height: number, color: (x: number, y: number) => [number, number, number, number]) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = color(x, y);
      rgba.set(c, (y * width + x) * 4);
    }
  }
  return rgba;
}

/** 色 c（0..count-1）を RGB に散らす */
const colorN = (c: number): [number, number, number] => [(c * 37) & 0xff, (c >> 3) & 0xff, (c * 11 + 5) & 0xff];

/** LUT からピクセルの RGB を復元する（GPU の texelFetch と同じ引き方） */
function rgbViaLut(lut: Uint8Array, layout: ReturnType<typeof lutLayout>, id: number): [number, number, number, number] {
  const t = lutTexel(layout, id);
  const o = (t.y * layout.width + t.x) * 4;
  return [lut[o], lut[o + 1], lut[o + 2], lut[o + 3]];
}

describe('1 パスのインデックス化とパレット LUT', () => {
  it('255 色以下は Uint8Array、透過は ID 0、LUT 経由で RGB がビット単位で戻る', () => {
    const W = 64;
    const H = 32;
    const keys = new Set<number>();
    const rgba = rgbaOf(W, H, (x, y) => {
      if (x < 3) return [9, 9, 9, 0]; // 透過（RGB は無視される）
      const c = (x * 5 + y * 3) % 255;
      return [...colorN(c), 255];
    });
    for (let i = 0; i < W * H; i++) if (rgba[i * 4 + 3]) keys.add((rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2]);
    const img = indexImage(rgba, W, H);
    expect(img.colorCount).toBe(keys.size);
    expect(img.colorCount).toBeLessThanOrEqual(255);
    expect(img.bits).toBe(8);
    expect(img.index).toBeInstanceOf(Uint8Array);
    const layout = lutLayout(img.colorCount + 1, 4096);
    expect(layout).toEqual({ width: 256, height: 1, shift: 8 });
    const lut = buildPaletteLut(img.palette, layout);
    for (let i = 0; i < W * H; i++) {
      const id = img.index[i];
      if (rgba[i * 4 + 3] === 0) {
        expect(id).toBe(0);
        expect(rgbViaLut(lut, layout, id)[3] & LUT_OPAQUE).toBe(0);
      } else {
        expect(id).toBeGreaterThan(0);
        const [r, g, b, f] = rgbViaLut(lut, layout, id);
        expect([r, g, b]).toEqual([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
        expect(f & LUT_OPAQUE).toBe(LUT_OPAQUE);
      }
    }
  });

  it('ちょうど 255 色＋透過（ID 総数 256）までは Uint8Array、256 色で Uint16Array', () => {
    const make = (n: number) => rgbaOf(n + 1, 2, (x) => (x === n ? [0, 0, 0, 0] : [...colorN(x), 255]));
    const a = indexImage(make(255), 256, 2);
    expect(a.colorCount).toBe(255);
    expect(a.bits).toBe(8);
    const b = indexImage(make(256), 257, 2);
    expect(b.colorCount).toBe(256);
    expect(b.bits).toBe(16);
    expect(b.index).toBeInstanceOf(Uint16Array);
  });

  it('256 色を超える画像は Uint16Array になり、途中で型を広げても既存の画素は変わらない', () => {
    const W = 300;
    const H = 40;
    // 前半の行は 10 色だけ、後半で 1000 色以上が初めて現れる
    const rgba = rgbaOf(W, H, (x, y) => (y < 20 ? [...colorN(x % 10), 255] : [...colorN(10 + ((x + y * W) % 1200)), 255]));
    const img = indexImage(rgba, W, H);
    expect(img.colorCount).toBeGreaterThan(256);
    expect(img.bits).toBe(16);
    expect(img.index).toBeInstanceOf(Uint16Array);
    const layout = lutLayout(img.colorCount + 1, 4096);
    expect(layout.width).toBe(256);
    expect(layout.height).toBe(Math.ceil((img.colorCount + 1) / 256));
    const lut = buildPaletteLut(img.palette, layout);
    for (let i = 0; i < W * H; i++) {
      const [r, g, b] = rgbViaLut(lut, layout, img.index[i]);
      expect([r, g, b]).toEqual([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
    }
  });

  it('65535 色を超える画像だけ Uint32Array（LUT は高さが足りなければ幅を広げる）', () => {
    const W = 512;
    const H = 160;
    const rgba = rgbaOf(W, H, (x, y) => {
      const c = y * W + x; // 81920 色
      return [(c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff, 255];
    });
    const img = indexImage(rgba, W, H);
    expect(img.colorCount).toBe(W * H);
    expect(img.bits).toBe(32);
    // 高さが MAX_TEXTURE_SIZE を超えるときだけ幅を広げる（幅も上限まで広げて足りなければエラー）
    expect(lutLayout(200_000, 512)).toEqual({ width: 512, height: 391, shift: 9 });
    expect(() => lutLayout(img.colorCount + 1, 256)).toThrow();
    const layout = lutLayout(img.colorCount + 1, 4096);
    expect(layout).toEqual({ width: 256, height: Math.ceil((W * H + 1) / 256), shift: 8 });
    const lut = buildPaletteLut(img.palette, layout);
    for (const i of [0, 1, 255, 256, 65535, 65536, W * H - 1]) {
      const [r, g, b] = rgbViaLut(lut, layout, img.index[i]);
      expect([r, g, b]).toEqual([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
    }
  });

  it('集計（面積・重心ベクトル和・外接範囲・半透明）が computeColorStats とビット単位で一致', () => {
    const W = 360;
    const H = 180;
    const rgba = rgbaOf(W, H, (x, y) => {
      if ((x - 100) ** 2 + (y - 60) ** 2 < 400) return [10, 200, 30, y % 7 === 0 ? 128 : 255];
      if (x > 340 || x < 15) return [200, 20, 20, 255]; // 日付変更線をまたぐ帯
      if (y > 150) return [0, 0, 0, 0];
      return [20, 60, (x >> 5) * 20, 255];
    });
    const ref = computeColorStats(rgba, W, H);
    const got = statsFromIndexed(indexImage(rgba, W, H));
    expect(got).toEqual(ref);
  });

  it('RGB 3 チャンネルの入力でも同じ結果（RGBA に広げずに処理できる）', () => {
    const W = 200;
    const H = 100;
    const rgba = rgbaOf(W, H, (x, y) => [...colorN((x >> 4) + (y >> 3) * 13), 255]);
    const rgb = new Uint8Array(W * H * 3);
    for (let i = 0; i < W * H; i++) rgb.set(rgba.subarray(i * 4, i * 4 + 3), i * 3);
    const a = indexImage(rgba, W, H, { runs: true });
    const b = indexImage({ data: rgb, channels: 3 }, W, H, { runs: true });
    expect(statsFromIndexed(b)).toEqual(statsFromIndexed(a));
    expect(b.index).toEqual(a.index);
    expect(b.runs).toEqual(a.runs);
  });

  it('同じパスで作るラン表現が buildColorRuns と一致し、上限を超えたらランだけ諦める', () => {
    const W = 120;
    const H = 60;
    const rgba = rgbaOf(W, H, (x, y) => (x < 10 ? [1, 2, 3, 0] : [...colorN(((x / 7) | 0) + y * 2), x % 9 === 0 ? 200 : 255]));
    const img = indexImage(rgba, W, H, { runs: true });
    expect(img.runs).toEqual(buildColorRuns(rgba, W, H));
    const small = indexImage(rgba, W, H, { runs: true, maxRuns: 100 });
    expect(small.runs).toBeNull();
    expect(small.runsError).toMatch(/多すぎ/);
    expect(statsFromIndexed(small)).toEqual(statsFromIndexed(img));
  });

  it('経度占有ビットマスクと走査区間（日付変更線の折り返し・1px の余白）', () => {
    const W = 1000;
    const H = 10;
    // 色 A: x 0〜20 と 980〜999（日付変更線をまたぐ）、色 B: x 400〜450
    const rgba = rgbaOf(W, H, (x) => (x <= 20 || x >= 980 ? [255, 0, 0, 255] : x >= 400 && x <= 450 ? [0, 255, 0, 255] : [0, 0, 255, 255]));
    const img = indexImage(rgba, W, H);
    const idA = img.palette.indexOf(0xff0000);
    const idB = img.palette.indexOf(0x00ff00);
    const ia = lonIntervals(img.lonMask, idA * LON_WORDS, W);
    // すべての A の画素が区間に入り、区間は [0, W) に収まって昇順・重なりなし
    const inside = (iv: [number, number][], x: number) => iv.some(([a, b]) => x >= a && x < b);
    for (let x = 0; x < W; x++) if (x <= 20 || x >= 980) expect(inside(ia, x)).toBe(true);
    expect(ia[0][0]).toBe(0);
    expect(ia.at(-1)![1]).toBe(W);
    for (let k = 1; k < ia.length; k++) expect(ia[k][0]).toBeGreaterThan(ia[k - 1][1]);
    expect(inside(ia, 500)).toBe(false);
    const ib = lonIntervals(img.lonMask, idB * LON_WORDS, W);
    for (let x = 400; x <= 450; x++) expect(inside(ib, x)).toBe(true);
    expect(ib.length).toBe(1);
    const width = ib[0][1] - ib[0][0];
    expect(width).toBeLessThan(51 + 2 * Math.ceil(W / LON_BINS) + 2);
  });
});
