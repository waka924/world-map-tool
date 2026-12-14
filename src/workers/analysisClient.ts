import type { BoundarySubject } from '../lib/coast/boundary';
import type { LatLon } from '../lib/geo/coords';
import type { MaritimeParams } from '../lib/maritime/compute';
import type { MaritimeStyle } from '../lib/maritime/layerImage';
import type { ColorRole } from '../lib/model';
import type { ProjectionExportMeta } from '../lib/geo/projectionMeta';
import type { ReprojectOptions } from '../lib/raster/reproject';
import type {
  ColorBoundsResult,
  CropLayerResult,
  AllBordersResult,
  AnalysisRequest,
  AnalysisResponse,
  BoundaryExtractResult,
  BoundaryMeasureResult,
  EncodePngResult,
  ExtentResult,
  LoadLayerResult,
  MaritimeCoastsResult,
  MaritimeComputeResult,
  MaritimeLayerResult,
  PixelResult,
  ProgressStage,
  ReprojLoadResult,
  ReprojRunMode,
  ReprojRunResult,
  RegionsResult,
  TileResult,
  LandResult,
  WaterAtResult,
  WaterMaskResult,
  WaterResult,
} from './analysisProtocol';

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

export type ProgressHandler = (stage: ProgressStage, ratio: number | null) => void;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  onProgress?: ProgressHandler;
}

let worker: Worker | null = null;
const resetListeners = new Set<() => void>();

/** Worker が落ちて作り直されたときに呼ばれる（Worker 内のデータはすべて失われている） */
export function onAnalysisWorkerReset(f: () => void): () => void {
  resetListeners.add(f);
  return () => resetListeners.delete(f);
}
let nextId = 1;
const pending = new Map<number, Pending>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./analysisWorker.ts', import.meta.url), {
    type: 'module',
  });
  worker.onmessage = (e: MessageEvent<AnalysisResponse>) => {
    const msg = e.data;
    const p = pending.get(msg.id);
    if (!p) return;
    if (msg.type === 'progress') {
      p.onProgress?.(msg.stage, msg.ratio);
      return;
    }
    pending.delete(msg.id);
    if (msg.type === 'result') p.resolve(msg.result);
    else p.reject(new Error(msg.message));
  };
  worker.onerror = (e) => {
    e.preventDefault();
    const err = new Error(`解析 Worker が停止しました（${e.message || 'メモリ不足の可能性があります'}）。`);
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    worker?.terminate();
    worker = null;
    // 作り直した Worker には画像のデータがないので、使う側に知らせる
    for (const f of resetListeners) f();
  };
  return worker;
}

function call<T>(req: DistributiveOmit<AnalysisRequest, 'id'>, transfer: Transferable[] = [], onProgress?: ProgressHandler): Promise<T> {
  const w = getWorker();
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, {
      resolve: resolve as (v: unknown) => void,
      reject,
      onProgress,
    });
    w.postMessage({ ...req, id } as AnalysisRequest, transfer);
  });
}

// ---------------------------------------------------------------------------
// レイヤー（画像）の読み込みと参照
// ---------------------------------------------------------------------------

/**
 * PNG を常駐 Worker でデコード・インデックス化して保持させる。
 * File（Blob）はハンドルだけが渡り、バイト列はメインスレッドで読まない。
 */
export function loadLayerInWorker(
  layerId: string,
  file: Blob,
  role: 'target' | 'overlay',
  onProgress?: ProgressHandler,
): Promise<LoadLayerResult> {
  return call<LoadLayerResult>({ type: 'loadLayer', layerId, file, role }, [], onProgress);
}

export function dropLayerInWorker(layerId: string): Promise<void> {
  return call<void>({ type: 'dropLayer', layerId });
}

export function hasLayerInWorker(layerId: string): Promise<boolean> {
  return call<boolean>({ type: 'hasLayer', layerId });
}

/** インデックスの矩形を 1 枚ぶん受け取る（転送なのでコピーなし） */
export function fetchTile(layerId: string, x0: number, y0: number, w: number, h: number): Promise<TileResult> {
  return call<TileResult>({ type: 'tile', layerId, x0, y0, w, h });
}

export function pixelInWorker(layerId: string, x: number, y: number): Promise<PixelResult> {
  return call<PixelResult>({ type: 'pixel', layerId, x, y });
}

export function computeExtent(imageId: string, key: number, center: [number, number, number]): Promise<ExtentResult> {
  return call<ExtentResult>({ type: 'extent', imageId, key, center });
}

// ---------------------------------------------------------------------------
// 水塊・境界
// ---------------------------------------------------------------------------

export function labelWater(
  imageId: string,
  version: number,
  roles: [number, ColorRole][],
  onProgress?: ProgressHandler,
): Promise<WaterResult> {
  return call<WaterResult>({ type: 'labelWater', imageId, version, roles }, [], onProgress);
}

export function waterAtPixel(imageId: string, version: number, x: number, y: number): Promise<WaterAtResult> {
  return call<WaterAtResult>({ type: 'waterAt', imageId, version, x, y });
}

export function extractBoundary(
  imageId: string,
  waterVersion: number,
  regionVersion: number,
  subject: BoundarySubject,
  kinds: Uint8Array<ArrayBuffer>,
  onProgress?: ProgressHandler,
): Promise<BoundaryExtractResult> {
  return call<BoundaryExtractResult>(
    {
      type: 'boundaryExtract',
      imageId,
      waterVersion,
      regionVersion,
      subject,
      kinds,
    },
    [kinds.buffer],
    onProgress,
  );
}

