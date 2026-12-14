/**
 * レイヤーの GPU への転送（Worker のインデックス → TEXTURE_2D_ARRAY のタイル）。
 *
 * Worker に 1 タイルずつ切り出してもらい（転送なのでコピーなし）、texSubImage3D で流し込んだら手放す。
 * 次のタイルの切り出しを先に頼んでおき、転送と切り出しを重ねる（同時に持つのは最大 2 タイル）。
 */

import type { TileGrid } from '../../lib/raster/tileGrid';
import { tileRect } from '../../lib/raster/tileGrid';
import { fetchTile } from '../../workers/analysisClient';
import type { IndexedLayerSource, MapRenderer } from './glRenderer';

type ProgressFn = (done: number, total: number) => void;

interface Inflight {
  promise: Promise<UploadResult | null>;
  cancelled: boolean;
  listeners: Set<ProgressFn>;
}

export interface UploadResult {
  grid: TileGrid;
  ms: number;
}

let renderer: MapRenderer | null = null;
const inflight = new Map<string, Inflight>();
/** GPU に載せられなかったレイヤー（同じエラーを繰り返さない） */
const failed = new Set<string>();
/** ストアに載る前（読み込み中）のレイヤー。地図のテクスチャ同期で消さない */
const pinned = new Set<string>();

export function registerLayerRenderer(r: MapRenderer | null): void {
  renderer = r;
  if (r) {
    r.onRestored = (entries) => {
      // GPU の状態は作り直されたので、失敗の記録も捨てて載せ直す
      failed.clear();
      for (const [id, src] of entries) void ensureLayerUploaded(id, src).catch(() => undefined);
    };
  }
}

export function layerRenderer(): MapRenderer | null {
  return renderer;
}

export function isUploading(id: string): boolean {
  return inflight.has(id);
}

export function pinLayer(id: string): void {
  pinned.add(id);
}

export function unpinLayer(id: string): void {
  pinned.delete(id);
}

export function isPinned(id: string): boolean {
  return pinned.has(id);
}

export function hasUploadFailed(id: string): boolean {
  return failed.has(id);
}

export function cancelUpload(id: string): void {
  const f = inflight.get(id);
  if (f) f.cancelled = true;
}

/** GPU の上限（コンソールの診断表示用） */
export function gpuLimits(): { maxTextureSize: number; maxArrayLayers: number } | null {
  return renderer ? { maxTextureSize: renderer.maxTextureSize, maxArrayLayers: renderer.maxArrayLayers } : null;
}

/**
 * レイヤーのタイルをすべて GPU に載せる。描画の準備ができていなければ null。
 * 同じレイヤーを転送中なら、その完了を待つ（進捗も受け取れる）。
 */
export function ensureLayerUploaded(id: string, src: IndexedLayerSource, onProgress?: ProgressFn): Promise<UploadResult | null> {
  const r = renderer;
  // コンテキストが失われている間は何もしない（復帰時に onRestored から載せ直す）
  if (!r || r.isLost) return Promise.resolve(null);
  const cur = inflight.get(id);
  if (cur && !cur.cancelled) {
    if (onProgress) cur.listeners.add(onProgress);
    return cur.promise;
  }
  if (r.isComplete(id)) return Promise.resolve({ grid: r.gridOf(id)!, ms: 0 });

  const entry: Inflight = { promise: Promise.resolve(null), cancelled: false, listeners: new Set(onProgress ? [onProgress] : []) };
  entry.promise = (async () => {
    const t0 = performance.now();
    const grid = r.createLayer(id, src);
    const n = grid.layers;
    const req = (k: number) => {
      const rect = tileRect(grid, k);
      return fetchTile(id, rect.x0, rect.y0, rect.w, rect.h);
    };
    let next = req(0);
    for (let k = 0; k < n; k++) {
      const { data } = await next;
      if (entry.cancelled || renderer !== r || !r.has(id)) return null;
      if (k + 1 < n) next = req(k + 1);
      r.uploadTile(id, k, data);
      for (const f of entry.listeners) f(k + 1, n);
    }
    return { grid, ms: performance.now() - t0 };
  })()
    .catch((e: unknown) => {
      if (r.isLost) return null; // 転送中にコンテキストが失われた
      failed.add(id);
      if (renderer === r) r.remove(id);
      throw e;
    })
    .finally(() => {
      if (inflight.get(id) === entry) inflight.delete(id);
    });
  inflight.set(id, entry);
  return entry.promise;
}
