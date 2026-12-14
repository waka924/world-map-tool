import { describe, expect, it } from 'vitest';
import {
  aspectPad,
  circularCover,
  colorBoundsFromRuns,
  cropFileName,
  cropFromView,
  cropGuide,
  cropGuideJson,
  cropGuideText,
  cropWithMargin,
  normalizeCrop,
} from './cropGuide';
import { buildColorRuns } from './runs';

const W = 20000;
const H = 10000;

describe('元位置に戻す余白（上下左右）', () => {
  it('通常の矩形', () => {
    const g = cropGuide(W, H, { x: 5000, y: 2000, w: 3000, h: 1500 });
    expect(g.wraps).toBe(false);
    expect(g.restore).toEqual({ top: 2000, bottom: 10000 - 2000 - 1500, left: 5000, right: 20000 - 5000 - 3000 });
    // 余白を足すと元のサイズに戻る
    expect(g.restore.left + g.w + g.restore.right).toBe(W);
    expect(g.restore.top + g.h + g.restore.bottom).toBe(H);
    expect(g.north).toBeCloseTo(90 - 36, 12);
    expect(g.south).toBeCloseTo(90 - 63, 12);
    expect(g.west).toBeCloseTo(-90, 12);
    expect(g.east).toBeCloseTo(-36, 12);
  });

  it('日付変更線をまたぐ矩形：右は負（回り込み幅）で、手順に回り込み幅が入る', () => {
    const g = cropGuide(W, H, { x: 19500, y: 3000, w: 1200, h: 800 });
    expect(g.wraps).toBe(true);
    expect(g.overflow).toBe(700);
    expect(g.restore).toEqual({ top: 3000, bottom: 6200, left: 19500, right: -700 });
    expect(g.west).toBeCloseTo(171, 12);
    expect(g.east).toBeCloseTo(-180 + 700 * 0.018, 9); // 167.4°W
    expect(g.east).toBeLessThan(g.west);
    const text = cropGuideText(g);
    expect(text).toContain('日付変更線をまたいでいます');
    expect(text).toContain('700 px');
    expect(text).toContain('左: +19,500 px');
    expect(cropGuideJson(g).wrapOverflowPx).toBe(700);
  });

  it('範囲外の指定は巡回・切り詰めで直す', () => {
    expect(normalizeCrop(W, H, { x: -300, y: -50, w: 1000, h: 400 })).toEqual({ x: 19700, y: 0, w: 1000, h: 350 });
    expect(normalizeCrop(W, H, { x: 100, y: 9900, w: 30000, h: 400 })).toEqual({ x: 0, y: 9900, w: 20000, h: 100 });
  });
});

describe('元の縦横比（2:1）に戻す最小の追加余白', () => {
  it('ちょうど 2:1 なら追加なし', () => {
    expect(aspectPad(W, H, 4000, 2000)).toMatchObject({ kind: 'none', total: 0, newW: 4000, newH: 2000 });
  });

  it('縦長なら左右に足す（片側ずつ、奇数は右が 1px 多い）', () => {
    const a = aspectPad(W, H, 1000, 900);
    expect(a).toEqual({ kind: 'horizontal', total: 800, before: 400, after: 400, newW: 1800, newH: 900 });
    const b = aspectPad(W, H, 1001, 900);
    expect(b.total).toBe(799);
    expect(b.before + b.after).toBe(799);
    expect(b.after - b.before).toBe(1);
    expect(b.newW / b.newH).toBe(2);
  });

  it('横長なら上下に足す（端数は切り上げで最小）', () => {
    const a = aspectPad(W, H, 3000, 1000);
    expect(a).toEqual({ kind: 'vertical', total: 500, before: 250, after: 250, newW: 3000, newH: 1500 });
    const b = aspectPad(W, H, 3001, 1000);
    expect(b.newH).toBe(1501); // ceil(1500.5)
    expect(b.newW / b.newH).toBeLessThanOrEqual(2);
  });

  it('2:1 以外の元画像でも W:H を基準にする', () => {
    const a = aspectPad(3000, 2000, 300, 300);
    expect(a).toMatchObject({ kind: 'horizontal', total: 150, newW: 450, newH: 300 });
  });

  it('日付変更線をまたぐ矩形でも比率の余白は切り出しサイズで決まる', () => {
    const g = cropGuide(W, H, { x: 19900, y: 100, w: 600, h: 600 });
    expect(g.wraps).toBe(true);
    expect(g.aspect).toEqual({ kind: 'horizontal', total: 600, before: 300, after: 300, newW: 1200, newH: 600 });
    expect(cropGuideText(g)).toContain('左右に計 +600 px（片側 +300 px ずつ）');
  });
});