export function measureBoundary(
  extractId: number,
  epsRad: number,
  polygon: LatLon[] | null,
  onProgress?: ProgressHandler,
): Promise<BoundaryMeasureResult> {
  return call<BoundaryMeasureResult>({ type: 'boundaryMeasure', extractId, epsRad, polygon }, [], onProgress);
}

/** 画像上のすべての隣接国ペアの国境長（重複なし） */
export function measureAllBorders(
  imageId: string,
  waterVersion: number,
  epsRad: number,
  onProgress?: ProgressHandler,
): Promise<AllBordersResult> {
  return call<AllBordersResult>({ type: 'allBorders', imageId, waterVersion, epsRad }, [], onProgress);
}

/** 海域区分マップの PNG を Worker でデコードする（File はハンドルだけが渡る） */
export function loadRegionMap(version: number, file: Blob): Promise<RegionsResult> {
  return call<RegionsResult>({ type: 'loadRegions', version, file });
}

export function clearRegionMap(): Promise<void> {
  return call<void>({ type: 'clearRegions' });
}

export function encodePngInWorker(rgba: Uint8Array<ArrayBuffer>, width: number, height: number): Promise<EncodePngResult> {
  return call<EncodePngResult>({ type: 'encodePng', rgba, width, height }, [rgba.buffer]);
}

/** 逆投影：外部ソフトで描き込んだ図法画像を Worker に読み込ませる（バイト列はメインスレッドで読まない） */
export function loadEditedInWorker(file: Blob, onProgress?: ProgressHandler): Promise<ReprojLoadResult> {
  return call<ReprojLoadResult>({ type: 'reprojLoad', file }, [], onProgress);
}

export function dropEditedInWorker(): Promise<void> {
  return call<void>({ type: 'reprojDrop' });
}

/** 逆投影：保持している図法画像を正距円筒へ戻す */
export function reprojectInWorker(
  req: {
    meta: ProjectionExportMeta;
    outW: number;
    outH: number;
    options: ReprojectOptions;
    mode: ReprojRunMode;
    baseLayerId?: string | null;
  },
  onProgress?: ProgressHandler,
): Promise<ReprojRunResult> {
  return call<ReprojRunResult>({ type: 'reprojRun', ...req }, [], onProgress);
}

export function colorBoundsInWorker(imageId: string, key: number): Promise<ColorBoundsResult> {
  return call<ColorBoundsResult>({ type: 'colorBounds', imageId, key });
}

export function cropLayerInWorker(req: {
  layerId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  hiddenKeys: number[];
  isolateKey: number | null;
  fill: number | null;
  output: 'png' | 'rgba';
}): Promise<CropLayerResult> {
  return call<CropLayerResult>({ type: 'cropLayer', ...req });
}

export function maritimeCoastsInWorker(imageId: string, waterVersion: number): Promise<MaritimeCoastsResult> {
  return call<MaritimeCoastsResult>({ type: 'maritimeCoasts', imageId, waterVersion });
}

export function computeMaritimeInWorker(
  req: {
    imageId: string;
    waterVersion: number;
    version: number;
    bodyMode: Uint8Array<ArrayBuffer>;
    params: MaritimeParams;
    landIncludeExcluded: boolean;
  },
  onProgress?: ProgressHandler,
): Promise<MaritimeComputeResult> {
  return call<MaritimeComputeResult>({ type: 'maritimeCompute', ...req }, [], onProgress);
}

export function maritimeLayerInWorker(
  version: number,
  style: MaritimeStyle,
  target: 'native' | 'grid',
  onProgress?: ProgressHandler,
): Promise<MaritimeLayerResult> {
  return call<MaritimeLayerResult>({ type: 'maritimeLayer', version, style, target }, [], onProgress);
}

export function dropMaritimeInWorker(): Promise<void> {
  return call<void>({ type: 'maritimeDrop' });
}

export function waterMaskInWorker(imageId: string, version: number, bodyId: number, layerId: string): Promise<WaterMaskResult> {
  return call<WaterMaskResult>({ type: 'waterMask', imageId, version, bodyId, layerId });
}

export function dropWaterMaskInWorker(): Promise<void> {
  return call<void>({ type: 'waterMaskDrop' });
}

export function labelLandInWorker(
  imageId: string,
  waterVersion: number,
  includeExcluded: boolean,
  onProgress?: ProgressHandler,
): Promise<LandResult> {
  return call<LandResult>({ type: 'labelLand', imageId, waterVersion, includeExcluded }, [], onProgress);
}

export function landAtInWorker(
  imageId: string,
  waterVersion: number,
  includeExcluded: boolean,
  x: number,
  y: number,
): Promise<WaterAtResult> {
  return call<WaterAtResult>({ type: 'landAt', imageId, waterVersion, includeExcluded, x, y });
}

export function landMaskInWorker(
  imageId: string,
  waterVersion: number,
  includeExcluded: boolean,
  bodyId: number,
  layerId: string,
): Promise<WaterMaskResult> {
  return call<WaterMaskResult>({ type: 'landMask', imageId, waterVersion, includeExcluded, bodyId, layerId });
}
