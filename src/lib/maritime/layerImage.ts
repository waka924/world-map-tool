/**
 * 領海・EEZ の透過レイヤー画像（正距円筒、元画像と同じ大きさ、または計算グリッドの大きさ）。
 * クリスタなどで元の地図に重ねる用。塗りは所属国の色（領海 濃・接続水域 中・EEZ 淡）、外縁線と中間線つき。
 *
 * 色の組み合わせが 256 以下ならインデックスカラー（1 B/px）、超えれば RGBA で返す。
 */

import type { ColorRuns } from '../raster/runs';
import { MODE_OFF } from './compute';
import { OWNER_MASK, ZONE_SHIFT } from './zones';

export interface MaritimeStyle {
  territorial: boolean;
  contiguous: boolean;
  eez: boolean;
  median: boolean;
  /** 塗りの不透明度（0〜1） */
  opacity: number;
  /** この所属国だけを描く（null = すべて） */
  onlyOwner: number | null;
  /** 中間線の色（0xRRGGBB） */
  medianColor: number;
}

/** 塗りの濃さ（区分 1〜3。シェーダーと同じ値） */
export const ZONE_FILL_ALPHA = [0, 0.62, 0.42, 0.26];
/** 線の不透明度 */
export const LINE_ALPHA = 0.95;
/** 外縁線は所属国の色をこの割合で暗くする */
export const EDGE_DARKEN = 0.55;

export interface MaritimeGrid {
  gridW: number;
  gridH: number;
  scale: number;
  data: Uint16Array;
}

export interface LayerImageInput {
  runs: ColorRuns;
  runComp: Int32Array;
  bodyMode: Uint8Array;
  grid: MaritimeGrid;
  /** 所属国 ID → 0xRRGGBB */
  palette: Int32Array;
  /** 結果に現れる所属国 */
  owners: ArrayLike<number>;
}

export type LayerImage =
  | { kind: 'indexed'; width: number; height: number; data: Uint8Array; palette: number[][] }
  | { kind: 'rgba'; width: number; height: number; data: Uint8Array };

/** RGBA で書き出せる上限（約 6,700 万画素） */
export const MAX_LAYER_RGBA_PX = 64 * 1024 * 1024;

/** 表示設定で見える値か（見えなければ 0）。区分 0 は 0 */
export function visibleValue(v: number, st: MaritimeStyle): number {
  const z = v >>> ZONE_SHIFT;
  if (z === 0) return 0;
  if (z === 1 && !st.territorial) return 0;
  if (z === 2 && !st.contiguous) return 0;
  if (z === 3 && !st.eez) return 0;
  if (st.onlyOwner !== null && (v & OWNER_MASK) !== st.onlyOwner) return 0;
  return v;
}

/**
 * 透過レイヤーを作る。target = 'native' は元画像の大きさ、'grid' は計算グリッドの大きさ。
 * 値: -1 = ON の水面でない（線を引かない）, 0 = 見えない水面, それ以外 = 区分＋所属国。
 */
