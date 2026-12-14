import type { ImageStats } from '../lib/analysis/colorStats';
import type { BoundarySubject, GroupMeasure } from '../lib/coast/boundary';
import type { BorderPairRow } from '../lib/coast/borders';
import type { WaterBody } from '../lib/coast/water';
import type { LandMassStats } from '../lib/land/landLabels';
import type { MaritimeParams } from '../lib/maritime/compute';
import type { MaritimeStyle } from '../lib/maritime/layerImage';
import type { LatLon } from '../lib/geo/coords';
import type { ColorRole } from '../lib/model';
import type { PngSourceInfo } from '../lib/png/decode';
import type { IndexArray, IndexBits } from '../lib/raster/indexer';
import type { ProjectionExportMeta } from '../lib/geo/projectionMeta';
import type { ReprojectOptions } from '../lib/raster/reproject';
import type { CropRect } from '../lib/raster/cropGuide';

/**
 * 常駐 Worker への要求。
 * 画素データ（インデックス・ラン・海域区分マップ）はすべて Worker が持ち、UI スレッドからは軽いコマンドだけを送る。
 */
export type AnalysisRequest =
  /** PNG を Worker 内でデコードして 1 パスでインデックス化し、保持する（file は Blob ハンドルなのでコピーされない） */
  | {
      id: number;
      type: 'loadLayer';
      layerId: string;
      file: Blob;
      role: 'target' | 'overlay';
    }
  | { id: number; type: 'dropLayer'; layerId: string }
  | { id: number; type: 'hasLayer'; layerId: string }
  /** インデックスの矩形（GPU のタイル 1 枚ぶん）を切り出す。結果は転送される */
  | {
      id: number;
      type: 'tile';
      layerId: string;
      x0: number;
      y0: number;
      w: number;
      h: number;
    }
  /** 画素の ID と色（GPU から読めないときの予備） */
  | { id: number; type: 'pixel'; layerId: string; x: number; y: number }
  /** 図法ビューの自動フィット用：その色の領域の中心 C からの最大中心角 */
  | {
      id: number;
      type: 'extent';
      imageId: string;
      key: number;
      center: [number, number, number];
    }
  /** 水塊のラベリング。roles は領土以外の役割の色だけ */
  | {
      id: number;
      type: 'labelWater';
      imageId: string;
      version: number;
      roles: [number, ColorRole][];
    }
  | {
      id: number;
      type: 'waterAt';
      imageId: string;
      version: number;
      x: number;
      y: number;
    }
  /** 種別つき境界の抽出。kinds[水塊番号] = 0 海 / 1 湖。同じ条件の抽出結果は再利用する */
  | {
      id: number;
      type: 'boundaryExtract';
      imageId: string;
      waterVersion: number;
      regionVersion: number;
      subject: BoundarySubject;
      kinds: Uint8Array<ArrayBuffer>;
    }
  | {
      id: number;
      type: 'boundaryMeasure';
      extractId: number;
      epsRad: number;
      polygon: LatLon[] | null;
    }
  /** 画像上のすべての隣接国ペアの国境長 */
  | {
      id: number;
      type: 'allBorders';
      imageId: string;
      waterVersion: number;
      epsRad: number;
    }
  /** 海域区分マップ（PNG）を Worker でデコードして保持する */
  | { id: number; type: 'loadRegions'; version: number; file: Blob }
  | { id: number; type: 'clearRegions' }
  | {
      id: number;
      type: 'encodePng';
      rgba: Uint8Array<ArrayBuffer>;
      width: number;
      height: number;
    }
  /** 色の外接矩形（元画像 px。日付変更線をまたぐときは x + w > W） */
  | { id: number; type: 'colorBounds'; imageId: string; key: number }
  /** 元画像の範囲を拡縮なしで切り出す（x + w > W なら右端から左端へ回り込む） */
  | {
      id: number;
      type: 'cropLayer';
      layerId: string;
      x: number;
      y: number;
      w: number;
      h: number;
      /** 透明にする色（0xRRGGBB） */
      hiddenKeys: number[];
      /** これ以外の色を透明にする */
      isolateKey: number | null;
      /** 透明な部分を塗る背景色（0xRRGGBB）。null なら透明のまま */
      fill: number | null;
      /** png: Worker で PNG にする / rgba: 重ね描きを合成するため RGBA を返す */
      output: 'png' | 'rgba';
    }
  /** 水塊ごとの沿岸国数 */
  | { id: number; type: 'maritimeCoasts'; imageId: string; waterVersion: number }
  /** 領海・接続水域・EEZ を計算して保持する（GPU へは tile で layerId のタイルを取りに来る） */
  | {
      id: number;
      type: 'maritimeCompute';
      imageId: string;
      waterVersion: number;
      version: number;
      /** 水塊番号 → 0: OFF, 1: 標準, 2: 全面中間線 */
      bodyMode: Uint8Array<ArrayBuffer>;
      params: MaritimeParams;
      /** 小島（岩）の判定に使う陸塊に未所属地を含めるか（大陸・島タブの設定。ラベリングを共有する） */
      landIncludeExcluded: boolean;
    }
  /** 透過レイヤー PNG（正距円筒）を作る */
  | { id: number; type: 'maritimeLayer'; version: number; style: MaritimeStyle; target: 'native' | 'grid' }
  /** 逆投影：外部ソフトで描き込んだ図法画像を Worker でデコードして保持する（1 枚だけ。file は Blob ハンドル） */
  | { id: number; type: 'reprojLoad'; file: Blob }
  | { id: number; type: 'reprojDrop' }
  /**
   * 逆投影：保持している図法画像を outW × outH の正距円筒へ戻す。
   * preview は ImageBitmap（プリマルチプライ）、それ以外は帯ごとに圧縮した PNG を返す。
   * patch = 描かれる範囲だけ / full = 全体の透過レイヤー / composite = ベースマップ（baseLayerId）に重ねる
   */
  | {
      id: number;
      type: 'reprojRun';
      meta: ProjectionExportMeta;
      outW: number;
      outH: number;
      options: ReprojectOptions;
      mode: ReprojRunMode;
      baseLayerId?: string | null;
    }
  /** 保持している結果を捨てる */
  | { id: number; type: 'maritimeDrop' }
  /** 水塊 1 つのビットマスク（選択ハイライト用）を作って保持する（GPU へは tile で layerId のタイルを取りに来る） */
  | { id: number; type: 'waterMask'; imageId: string; version: number; bodyId: number; layerId: string }
  /** 保持しているマスクを捨てる（水塊・陸塊とも） */
  | { id: number; type: 'waterMaskDrop' }
  /** 陸塊（大陸・島）をラベリングして保持する（水塊の判定 waterVersion と同じ役割で。EEZ の小島判定と共有） */
  | { id: number; type: 'labelLand'; imageId: string; waterVersion: number; includeExcluded: boolean }
  /** ピクセル (x, y) の陸塊番号 */
  | { id: number; type: 'landAt'; imageId: string; waterVersion: number; includeExcluded: boolean; x: number; y: number }
  /** 陸塊 1 つのビットマスク（選択ハイライト用）。水塊のマスクと同じ形で保持し、tile で取りに来る */
  | {
      id: number;
      type: 'landMask';
      imageId: string;
      waterVersion: number;
      includeExcluded: boolean;
      bodyId: number;
      layerId: string;
    };

