import { decode } from 'fast-png';
import { describe, expect, it } from 'vitest';
import { cropIndexedLayer, type IndexedLayer, type NativeCropRequest } from './nativeCrop';

/** 8×4 の地図：ID 1 = 赤（陸）、2 = 青（海）、3 = 緑（陸）、0 = 透明 */
function layer(): IndexedLayer {
  // prettier-ignore
  const ids = [
    1, 1, 2, 2, 2, 2, 3, 3,
    1, 1, 2, 2, 2, 2, 3, 3,
    0, 1, 2, 2, 2, 2, 3, 0,
    1, 1, 2, 2, 2, 2, 3, 3,
  ];
  return { width: 8, height: 4, index: Uint8Array.from(ids), palette: Int32Array.from([-1, 0xff0000, 0x0000ff, 0x00ff00]) };
}

const req = (p: Partial<NativeCropRequest>): NativeCropRequest => ({
  x: 0,
  y: 0,
  w: 8,
  h: 4,
  hiddenKeys: [],
  isolateKey: null,
  fill: null,
  output: 'png',
  ...p,
});

/** PNG を RGBA に展開する（インデックスカラーは tRNS 込みで） */
function pixels(png: Uint8Array): { w: number; h: number; px: (x: number, y: number) => number[] } {
  const img = decode(png);
  const ch = img.channels;
  return {
    w: img.width,
    h: img.height,
    px: (x, y) => {
      const i = y * img.width + x;
      if (img.palette) {
        const e = img.palette[img.data[i]];
        return e.length === 4 ? [...e] : [...e, 255];
      }
      const o = i * ch;
      const d = Array.from(img.data.slice(o, o + ch));
      return ch === 3 ? [...d, 255] : d;
    },
  };
}

describe('cropIndexedLayer（元画像の等倍切り出し）', () => {
  it('拡縮なしで 1:1 に切り出す（インデックスカラー、透明は 0 番）', () => {
    const res = cropIndexedLayer(layer(), req({ x: 0, y: 1, w: 3, h: 2 }));
    expect(res.format).toBe('indexed');
    expect(res.colors).toBe(2);
    expect(res.hasTransparency).toBe(true);
    const p = pixels(res.png!);
    expect([p.w, p.h]).toEqual([3, 2]);
    expect(p.px(0, 0)).toEqual([255, 0, 0, 255]);
    expect(p.px(2, 0)).toEqual([0, 0, 255, 255]);
    expect(p.px(0, 1)).toEqual([0, 0, 0, 0]); // 元画像の透明
    expect(p.px(1, 1)).toEqual([255, 0, 0, 255]);
    const img = decode(res.png!);
    expect(img.data[3]).toBe(0); // 透明は 0 番
  });

  it('海・湖の透過と選択色のみ', () => {
    const sea = pixels(cropIndexedLayer(layer(), req({ hiddenKeys: [0x0000ff] })).png!);
    expect(sea.px(3, 0)).toEqual([0, 0, 0, 0]);
    expect(sea.px(0, 0)).toEqual([255, 0, 0, 255]);
    const iso = cropIndexedLayer(layer(), req({ isolateKey: 0x00ff00 }));
    expect(iso.colors).toBe(1);
    const p = pixels(iso.png!);
    expect(p.px(6, 0)).toEqual([0, 255, 0, 255]);
    expect(p.px(0, 0)).toEqual([0, 0, 0, 0]);
  });

  it('日付変更線をまたぐ範囲は右端から左端へ回り込む', () => {
    const res = cropIndexedLayer(layer(), req({ x: 6, y: 0, w: 4, h: 1 }));
    const p = pixels(res.png!);
    expect(p.w).toBe(4);
    expect([0, 1, 2, 3].map((x) => p.px(x, 0))).toEqual([
      [0, 255, 0, 255],
      [0, 255, 0, 255],
      [255, 0, 0, 255],
      [255, 0, 0, 255],
    ]);
    expect(res.hasTransparency).toBe(false);
  });

  it('背景色で塗ると透明が残らない（tRNS なし）', () => {
    const res = cropIndexedLayer(layer(), req({ fill: 0xffffff, hiddenKeys: [0x0000ff] }));
    expect(res.hasTransparency).toBe(false);
    const p = pixels(res.png!);
    expect(p.px(0, 2)).toEqual([255, 255, 255, 255]);
    expect(p.px(3, 2)).toEqual([255, 255, 255, 255]);
    expect(decode(res.png!).palette![0]).toHaveLength(3);
  });

  it('RGBA で返す（重ね描きの合成用）', () => {
    const res = cropIndexedLayer(layer(), req({ x: 7, y: 2, w: 2, h: 1, output: 'rgba' }));
    expect(Array.from(res.rgba!)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    const res2 = cropIndexedLayer(layer(), req({ x: 6, y: 0, w: 2, h: 1, output: 'rgba' }));
    expect(Array.from(res2.rgba!)).toEqual([0, 255, 0, 255, 0, 255, 0, 255]);
  });

  it('色が 256 を超えると RGB / RGBA の PNG になる', () => {
    const W = 300;
    const index = new Uint16Array(W);
    const palette = new Int32Array(W + 1);
    palette[0] = -1;
    for (let i = 0; i < W; i++) {
      index[i] = i + 1;
      palette[i + 1] = (i << 8) | 7;
    }
    const big: IndexedLayer = { width: W, height: 1, index, palette };
    const rgb = cropIndexedLayer(big, req({ w: W, h: 1 }));
    expect(rgb.format).toBe('rgb');
    expect(pixels(rgb.png!).px(299, 0)).toEqual([0x01, 0x2b, 0x07, 255]);
    const rgba = cropIndexedLayer(big, req({ w: W, h: 1, hiddenKeys: [7] }));
    expect(rgba.format).toBe('rgba');
    expect(pixels(rgba.png!).px(0, 0)).toEqual([0, 0, 0, 0]);
  });

  it('画像の外は拒否する', () => {
    expect(() => cropIndexedLayer(layer(), req({ y: 3, h: 2 }))).toThrow();
  });
});