export function buildMaritimeLayer(input: LayerImageInput, style: MaritimeStyle, target: 'native' | 'grid'): LayerImage {
  const { runs, runComp, bodyMode, grid, palette } = input;
  const W = runs.width;
  const H = runs.height;
  const { gridW: GW, gridH: GH, scale: s, data } = grid;
  const outW = target === 'native' ? W : GW;
  const outH = target === 'native' ? H : GH;
  const n = outW * outH;
  const rs = runs.rowStart;
  const xs = runs.x;

  // --- 色の表（組み合わせ = 所属国 × [領海, 接続, EEZ, 外縁線] ＋ 中間線 ＋ 透明） ---
  const ownerList = Array.from(input.owners);
  const combos = ownerList.length * 4 + 2;
  const indexed = combos <= 256;
  if (!indexed && n > MAX_LAYER_RGBA_PX) {
    throw new Error(
      `所属国が多く（${ownerList.length} か国）インデックスカラーにできないため、RGBA で書き出せるのは ${Math.round(MAX_LAYER_RGBA_PX / 10000)} 万画素までです（この画像は ${Math.round(n / 10000)} 万画素）。「計算解像度で書き出す」を選んでください。`,
    );
  }
  const op = Math.max(0, Math.min(1, style.opacity));
  const rgbaOf = (owner: number, kind: number): [number, number, number, number] => {
    if (kind === 4) {
      const c = style.medianColor;
      return [(c >> 16) & 255, (c >> 8) & 255, c & 255, Math.round(LINE_ALPHA * 255)];
    }
    const c = palette[owner] ?? 0;
    let r = (c >> 16) & 255;
    let g = (c >> 8) & 255;
    let b = c & 255;
    if (kind === 3) {
      r = Math.round(r * EDGE_DARKEN);
      g = Math.round(g * EDGE_DARKEN);
      b = Math.round(b * EDGE_DARKEN);
      return [r, g, b, Math.round(LINE_ALPHA * 255)];
    }
    return [r, g, b, Math.round(ZONE_FILL_ALPHA[kind + 1] * op * 255)];
  };
  // スロット: 0 = 透明, 1 + i*4 + kind（kind 0〜2 = 塗り、3 = 外縁線）, 末尾 = 中間線
  const slotOfOwner = new Int32Array(OWNER_MASK + 1);
  ownerList.forEach((o, i) => (slotOfOwner[o & OWNER_MASK] = 1 + i * 4));
  const medianSlot = 1 + ownerList.length * 4;
  const raw: number[][] = [[0, 0, 0, 0]];
  for (const o of ownerList) for (let k = 0; k < 4; k++) raw.push(rgbaOf(o, k));
  raw.push(rgbaOf(0, 4));
  const cols = new Uint8Array(raw.length * 4);
  raw.forEach((c, i) => cols.set(c, i * 4));
  let palEntries: number[][] = [];
  let remap: Uint8Array | null = null;
  if (indexed) {
    // tRNS は先頭から順に当たるので、不透明でない色を前に並べ替える
    const order = raw.map((_, i) => i).sort((a, b) => Number(raw[a][3] === 255) - Number(raw[b][3] === 255) || a - b);
    remap = new Uint8Array(raw.length);
    order.forEach((src, dst) => (remap![src] = dst));
    palEntries = order.map((i) => raw[i]);
  }

  // --- 行ごとの値（-1 / 0 / 値）を 3 行ぶん回して線を判定する ---
  const rowVals = [new Int32Array(outW), new Int32Array(outW), new Int32Array(outW)];
  const fillRow = (y: number, out: Int32Array) => {
    out.fill(-1);
    if (y < 0 || y >= outH) return;
    if (target === 'native') {
      const base = Math.floor(y / s) * GW;
      const a1 = rs[y + 1];
      for (let r = rs[y]; r < a1; r++) {
        const b = runComp[r];
        if (b < 0 || bodyMode[b] === MODE_OFF) continue;
        const x1 = r + 1 < a1 ? xs[r + 1] : W;
        for (let x = xs[r]; x < x1; x++) out[x] = visibleValue(data[base + Math.floor(x / s)], style);
      }
    } else {
      // 計算グリッド：ON の水面を含むセル
      const py1 = Math.min(H, y * s + s);
      for (let py = y * s; py < py1; py++) {
        const a1 = rs[py + 1];
        for (let r = rs[py]; r < a1; r++) {
          const b = runComp[r];
          if (b < 0 || bodyMode[b] === MODE_OFF) continue;
          const x1 = r + 1 < a1 ? xs[r + 1] : W;
          const g1 = Math.floor((x1 - 1) / s);
          for (let gx = Math.floor(xs[r] / s); gx <= g1; gx++) if (out[gx] < 0) out[gx] = visibleValue(data[y * GW + gx], style);
        }
      }
    }
  };
  fillRow(-1, rowVals[0]);
  fillRow(0, rowVals[1]);

  const outIdx = indexed ? new Uint8Array(n) : null;
  const outRgba = indexed ? null : new Uint8Array(n * 4);
  const rank = (v: number) => (v === 0 ? 4 : v >>> ZONE_SHIFT);
  /** 隣の値 w から線の種類を決める（2 = 中間線、1 = 外縁線、0 = なし）。陸・OFF の水面（-1）には線を引かない */
  const lineFlag = (w: number, owner: number, rv: number) => (w < 0 ? 0 : w > 0 && (w & OWNER_MASK) !== owner ? 2 : rank(w) > rv ? 1 : 0);

  for (let y = 0; y < outH; y++) {
    const up = rowVals[0];
    const cur = rowVals[1];
    const down = rowVals[2];
    fillRow(y + 1, down);
    for (let x = 0; x < outW; x++) {
      const v = cur[x];
      if (v <= 0) continue;
      const owner = v & OWNER_MASK;
      const rv = rank(v);
      const f =
        lineFlag(cur[x > 0 ? x - 1 : outW - 1], owner, rv) |
        lineFlag(cur[x + 1 < outW ? x + 1 : 0], owner, rv) |
        lineFlag(up[x], owner, rv) |
        lineFlag(down[x], owner, rv);
      const kind = f & 2 && style.median ? 4 : f & 1 ? 3 : (v >>> ZONE_SHIFT) - 1;
      const slot = kind === 4 ? medianSlot : slotOfOwner[owner] + kind;
      if (outIdx) outIdx[y * outW + x] = remap![slot];
      else outRgba!.set(cols.subarray(slot * 4, slot * 4 + 4), (y * outW + x) * 4);
    }
    // 行を回す（上の行のバッファを次の下の行に使い回す）
    rowVals[0] = cur;
    rowVals[1] = down;
    rowVals[2] = up;
  }
  if (outIdx) return { kind: 'indexed', width: outW, height: outH, data: outIdx, palette: palEntries };
  return { kind: 'rgba', width: outW, height: outH, data: outRgba! };
}
