import { decode } from 'fast-png';
import { describe, expect, it } from 'vitest';
import { PngStreamEncoder } from './pngStream';

describe('帯ごとに圧縮する PNG エンコーダ', () => {
  it('帯に分けて書いた RGBA が、デコードするとそのまま戻る', async () => {
    const W = 37;
    const H = 19;
    const rgba = new Uint8Array(W * H * 4);
    let s = 12345;
    for (let i = 0; i < rgba.length; i++) {
      s = (s * 1103515245 + 12345) >>> 0;
      rgba[i] = s >>> 24;
    }
    const enc = new PngStreamEncoder(W, H);
    for (const [y0, rows] of [
      [0, 7],
      [7, 1],
      [8, 11],
    ])
      await enc.addRows(rgba.subarray(y0 * W * 4, (y0 + rows) * W * 4), rows);
    const png = await enc.finish();
    const d = decode(png);
    expect([d.width, d.height, d.channels, d.depth]).toEqual([W, H, 4, 8]);
    expect(Array.from(d.data as Uint8Array)).toEqual(Array.from(rgba));
  });

  it('ほとんど透明な大きな画像は小さく圧縮される（全体を保持しない）', async () => {
    const W = 4000;
    const H = 2000;
    const enc = new PngStreamEncoder(W, H);
    const band = new Uint8Array(W * 100 * 4);
    for (let y = 0; y < H; y += 100) {
      band.fill(0);
      if (y === 1000) band.fill(200, 0, W * 4);
      await enc.addRows(band, 100);
    }
    const png = await enc.finish();
    expect(png.byteLength).toBeLessThan(200_000);
    const d = decode(png);
    expect(d.width).toBe(W);
    expect((d.data as Uint8Array)[1000 * W * 4]).toBe(200);
    expect((d.data as Uint8Array)[999 * W * 4]).toBe(0);
  });

  it('行数が合わなければエラー', async () => {
    const enc = new PngStreamEncoder(2, 2);
    await enc.addRows(new Uint8Array(8), 1);
    await expect(enc.finish()).rejects.toThrow(/行が足りません/);
    await expect(new PngStreamEncoder(2, 1).addRows(new Uint8Array(16), 2)).rejects.toThrow(/行数を超えて/);
  });
});