export interface LoadLayerResult {
  width: number;
  height: number;
  info: PngSourceInfo;
  bits: IndexBits;
  colorCount: number;
  /** ID → 0xRRGGBB（[0] = -1） */
  palette: Int32Array<ArrayBuffer>;
  /** 計測対象レイヤーのみ */
  stats: ImageStats | null;
  /** 水塊・境界の解析データ（ラン表現）を作れなかった理由 */
  runsError?: string;
  timings: { read: number; decode: number; index: number };
}

export interface TileResult {
  data: IndexArray;
}

export interface PixelResult {
  id: number;
  /** 0xRRGGBB（透過・範囲外は -1） */
  key: number;
}

export interface ExtentResult {
  maxAngle: number | null;
}

export interface WaterResult {
  version: number;
  bodies: WaterBody[];
}

export interface WaterAtResult {
  id: number;
}

/** 陸塊のラベリング結果（列ごとの型付き配列。転送される） */
export interface LandResult {
  waterVersion: number;
  includeExcluded: boolean;
  stats: LandMassStats;
  ms: number;
}

/** 水塊のマスク（画素は Worker が持ち、R8UI のタイルとして layerId で取りに来る） */
export interface WaterMaskResult {
  layerId: string;
  bodyId: number;
  /** 外接矩形（px）。経度方向は x0 から右へ巡回して w 画素 */
  x0: number;
  y0: number;
  w: number;
  h: number;
  /** 1 行のバイト数（横 8 画素で 1 バイト） */
  byteW: number;
  pixelCount: number;
}

