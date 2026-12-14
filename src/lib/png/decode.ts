import { decode, hasPngSignature, type DecodedPng } from 'fast-png';

/**
 * PNG バイナリを純 JS デコーダ（fast-png）で直接デコードし、生の 8bit RGBA 配列にする。
 *
 * ブラウザの Canvas2D / <img> を一切経由しないため、カラープロファイル変換や
 * Premultiplied Alpha による RGB 値の変質が起きない（SPEC 3章）。
 */

export interface RawImage {
  width: number;
  height: number;
  /** 行優先・上端行から、1 ピクセル 4 バイト (R, G, B, A) */
  rgba: Uint8Array<ArrayBuffer>;
  info: PngSourceInfo;
}

export interface PngSourceInfo {
  bitDepth: number;
  /** 'rgba' | 'rgb' | 'gray' | 'gray-alpha' | 'indexed' */
  colorType: 'rgba' | 'rgb' | 'gray' | 'gray-alpha' | 'indexed';
  /** ICC プロファイルが埋め込まれていたか（値は無視して生値を使う） */
  hasIccProfile: boolean;
}

export class PngDecodeError extends Error {}

/** PNG ヘッダ（IHDR）だけを読んで幅・高さを返す。重いデコード前のアスペクト比チェック用。 */
export function readPngSize(data: ArrayBuffer | Uint8Array): { width: number; height: number } {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 24 || !hasPngSignature(bytes)) {
    throw new PngDecodeError('PNG ファイルではありません。');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // シグネチャ 8 バイト + チャンク長 4 + "IHDR" 4 の後に幅・高さ
  const type = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (type !== 'IHDR') throw new PngDecodeError('PNG ヘッダ (IHDR) が見つかりません。');
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

export function decodePngToRgba(data: ArrayBuffer | Uint8Array): RawImage {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (!hasPngSignature(bytes)) throw new PngDecodeError('PNG ファイルではありません。');
  let png: DecodedPng;
  try {
    png = decode(bytes);
  } catch (e) {
    throw new PngDecodeError(`PNG のデコードに失敗しました: ${(e as Error).message}`);
  }
  return normalizeToRgba8(png);
}

/** インデックス化用のデコード結果。8bit RGB（透過色指定なし）は RGBA に広げずにそのまま渡す（メモリ節約） */
export interface DecodedPixels {
  width: number;
  height: number;
  info: PngSourceInfo;
  source: { data: Uint8Array; channels: 3 | 4 };
}

export function decodePngPixels(data: ArrayBuffer | Uint8Array): DecodedPixels {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (!hasPngSignature(bytes)) throw new PngDecodeError('PNG ファイルではありません。');
  let png: DecodedPng;
  try {
    png = decode(bytes);
  } catch (e) {
    throw new PngDecodeError(`PNG のデコードに失敗しました: ${(e as Error).message}`);
  }
  const { width, height } = png;
  if (
    !(png.palette && png.palette.length > 0) &&
    png.depth === 8 &&
    png.channels === 3 &&
    png.transparency === undefined &&
    png.data instanceof Uint8Array &&
    png.data.length === width * height * 3
  ) {
    return {
      width,
      height,
      info: { bitDepth: 8, colorType: 'rgb', hasIccProfile: png.iccEmbeddedProfile !== undefined },
      source: { data: png.data, channels: 3 },
    };
  }
  const raw = normalizeToRgba8(png);
  return { width, height, info: raw.info, source: { data: raw.rgba, channels: 4 } };
}

/** fast-png のデコード結果（各種カラータイプ・ビット深度）を 8bit RGBA に正規化する */
export function normalizeToRgba8(png: DecodedPng): RawImage {
  const { width, height, depth, channels } = png;
  const n = width * height;
  const hasIccProfile = png.iccEmbeddedProfile !== undefined;

  // --- インデックスカラー（パレット） ---
  if (png.palette && png.palette.length > 0) {
    const indices = unpackSamples(png, 1);
    const pal = png.palette;
    const lut = new Uint8Array(256 * 4);
    for (let i = 0; i < pal.length && i < 256; i++) {
      const c = pal[i];
      lut[i * 4] = c[0];
      lut[i * 4 + 1] = c[1];
      lut[i * 4 + 2] = c[2];
      lut[i * 4 + 3] = c.length >= 4 ? c[3] : 255;
    }
    const out = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      const idx = indices[i];
      if (idx >= pal.length) throw new PngDecodeError(`パレット範囲外のインデックス ${idx} があります。`);
      const o = i * 4;
      const l = idx * 4;
      out[o] = lut[l];
      out[o + 1] = lut[l + 1];
      out[o + 2] = lut[l + 2];
      out[o + 3] = lut[l + 3];
    }
    return { width, height, rgba: out, info: { bitDepth: depth, colorType: 'indexed', hasIccProfile } };
  }

  const samples = unpackSamples(png, channels);
  const maxVal = (1 << depth) - 1;
  // 8bit へ変換：16bit は上位バイト、1/2/4bit は 0–255 に伸長
  const to8 = depth === 8 ? (v: number) => v : depth === 16 ? (v: number) => v >>> 8 : (v: number) => Math.round((v * 255) / maxVal);

  // --- RGBA 8bit：そのまま（1bit も変えない） ---
  if (channels === 4 && depth === 8) {
    const rgba =
      samples instanceof Uint8Array && samples.byteOffset === 0 && samples.buffer.byteLength === n * 4
        ? (samples as Uint8Array<ArrayBuffer>)
        : new Uint8Array(samples as ArrayLike<number>);
    return { width, height, rgba, info: { bitDepth: depth, colorType: 'rgba', hasIccProfile } };
  }

  const out = new Uint8Array(n * 4);
  const trns = png.transparency;
  if (channels === 4) {
    for (let i = 0; i < n * 4; i++) out[i] = to8(samples[i]);
    return { width, height, rgba: out, info: { bitDepth: depth, colorType: 'rgba', hasIccProfile } };
  }
  if (channels === 3) {
    const key = trns && trns.length >= 3 ? trns : null;
    for (let i = 0; i < n; i++) {
      const r = samples[i * 3];
      const g = samples[i * 3 + 1];
      const b = samples[i * 3 + 2];
      const o = i * 4;
      out[o] = to8(r);
      out[o + 1] = to8(g);
      out[o + 2] = to8(b);
      out[o + 3] = key && r === key[0] && g === key[1] && b === key[2] ? 0 : 255;
    }
    return { width, height, rgba: out, info: { bitDepth: depth, colorType: 'rgb', hasIccProfile } };
  }
  if (channels === 2) {
    for (let i = 0; i < n; i++) {
      const g = to8(samples[i * 2]);
      const o = i * 4;
      out[o] = out[o + 1] = out[o + 2] = g;
      out[o + 3] = to8(samples[i * 2 + 1]);
    }
    return { width, height, rgba: out, info: { bitDepth: depth, colorType: 'gray-alpha', hasIccProfile } };
  }
  if (channels === 1) {
    const key = trns && trns.length >= 1 ? trns[0] : -1;
    for (let i = 0; i < n; i++) {
      const raw = samples[i];
      const g = to8(raw);
      const o = i * 4;
      out[o] = out[o + 1] = out[o + 2] = g;
      out[o + 3] = raw === key ? 0 : 255;
    }
    return { width, height, rgba: out, info: { bitDepth: depth, colorType: 'gray', hasIccProfile } };
  }
  throw new PngDecodeError(`未対応のチャンネル数です: ${channels}`);
}

/**
 * サンプル配列を「1 サンプル 1 要素」に展開する。
 * 8/16bit はそのまま、1/2/4bit は行ごとにビットパックされているので展開する。
 */
function unpackSamples(png: DecodedPng, channels: number): ArrayLike<number> {
  const { width, height, depth, data } = png;
  const perRow = width * channels;
  if (depth >= 8) return data;
  if (data.length === perRow * height) return data; // 既に展開済み（インターレース時など）
  const bytesPerRow = Math.ceil((perRow * depth) / 8);
  const out = new Uint8Array(perRow * height);
  const mask = (1 << depth) - 1;
  for (let y = 0; y < height; y++) {
    const rowStart = y * bytesPerRow;
    for (let i = 0; i < perRow; i++) {
      const bit = i * depth;
      const byte = data[rowStart + (bit >> 3)];
      const shift = 8 - depth - (bit & 7);
      out[y * perRow + i] = (byte >> shift) & mask;
    }
  }
  return out;
}
