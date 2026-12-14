/**
 * 元画像のインデックス（ID 配列）＋ ID → 色の表から、範囲を 1:1 で切り出す（拡縮・補間なし）。
 * Worker から呼ぶ純粋関数（Worker の状態から切り離してテストできるようにしてある）。
 *
 * - 透明にする色は「海・湖の透過（hiddenKeys）」「選択色のみ（isolateKey）」から決める。元画像の透明（ID の色 -1）も透明。
 * - fill を指定すると透明な部分をその色で塗る。
 * - PNG は、現れた色（＋透明／背景色）が 256 以下ならインデックスカラー、超えれば RGB/RGBA。
 *   インデックスカラーで透明があるときは 0 番を透明にする（fast-png の tRNS は透明な項目を先頭から順に書くため）。
 */

import { encode } from 'fast-png';
import type { IndexArray } from './indexer';

export interface IndexedLayer {
  width: number;
  height: number;
  index: IndexArray;
  /** ID → 0xRRGGBB（透過は -1） */
  palette: Int32Array;
}

export interface NativeCropRequest {
  /** 左上（元画像 px）。x + w > width なら右端から左端へ回り込む */
  x: number;
  y: number;
  w: number;
  h: number;
  hiddenKeys: number[];
  isolateKey: number | null;
  /** 透明な部分を塗る色（0xRRGGBB）。null なら透明のまま */
  fill: number | null;
  /** png: PNG にする / rgba: 非プリマルチプライ RGBA を返す */
  output: 'png' | 'rgba';
}

export interface NativeCropResult {
  png?: Uint8Array<ArrayBuffer>;
  rgba?: Uint8Array<ArrayBuffer>;
  format: 'indexed' | 'rgb' | 'rgba';
  /** 範囲に現れた（透明でない）色の数 */
  colors: number;
  /** 出力に透明なピクセルがあるか */
  hasTransparency: boolean;
}

/** RGBA に展開して返すときの上限（ピクセル数）。メインスレッドで重ね描きを合成するため */
export const MAX_CROP_RGBA_PX = 64 * 1024 * 1024;
/** RGB/RGBA の PNG にするときの上限（色が 256 を超える場合） */
export const MAX_CROP_TRUECOLOR_PX = 100 * 1024 * 1024;

/** ピクセル数を「万」単位で（例: 6,711） */
const mpx = (n: number) => Math.round(n / 10000).toLocaleString('ja-JP');

