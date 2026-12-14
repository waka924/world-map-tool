import { encode } from 'fast-png';
import { describe, expect, it } from 'vitest';
import { computeColorStats } from '../analysis/colorStats';
import { keyToHex } from '../color';
import { decodePngToRgba, PngDecodeError, readPngSize } from './decode';

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** 全チャンネルで 0〜255 のすべての値が現れるテスト画像（α=0 行と半透明行を含む） */
function makeTestRgba(): { width: number; height: number; rgba: Uint8Array } {
  const width = 256;
  const height = 4;
  const rgba = new Uint8Array(width * height * 4);
  for (let x = 0; x < width; x++) {
    // 行0: 不透明、R/G/B に 0–255 が全部出る
    let o = x * 4;
    rgba[o] = x;
    rgba[o + 1] = 255 - x;
    rgba[o + 2] = (x * 37 + 11) & 0xff;
    rgba[o + 3] = 255;
    // 行1: α = 0（RGB は他の行に出ない値を入れておく）
    o = (width + x) * 4;
    rgba[o] = 1;
    rgba[o + 1] = 2;
    rgba[o + 2] = (x * 3) & 0xff;
    rgba[o + 3] = 0;
    // 行2: 2 色のベタ塗り（左半分 #123456 / 右半分 #FEDCBA）
    o = (2 * width + x) * 4;
    const left = x < 128;
    rgba[o] = left ? 0x12 : 0xfe;
    rgba[o + 1] = left ? 0x34 : 0xdc;
    rgba[o + 2] = left ? 0x56 : 0xba;
    rgba[o + 3] = 255;
    // 行3: α に 0–255 が全部出る（α=0 の 1 ピクセルは除外対象）
    o = (3 * width + x) * 4;
    rgba[o] = 0x80;
    rgba[o + 1] = 0x81;
    rgba[o + 2] = 0x82;
    rgba[o + 3] = x;
  }
  return { width, height, rgba };
}

describe('SPEC 7-5: PNG 生デコード＆透過除外テスト', () => {
  it('8bit RGBA PNG を 1bit も劣化させずに読み込む', () => {
    const { width, height, rgba } = makeTestRgba();
    const png = encode({ width, height, data: rgba, depth: 8, channels: 4 });
    const decoded = decodePngToRgba(png);
    expect(decoded.width).toBe(width);
    expect(decoded.height).toBe(height);
    expect(decoded.info.colorType).toBe('rgba');
    expect(decoded.rgba.length).toBe(rgba.length);
    // 1 バイトずつ完全一致（α=0 ピクセルの RGB も保持される）
    expect(bytesEqual(decoded.rgba, rgba)).toBe(true);
  });

  it('ArrayBuffer 入力でも同じ結果', () => {
    const { width, height, rgba } = makeTestRgba();
    const png = encode({ width, height, data: rgba, depth: 8, channels: 4 });
    const ab = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer;
    expect(bytesEqual(decodePngToRgba(ab).rgba, rgba)).toBe(true);
  });

  it('α = 0 のピクセルは集計から除外される', () => {
    const { width, height, rgba } = makeTestRgba();
    const decoded = decodePngToRgba(encode({ width, height, data: rgba, depth: 8, channels: 4 }));
    const stats = computeColorStats(decoded.rgba, decoded.width, decoded.height);
    // 行1 全体（256）+ 行3 の α=0 の 1 ピクセル
    expect(stats.transparentCount).toBe(257);
    const total = stats.colors.reduce((s, c) => s + c.count, 0);
    expect(total).toBe(width * height - 257);
    // 行1 の RGB（R=1, G=2）を持つ色は 1 つも集計に現れない
    expect(stats.colors.some((c) => c.key >> 8 === 0x0102)).toBe(false);
    // 半透明 255 ピクセル（行3 の α=1..254 は 254 個 + α=255 の 1 個は不透明）
    expect(stats.semiTransparentCount).toBe(254);
    // ベタ塗り 2 色はピクセル数 128 ずつ、色コードも完全一致
    const hexes = new Map(stats.colors.map((c) => [keyToHex(c.key), c.count]));
    expect(hexes.get('#123456')).toBe(128);
    expect(hexes.get('#FEDCBA')).toBe(128);
    expect(hexes.get('#808182')).toBe(255);
  });

  it('インデックスカラー（パレット＋tRNS）を正しく展開する', () => {
    const width = 6;
    const height = 2;
    // fast-png 8 のエンコーダは tRNS に「α≠255 のエントリだけ」を詰めて書くため、
    // 正しい PNG を作るには半透明・透明エントリをパレット先頭に並べる必要がある
    // （デコーダ側は仕様どおりインデックス順に解釈する）。
    const palette = [
      [0, 255, 0, 0], // 透明
      [255, 0, 0, 255],
      [0x12, 0x34, 0x56, 255],
    ];
    const data = new Uint8Array([1, 0, 2, 2, 0, 1, 2, 2, 2, 1, 1, 0]);
    const png = encode({ width, height, data, depth: 8, channels: 1, palette });
    const decoded = decodePngToRgba(png);
    expect(decoded.info.colorType).toBe('indexed');
    const expected: number[] = [];
    for (const i of data) expected.push(...palette[i]);
    expect([...decoded.rgba]).toEqual(expected);
    const stats = computeColorStats(decoded.rgba, width, height);
    expect(stats.transparentCount).toBe(3);
    expect(stats.colors.map((c) => keyToHex(c.key)).sort()).toEqual(['#123456', '#FF0000']);
  });

  it('16bit RGB は上位バイトで 8bit に変換（8bit 由来の値は完全に復元）', () => {
    const width = 256;
    const height = 1;
    const data = new Uint16Array(width * 3);
    for (let x = 0; x < width; x++) {
      data[x * 3] = x * 257;
      data[x * 3 + 1] = (255 - x) * 257;
      data[x * 3 + 2] = ((x * 5) & 0xff) * 257;
    }
    const decoded = decodePngToRgba(encode({ width, height, data, depth: 16, channels: 3 }));
    expect(decoded.info.colorType).toBe('rgb');
    for (let x = 0; x < width; x++) {
      expect(decoded.rgba[x * 4]).toBe(x);
      expect(decoded.rgba[x * 4 + 1]).toBe(255 - x);
      expect(decoded.rgba[x * 4 + 2]).toBe((x * 5) & 0xff);
      expect(decoded.rgba[x * 4 + 3]).toBe(255);
    }
  });

  it('8bit グレースケール / グレー＋α', () => {
    const gray = new Uint8Array([0, 64, 128, 255]);
    const g = decodePngToRgba(encode({ width: 4, height: 1, data: gray, depth: 8, channels: 1 }));
    expect([...g.rgba]).toEqual([0, 0, 0, 255, 64, 64, 64, 255, 128, 128, 128, 255, 255, 255, 255, 255]);
    const ga = new Uint8Array([10, 0, 20, 255]);
    const d = decodePngToRgba(encode({ width: 2, height: 1, data: ga, depth: 8, channels: 2 }));
    expect([...d.rgba]).toEqual([10, 10, 10, 0, 20, 20, 20, 255]);
  });

  it('readPngSize はヘッダだけで幅・高さを返す', () => {
    const png = encode({ width: 400, height: 200, data: new Uint8Array(400 * 200 * 4), depth: 8, channels: 4 });
    expect(readPngSize(png)).toEqual({ width: 400, height: 200 });
  });

  it('PNG でないデータはエラー', () => {
    expect(() => decodePngToRgba(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))).toThrow(PngDecodeError);
    expect(() => readPngSize(new Uint8Array(30))).toThrow(PngDecodeError);
  });
});