describe('切り出し範囲の決め方', () => {
  it('余白を足すと日付変更線で巡回し、全幅を超えれば全幅', () => {
    expect(cropWithMargin(W, H, { x: 19980, y: 10, w: 100, h: 50 }, 32)).toEqual({ x: 19948, y: 0, w: 164, h: 92 });
    expect(cropWithMargin(W, H, { x: 0, y: 0, w: 19950, h: 100 }, 32)).toEqual({ x: 0, y: 0, w: 20000, h: 132 });
  });

  it('2D 表示範囲を整数ピクセルにスナップする', () => {
    // 1px = 0.5 CSS px（縮小表示）、原点を (-100.3, -40.2) に
    const r = cropFromView(W, H, { scale: 0.5, ox: -100.3, oy: -40.2 }, 800, 400);
    expect(r).toEqual({ x: 200, y: 80, w: 1601, h: 801 });
    expect(cropFromView(W, H, { scale: 0.05, ox: 10, oy: 10 }, 2000, 1000)).toEqual({ x: 0, y: 0, w: 20000, h: 10000 });
  });

  it('列の占有から巡回を許した最小の区間を求める', () => {
    const occ = new Uint8Array(20);
    occ[18] = occ[19] = occ[0] = occ[1] = 1;
    expect(circularCover(occ)).toEqual({ x: 18, w: 4 });
    occ.fill(0);
    occ[5] = occ[9] = 1;
    expect(circularCover(occ)).toEqual({ x: 5, w: 5 });
    expect(circularCover(new Uint8Array(4).fill(1))).toEqual({ x: 0, w: 4 });
    expect(circularCover(new Uint8Array(4))).toBeNull();
  });

  it('ラン表現から日付変更線をまたぐ色の外接矩形を求める', () => {
    const w = 40;
    const h = 10;
    const rgba = new Uint8Array(w * h * 4);
    const put = (x: number, y: number, rgb: number) => {
      const i = (y * w + x) * 4;
      rgba[i] = rgb >> 16;
      rgba[i + 1] = (rgb >> 8) & 255;
      rgba[i + 2] = rgb & 255;
      rgba[i + 3] = 255;
    };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(x, y, 0x2244aa);
    // 東端 36〜39 と西端 0〜2 にまたがる国（行 3〜5）、飛び地 x = 20（行 8）は別の色
    for (let y = 3; y <= 5; y++) {
      for (const x of [36, 37, 38, 39, 0, 1, 2]) put(x, y, 0xcc3300);
    }
    put(20, 8, 0x00cc00);
    const runs = buildColorRuns(rgba, w, h);
    expect(colorBoundsFromRuns(runs, 0xcc3300, 0, h - 1)).toEqual({ x: 36, y: 3, w: 7, h: 3 });
    expect(colorBoundsFromRuns(runs, 0x00cc00, 0, h - 1)).toEqual({ x: 20, y: 8, w: 1, h: 1 });
    expect(colorBoundsFromRuns(runs, 0x123456, 0, h - 1)).toBeNull();
    const g = cropGuide(w, h, cropWithMargin(w, h, colorBoundsFromRuns(runs, 0xcc3300, 0, h - 1)!, 2));
    expect(g).toMatchObject({ x: 34, y: 1, w: 11, h: 7, wraps: true, overflow: 5 });
  });

  it('ファイル名に座標を付ける', () => {
    expect(cropFileName('world.png', { x: 12, y: 34, w: 56, h: 78 }, true)).toBe('world_equirect_x12_y34_56x78.png');
    expect(cropFileName('world.png', { x: 12, y: 34, w: 56, h: 78 }, false)).toBe('world_equirect_crop.png');
  });
});
