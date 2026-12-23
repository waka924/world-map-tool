import type { LineKind } from '../lib/coloring/lineMask';
import type { SegmentParams } from '../lib/coloring/segment';
import type {
  ColoringLoadResult,
  ColoringRequest,
  ColoringResponse,
  ColoringSegmentResult,
  ColorizeJob,
  ColorizeResult,
  ExportJob,
} from './coloringProtocol';

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  onProgress?: (ratio: number) => void;
}

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();
const resetListeners = new Set<() => void>();

/** Worker が落ちて作り直されるときに呼ばれる（読み込んだ白地図は失われている） */
export function onColoringWorkerReset(f: () => void): void {
  resetListeners.add(f);
}

/** 初めて白地図を開くときに起動する */
function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./coloringWorker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<ColoringResponse>) => {
    const msg = e.data;
    const p = pending.get(msg.id);
    if (!p) return;
    if (msg.type === 'progress') {
      p.onProgress?.(msg.ratio);
      return;
    }
    pending.delete(msg.id);
    if (msg.type === 'result') p.resolve(msg.result);
    else p.reject(new Error(msg.message));
  };
  worker.onerror = (e) => {
    e.preventDefault();
    const err = new Error(`塗り分け用の Worker が停止しました（${e.message || 'メモリ不足の可能性があります'}）。`);
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    worker?.terminate();
    worker = null;
    for (const f of resetListeners) f();
  };
  return worker;
}

function call<T>(req: DistributiveOmit<ColoringRequest, 'id'>, onProgress?: (ratio: number) => void): Promise<T> {
  const w = getWorker();
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
    w.postMessage({ ...req, id } as ColoringRequest);
  });
}

export const coloringWorker = {
  load: (file: Blob | null) => call<ColoringLoadResult>({ type: 'load', file }),
  segment: (kind: LineKind, threshold: number, params: SegmentParams) =>
    call<ColoringSegmentResult>({ type: 'segment', kind, threshold, params }),
  colorize: (job: ColorizeJob) => call<ColorizeResult>({ type: 'colorize', job }),
  exportPng: (job: ExportJob, onProgress?: (ratio: number) => void) => call<Uint8Array<ArrayBuffer>>({ type: 'export', job }, onProgress),
};