export function cropIndexedLayer(l: IndexedLayer, req: NativeCropRequest): NativeCropResult {
  const W = l.width;
  const H = l.height;
  const w = Math.floor(req.w);
  const h = Math.floor(req.h);
  const x0 = ((Math.floor(req.x) % W) + W) % W;
  const y0 = Math.floor(req.y);
  if (!(w >= 1 && h >= 1 && w <= W && y0 >= 0 && y0 + h <= H)) {
    throw new Error(`切り出し範囲が画像の外です（${req.x}, ${req.y}, ${w}×${h}）。`);
  }
  const n = w * h;
  const pal = l.palette;
  const hidden = new Set(req.hiddenKeys);
  // ID ごとに見えるかどうか
  const visible = new Uint8Array(pal.length);
  for (let i = 0; i < pal.length; i++) {
    const k = pal[i];
    visible[i] = k >= 0 && !hidden.has(k) && (req.isolateKey === null || k === req.isolateKey) ? 1 : 0;
  }
  // 範囲に現れる ID（右端を越える分は元画像の左端から）
  const wrapW = x0 + w > W ? x0 + w - W : 0;
  const firstW = w - wrapW;
  const used = new Uint8Array(pal.length);
  for (let r = 0; r < h; r++) {
    const row = (y0 + r) * W;
    for (let c = 0; c < firstW; c++) used[l.index[row + x0 + c]] = 1;
    for (let c = 0; c < wrapW; c++) used[l.index[row + c]] = 1;
  }
  let colors = 0;
  let anyHidden = false;
  for (let i = 0; i < pal.length; i++) {
    if (!used[i]) continue;
    if (visible[i]) colors++;
    else anyHidden = true;
  }
  const fill = req.fill;
  const fr = fill === null ? 0 : (fill >> 16) & 255;
  const fg = fill === null ? 0 : (fill >> 8) & 255;
  const fb = fill === null ? 0 : fill & 255;
  // 背景色で塗るなら透明は残らない
  const transparentOut = anyHidden && fill === null;
  const forEachRow = (fn: (r: number, src: (c: number) => number) => void) => {
    for (let r = 0; r < h; r++) {
      const row = (y0 + r) * W;
      fn(r, (c) => (c < firstW ? l.index[row + x0 + c] : l.index[row + c - firstW]));
    }
  };

  if (req.output === 'rgba') {
    if (n > MAX_CROP_RGBA_PX) {
      throw new Error(
        `重ね描きを合成できるのは ${mpx(MAX_CROP_RGBA_PX)} 万ピクセルまでです（指定 ${mpx(n)} 万）。範囲を狭めるか、重ね描きをオフにしてください。`,
      );
    }
    const out = new Uint8Array(n * 4);
    forEachRow((r, src) => {
      let o = r * w * 4;
      for (let c = 0; c < w; c++, o += 4) {
        const id = src(c);
        if (!visible[id]) {
          if (fill !== null) {
            out[o] = fr;
            out[o + 1] = fg;
            out[o + 2] = fb;
            out[o + 3] = 255;
          }
          continue;
        }
        const k = pal[id];
        out[o] = (k >> 16) & 255;
        out[o + 1] = (k >> 8) & 255;
        out[o + 2] = k & 255;
        out[o + 3] = 255;
      }
    });
    return { rgba: out, format: 'rgba', colors, hasTransparency: transparentOut };
  }

  let png: Uint8Array;
  let format: NativeCropResult['format'];
  if (colors + (anyHidden ? 1 : 0) <= 256) {
    // インデックスカラー：透明（または背景色）は 0 番
    const map = new Uint8Array(pal.length);
    const palette: number[][] = [];
    if (anyHidden) palette.push(transparentOut ? [0, 0, 0, 0] : [fr, fg, fb]);
    for (let i = 0; i < pal.length; i++) {
      if (!used[i] || !visible[i]) continue;
      map[i] = palette.length;
      const k = pal[i];
      const rgb = [(k >> 16) & 255, (k >> 8) & 255, k & 255];
      palette.push(transparentOut ? [...rgb, 255] : rgb);
    }
    const data = new Uint8Array(n);
    forEachRow((r, src) => {
      const o = r * w;
      for (let c = 0; c < w; c++) data[o + c] = map[src(c)];
    });
    png = encode({ width: w, height: h, data, channels: 1, depth: 8, palette });
    format = 'indexed';
  } else {
    if (n > MAX_CROP_TRUECOLOR_PX) {
      throw new Error(
        `色が 256 を超える範囲は ${mpx(MAX_CROP_TRUECOLOR_PX)} 万ピクセルまで切り出せます（指定 ${mpx(n)} 万）。範囲を狭めてください。`,
      );
    }
    const ch = transparentOut ? 4 : 3;
    const data = new Uint8Array(n * ch);
    forEachRow((r, src) => {
      let o = r * w * ch;
      for (let c = 0; c < w; c++, o += ch) {
        const id = src(c);
        if (!visible[id]) {
          if (ch === 3) {
            data[o] = fr;
            data[o + 1] = fg;
            data[o + 2] = fb;
          }
          continue; // RGBA では透明のまま
        }
        const k = pal[id];
        data[o] = (k >> 16) & 255;
        data[o + 1] = (k >> 8) & 255;
        data[o + 2] = k & 255;
        if (ch === 4) data[o + 3] = 255;
      }
    });
    png = encode({ width: w, height: h, data, channels: ch, depth: 8 });
    format = ch === 4 ? 'rgba' : 'rgb';
  }
  const out = new Uint8Array(png.byteLength);
  out.set(png);
  return { png: out, format, colors, hasTransparency: transparentOut };
}
