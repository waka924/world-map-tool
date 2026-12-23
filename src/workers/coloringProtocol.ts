import type { KindGuess, LineKind } from '../lib/coloring/lineMask';
import type { Segmentation, SegmentParams } from '../lib/coloring/segment';
import type { PngSourceInfo } from '../lib/png/decode';

/** 白地図塗り分けモード専用 Worker への要求（球面計測の analysisWorker とは完全に別） */
export type ColoringRequest =
  /** PNG を読み込む（file がなければ、お試し用の架空の白地図を作る） */
  | { id: number; type: 'load'; file: Blob | null }
  | { id: number; type: 'segment'; kind: LineKind; threshold: number; params: SegmentParams }
  | { id: number; type: 'colorize'; job: ColorizeJob }
  | { id: number; type: 'export'; job: ExportJob };

/** 区画ごとの配列は、どれも番号 1..count が添字（長さ count + 1） */
export interface ColorizeJob {
  segId: number;
  excluded: Uint8Array;
  group: Int32Array;
  /** 固定した色（−1 = なし） */
  pins: Int32Array;
  target: number;
  seed: number;
  minSharedBorderPx: number;
  /** いまの配色。ぶつからない所はそのまま残す */
  keep?: Int32Array;
  /** 別パターンを探す：この配色と違う結果になるまで seed を進める */
  differFrom?: Int32Array;
}

export type ColoringExportMode = 'fill' | 'composite' | 'unique';

export interface ExportJob {
  segId: number;
  mode: ColoringExportMode;
  /** 区画ごとの色 0xRRGGBB（−1 = 塗らない） */
  colors: Int32Array;
  spread: number;
  kind: LineKind;
  /** 合成のとき、透明な所を白にする */
  white: boolean;
}

export interface ColoringLoadResult {
  width: number;
  height: number;
  info: PngSourceInfo;
  guess: KindGuess;
  /** 線画（表示用。GPU にそのまま載せる） */
  bitmap: ImageBitmap;
}

export interface ColoringSegmentResult {
  segId: number;
  seg: Segmentation;
  ms: number;
}

export interface ColorizeResult {
  /** 区画ごとの色のスロット（−1 = 除外） */
  slots: Int32Array<ArrayBuffer>;
  /** 区画 → グラフの点（グループは 1 点、−1 = 除外） */
  nodeOf: Int32Array<ArrayBuffer>;
  /** 点ごとの隣の点 */
  adj: Int32Array[];
  edges: number;
  used: number;
  fallback: boolean;
  /** 同じ色に固定された隣どうし（区画の番号） */
  pinConflicts: [number, number][];
  seed: number;
}

export type ColoringResponse =
  | { id: number; type: 'progress'; ratio: number }
  | { id: number; type: 'result'; result: unknown }
  | { id: number; type: 'error'; message: string };
