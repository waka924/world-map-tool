/// <reference lib="webworker" />
import { colorGraph } from '../lib/coloring/colorize';
import { buildRegionGraph } from '../lib/coloring/graph';
import { buildLineMask, guessLineKind, type Rgba } from '../lib/coloring/lineMask';
import { readPhysChunk, withPhysChunk } from '../lib/coloring/pngResolution';
import { renderCompositeRows, renderFillRows } from '../lib/coloring/render';
import { sampleBlankMap } from '../lib/coloring/sample';
import { segmentRegions, UNREACHED, type Segmentation } from '../lib/coloring/segment';
import { decodePngToRgba, type PngSourceInfo } from '../lib/png/decode';
import { PngStreamEncoder } from '../lib/png/pngStream';
import type {
  ColoringLoadResult,
  ColoringRequest,
  ColoringResponse,
  ColoringSegmentResult,
  ColorizeJob,
  ColorizeResult,
  ExportJob,
} from './coloringProtocol';

/**
 * 白地図塗り分けモード専用の Worker。線画の画素と区画の抽出結果を 1 枚ぶんだけ持つ。
 */
const ctx = self as unknown as DedicatedWorkerGlobalScope;

let image: Rgba | null = null;
let phys: Uint8Array | null = null;
let current: { id: number; seg: Segmentation } | null = null;
let nextSegId = 1;

async function load(file: Blob | null): Promise<ColoringLoadResult> {
  image = null;
  current = null;
  phys = null;
  let info: PngSourceInfo = { bitDepth: 8, colorType: 'rgba', hasIccProfile: false };
  let rgba: Uint8Array;
  let width: number;
  let height: number;
  if (file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    phys = readPhysChunk(bytes);
    ({ width, height, rgba, info } = decodePngToRgba(bytes));
  } else {
    ({ width, height } = { width: 1800, height: 1300 });
    rgba = sampleBlankMap(width, height).data as Uint8Array;
  }
  image = { width, height, data: rgba };
  const pixels = new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.length), width, height);
  const bitmap = await createImageBitmap(pixels, { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' });
  return { width, height, info, guess: guessLineKind(image), bitmap };
}

function needImage(): Rgba {
  if (!image) throw new Error('白地図が読み込まれていません。PNG を開き直してください。');
  return image;
}

function needSeg(segId: number): Segmentation {
  if (!current || current.id !== segId) throw new Error('区画の抽出結果が古くなっています。');
  return current.seg;
}

function segment(req: Extract<ColoringRequest, { type: 'segment' }>): ColoringSegmentResult {
  const img = needImage();
  const t0 = performance.now();
  current = null;
  const seg = segmentRegions(buildLineMask(img, req.kind, req.threshold), img.width, img.height, req.params);
  current = { id: nextSegId++, seg };
  return { segId: current.id, seg, ms: performance.now() - t0 };
}

function colorize(job: ColorizeJob): ColorizeResult {
  const seg = needSeg(job.segId);
  const g = buildRegionGraph({
    count: seg.count,
    area: seg.area,
    contacts: seg.contacts,
    excluded: job.excluded,
    group: job.group,
    minSharedBorderPx: job.minSharedBorderPx,
  });
  // 区画ごとの指定 → 点ごと（グループでは、いちばん広い区画のいまの色を引き継ぐ）
  const pins = new Int32Array(g.n).fill(-1);
  const keep = new Int32Array(g.n).fill(-1);
  const head = new Int32Array(g.n);
  for (let r = 1; r <= seg.count; r++) {
    const v = g.nodeOf[r];
    if (v < 0) continue;
    if (!head[v] || seg.area[r] > seg.area[head[v]]) head[v] = r;
    if (job.pins[r] >= 0) pins[v] = job.pins[r];
  }
  if (job.keep) for (let v = 0; v < g.n; v++) keep[v] = job.keep[head[v]];
  const toRegions = (colors: Int32Array) => {
    const slots = new Int32Array(seg.count + 1).fill(-1);
    for (let r = 1; r <= seg.count; r++) if (g.nodeOf[r] >= 0) slots[r] = colors[g.nodeOf[r]];
    return slots;
  };
  let seed = job.seed;
  for (let tries = 0; ; tries++, seed++) {
    const c = colorGraph({ adj: g.adj, area: g.area, pins, target: job.target, seed, keep: job.keep && keep });
    const slots = toRegions(c.colors);
    const same = job.differFrom !== undefined && slots.every((s, r) => s === job.differFrom![r]);
    if (same && tries < 20) continue;
    return {
      slots,
      nodeOf: g.nodeOf,
      adj: g.adj,
      edges: g.edges,
      used: c.used,
      fallback: c.fallback,
      pinConflicts: c.pinConflicts.map(([a, b]) => [head[a], head[b]]),
      seed,
    };
  }
}

async function exportPng(job: ExportJob, progress: (ratio: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const seg = needSeg(job.segId);
  const img = needImage();
  const { width, height } = seg;
  const enc = new PngStreamEncoder(width, height);
  const band = Math.max(1, Math.min(height, Math.floor((8 * 1024 * 1024) / (width * 4))));
  const out = new Uint8Array(width * band * 4);
  // 区画別ユニーク色は、境界線を残さず「いちばん近い区画」の色で埋める
  const spec = { colors: job.colors, spread: job.mode === 'unique' ? UNREACHED - 1 : job.spread };
  for (let y = 0; y < height; y += band) {
    const rows = Math.min(band, height - y);
    if (job.mode === 'composite') renderCompositeRows(seg, img, job.kind, spec, job.white, y, rows, out);
    else renderFillRows(seg, spec, y, rows, out);
    await enc.addRows(out, rows);
    progress((y + rows) / height);
  }
  return withPhysChunk(await enc.finish(), phys);
}

async function handle(req: ColoringRequest): Promise<{ result: unknown; transfer: Transferable[] }> {
  switch (req.type) {
    case 'load': {
      const r = await load(req.file);
      return { result: r, transfer: [r.bitmap] };
    }
    case 'segment':
      return { result: segment(req), transfer: [] };
    case 'colorize':
      return { result: colorize(req.job), transfer: [] };
    case 'export': {
      const png = await exportPng(req.job, (ratio) => ctx.postMessage({ id: req.id, type: 'progress', ratio } satisfies ColoringResponse));
      return { result: png, transfer: [png.buffer] };
    }
  }
}

// 1 件ずつ順に処理する（読み込みや圧縮の待ち時間に、次の要求が割り込まないように）
let queue: Promise<void> = Promise.resolve();
ctx.onmessage = (e: MessageEvent<ColoringRequest>) => {
  const req = e.data;
  queue = queue.then(async () => {
    try {
      const { result, transfer } = await handle(req);
      ctx.postMessage({ id: req.id, type: 'result', result } satisfies ColoringResponse, transfer);
    } catch (err) {
      ctx.postMessage({ id: req.id, type: 'error', message: (err as Error).message } satisfies ColoringResponse);
    }
  });
};