export interface BoundaryExtractResult {
  extractId: number;
  edgeCount: number;
}

export interface BoundaryMeasureResult {
  groups: GroupMeasure[];
}

export interface AllBordersResult {
  pairs: BorderPairRow[];
}

export interface RegionColor {
  key: number;
  count: number;
  /** 単位球上の面積（sr） */
  areaUnit: number;
}

export interface RegionsResult {
  width: number;
  height: number;
  colors: RegionColor[];
}

export interface EncodePngResult {
  png: Uint8Array<ArrayBuffer>;
}

export type ReprojRunMode = 'preview' | 'patch' | 'full' | 'composite';

export interface ReprojLoadResult {
  width: number;
  height: number;
  info: PngSourceInfo;
  /** 完全透明・半透明の画素数 */
  transparentPixels: number;
  partialPixels: number;
}

export interface ReprojRunResult {
  mode: ReprojRunMode;
  /** 正距円筒の全体の大きさ */
  outW: number;
  outH: number;
  /** 書き出した範囲（出力 px。経度方向は x + w > outW で回り込む）。preview は全体 */
  rect: CropRect;
  /** 描かれた画素（α > 0）の数 */
  drawn: number;
  ms: number;
  png?: Uint8Array<ArrayBuffer>;
  bitmap?: ImageBitmap;
}

export interface ColorBoundsResult {
  rect: { x: number; y: number; w: number; h: number } | null;
}

export interface CropLayerResult {
  /** output = 'png' のとき */
  png?: Uint8Array<ArrayBuffer>;
  /** output = 'rgba' のとき（非プリマルチプライ） */
  rgba?: Uint8Array<ArrayBuffer>;
  /** PNG の形式 */
  format: 'indexed' | 'rgb' | 'rgba';
  /** 切り出し範囲に現れた（透明でない）色の数 */
  colors: number;
  /** 透明なピクセルがあったか */
  hasTransparency: boolean;
}

export interface MaritimeCoastsResult {
  waterVersion: number;
  /** 水塊番号 → 沿岸国の数 */
  counts: Int32Array<ArrayBuffer>;
}

export interface MaritimeComputeResult {
  version: number;
  /** GPU に載せるときのレイヤー ID（tile で取りに来る） */
  layerId: string;
  gridW: number;
  gridH: number;
  scale: number;
  owners: Int32Array<ArrayBuffer>;
  ownerAreas: Float64Array<ArrayBuffer>;
  highSeasArea: number;
  totalArea: number;
  seedCount: number;
  rockSeedCount: number;
  rockIslands: number;
  bands: number;
  peakWorkBytes: number;
  ms: number;
}

export interface MaritimeLayerResult {
  png: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
  kind: 'indexed' | 'rgba';
}

/** 長い処理の段階 */
export type ProgressStage =
  | 'read'
  | 'decode'
  | 'index'
  | 'extract'
  | 'chains'
  | 'simplify'
  | 'water'
  | 'land'
  | 'pairs'
  | 'maritimeSeeds'
  | 'maritimeZones'
  | 'maritimeArea'
  | 'maritimeLayer'
  | 'reprojectScan'
  | 'reproject';

export type AnalysisResponse =
  | { id: number; type: 'progress'; stage: ProgressStage; ratio: number | null }
  | { id: number; type: 'result'; result: unknown }
  | { id: number; type: 'error'; message: string };
