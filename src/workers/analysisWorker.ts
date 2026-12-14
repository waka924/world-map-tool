import { encode } from 'fast-png';
import { regionMaxAngleRuns } from '../lib/analysis/extent';
import {
  buildGroupChains,
  extractClassifiedEdges,
  simplifyGroupChains,
  type ClassifiedEdges,
  type GroupMeasure,
  type RawGroupChains,
} from '../lib/coast/boundary';
import { buildAllBorderPieces, measureAllBorderPieces, type AllBorderPieces } from '../lib/coast/borders';
import { labelWaterBodies, waterAt, type WaterLabels } from '../lib/coast/water';
import { coastalOwnerCounts, computeMaritime, KEY_EXCLUDED, KEY_LAND, KEY_NONE, KEY_WATER } from '../lib/maritime/compute';
import { buildMaritimeLayer, type MaritimeGrid } from '../lib/maritime/layerImage';
import { landAt, labelLandMasses, landStatsCopy, landStatsTransfer, type LandLabels } from '../lib/land/landLabels';
import { pixelRowAreaTable } from '../lib/geo/area';
import type { ColorRole } from '../lib/model';
import { decodePngPixels, decodePngToRgba } from '../lib/png/decode';
import { PngStreamEncoder } from '../lib/png/pngStream';
import { baseMapRow, compositeOver, createReprojector, reprojectedBounds, type RgbaImage } from '../lib/raster/reproject';
import { indexImage, LON_WORDS, lonIntervals, statsFromIndexed, type IndexArray, type IndexBits } from '../lib/raster/indexer';
import { runEnd, type ColorRuns } from '../lib/raster/runs';
import { circularCover, colorBoundsFromRuns, type CropRect } from '../lib/raster/cropGuide';
import { cropIndexedLayer } from '../lib/raster/nativeCrop';
import { buildWaterMask, type WaterMask } from '../lib/water/waterMask';
import type {
  AllBordersResult,
  AnalysisRequest,
  AnalysisResponse,
  BoundaryExtractResult,
  BoundaryMeasureResult,
  ColorBoundsResult,
  CropLayerResult,
  EncodePngResult,
  ExtentResult,
  LandResult,
  LoadLayerResult,
  MaritimeCoastsResult,
  MaritimeComputeResult,
  MaritimeLayerResult,
  PixelResult,
  ProgressStage,
  ReprojLoadResult,
  ReprojRunResult,
  RegionColor,
  RegionsResult,
  TileResult,
  WaterAtResult,
  WaterMaskResult,
  WaterResult,
} from './analysisProtocol';

/**
 * 常駐する状態保持型の解析 Worker。
 *
 * - PNG のデコードと 1 パスのインデックス化をここで行い、生 RGBA は走査が終わったらすぐ手放す。
 * - 保持するのはレイヤーごとのインデックス（Uint8/Uint16）と ID → 色の表、計測対象のラン表現・ID ごとの範囲、
 *   海域区分マップ（ラン表現）だけ。UI スレッドとは軽いコマンドと結果（タイル・数値）だけをやり取りする。
 * - 境界は「抽出結果（対象・条件ごと）」→「平滑化前のチェーン（範囲指定ごと）」の 2 段でキャッシュし、
 *   ε を変えたときは平滑化と長さの合計だけをやり直す。
 */

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<AnalysisRequest>) => void) | null;
  postMessage(message: AnalysisResponse, transfer?: Transferable[]): void;
};

interface LayerState {
  width: number;
  height: number;
  bits: IndexBits;
  index: IndexArray;
  palette: Int32Array;
}

interface TargetState {
  layerId: string;
  runs: ColorRuns | null;
  runsError?: string;
  /** 0xRRGGBB → ID */
  idOfKey: Map<number, number>;
  minY: Int32Array;
  maxY: Int32Array;
  lonMask: Uint32Array;
}

const layers = new Map<string, LayerState>();
let target: TargetState | null = null;
let water: {
  version: number;
  labels: WaterLabels;
  roles: Map<number, ColorRole>;
} | null = null;
let regions: { version: number; runs: ColorRuns } | null = null;
/**
 * 陸塊（大陸・島）のラベリング。水塊の判定（waterVersion = 役割の版）と「未所属地を含めるか」ごとに 1 組だけ持つ。
 * 面積タブの「大陸・島」と、領海・EEZ の小島（岩）判定で共有する（重複して計算・保持しない）。
 * ランごとの陸塊番号（4 B / ラン）と陸塊ごとの集計だけで、画素ごとのラベルは持たない。
 */
let land: { waterVersion: number; includeExcluded: boolean; labels: LandLabels } | null = null;
/** 選択中の水塊・陸塊のマスク（GPU へは tile で切り出して送る） */
let waterMaskState: { layerId: string; mask: WaterMask } | null = null;
/** 領海・EEZ の計算結果（GPU へはこのグリッドを tile で切り出して送る） */
let maritime: {
  version: number;
  layerId: string;
  imageId: string;
  waterVersion: number;
  bodyMode: Uint8Array;
  grid: MaritimeGrid;
  owners: Int32Array;
} | null = null;

/** 抽出結果のキャッシュ（キー = 対象と条件）。範囲指定ごとの平滑化前チェーンも持つ */
interface ExtractEntry {
  id: number;
  sig: string;
  edges: ClassifiedEdges;
  raw: Map<string, RawGroupChains[]>;
}
const extracts = new Map<string, ExtractEntry>();
const extractById = new Map<number, ExtractEntry>();
const MAX_EXTRACTS = 6;
const MAX_RAW_PER_EXTRACT = 3;
let nextExtractId = 1;
/** 全ペアの国境（平滑化前の区間） */
let allBordersCache: {
  waterVersion: number;
  layerId: string;
  raw: AllBorderPieces;
} | null = null;

function clearDerived(): void {
  water = null;
  land = null;
  maritime = null;
  waterMaskState = null;
  extracts.clear();
  extractById.clear();
  allBordersCache = null;
}

function requireTarget(imageId: string): TargetState & { runs: ColorRuns } {
  if (!target || target.layerId !== imageId) throw new Error('計測対象レイヤーの解析データがありません。画像を読み込み直してください。');
  if (!target.runs) throw new Error(target.runsError ?? '計測対象レイヤーの解析データ（ラン表現）がありません。');
  return target as TargetState & { runs: ColorRuns };
}

function requireWater(version: number): {
  labels: WaterLabels;
  roles: Map<number, ColorRole>;
} {
  if (!water || water.version !== version) throw new Error('水塊の判定が古くなっています（再計算します）。');
  return water;
}

/** 陸塊のラベリング（キャッシュがあればそれ。役割・未所属地の扱いが変わっていればやり直す） */
function getLand(t: TargetState & { runs: ColorRuns }, waterVersion: number, includeExcluded: boolean, id?: number): LandLabels {
  const w = requireWater(waterVersion);
  if (land && land.waterVersion === waterVersion && land.includeExcluded === includeExcluded) return land.labels;
  land = null; // 古い結果は先に手放す
  if (id !== undefined) ctx.postMessage({ id, type: 'progress', stage: 'land', ratio: null });
  const labels = labelLandMasses(
    t.runs,
    (k) => {
      const r = w.roles.get(k) ?? 'land';
      return r === 'land' || (includeExcluded && r === 'excluded');
    },
    w.labels.runComp,
  );
  land = { waterVersion, includeExcluded, labels };
  return labels;
}

function requireLand(waterVersion: number, includeExcluded: boolean): LandLabels {
  if (!land || land.waterVersion !== waterVersion || land.includeExcluded !== includeExcluded)
    throw new Error('陸塊の判定が古くなっています（再計算します）。');
  return land.labels;
}

function regionColors(runs: ColorRuns): RegionColor[] {
  const rowArea = pixelRowAreaTable(runs.width, runs.height, 1);
  const map = new Map<number, RegionColor>();
  for (let y = 0; y < runs.height; y++) {
    for (let r = runs.rowStart[y]; r < runs.rowStart[y + 1]; r++) {
      const k = runs.key[r];
      if (k < 0) continue;
      const n = runEnd(runs, r, y) - runs.x[r];
      let c = map.get(k);
      if (!c) {
        c = { key: k, count: 0, areaUnit: 0 };
        map.set(k, c);
      }
      c.count += n;
      c.areaUnit += rowArea[y] * n;
    }
  }
  return [...map.values()].sort((a, b) => b.areaUnit - a.areaUnit);
}

function transferOfGroups(groups: GroupMeasure[]): Transferable[] {
  const out: Transferable[] = [];
  for (const g of groups) out.push(g.latlon.buffer, g.offsets.buffer, g.closed.buffer);
  return out;
}

const now = () => performance.now();

/** 進捗の通知（同じ段階は 1% 刻みに間引く） */
function progressReporter(id: number) {
  let lastStage: ProgressStage | null = null;
  let lastRatio = -1;
  return (stage: ProgressStage, ratio: number | null) => {
    if (stage === lastStage && ratio !== null && ratio - lastRatio < 0.01 && ratio < 1) return;
    lastStage = stage;
    lastRatio = ratio ?? -1;
    ctx.postMessage({ id, type: 'progress', stage, ratio });
  };
}

async function loadLayer(
  req: Extract<AnalysisRequest, { type: 'loadLayer' }>,
): Promise<{ result: LoadLayerResult; transfer: Transferable[] }> {
  const report = progressReporter(req.id);
  const t0 = now();
  report('read', null);
  let bytes: Uint8Array | null = new Uint8Array(await req.file.arrayBuffer());
  const t1 = now();
  report('decode', null);
  let decoded: ReturnType<typeof decodePngPixels> | null = decodePngPixels(bytes);
  bytes = null; // 圧縮データはもう要らない
  const t2 = now();
  const { width, height, info } = decoded;

  // 差し替える計測対象のデータは、デコードが成功してから手放す（メモリのピークを抑える）
  if (req.role === 'target' && target) {
    layers.delete(target.layerId);
    target = null;
    clearDerived();
  }
  layers.delete(req.layerId);

  report('index', 0);
  const img = indexImage(decoded.source, width, height, {
    runs: req.role === 'target',
    onProgress: (r) => report('index', r),
  });
  decoded = null; // 生の画素はここで破棄（以後はインデックスだけ）
  const t3 = now();

  layers.set(req.layerId, {
    width,
    height,
    bits: img.bits,
    index: img.index,
    palette: img.palette,
  });
  let stats = null;
  if (req.role === 'target') {
    const idOfKey = new Map<number, number>();
    for (let id = 1; id <= img.colorCount; id++) idOfKey.set(img.palette[id], id);
    target = {
      layerId: req.layerId,
      runs: img.runs,
      runsError: img.runsError,
      idOfKey,
      minY: img.minY,
      maxY: img.maxY,
      lonMask: img.lonMask,
    };
    clearDerived();
    stats = statsFromIndexed(img);
  }
  const palette = img.palette.slice();
  return {
    result: {
      width,
      height,
      info,
      bits: img.bits,
      colorCount: img.colorCount,
      palette,
      stats,
      runsError: img.runsError,
      timings: { read: t1 - t0, decode: t2 - t1, index: t3 - t2 },
    },
    transfer: [palette.buffer],
  };
}

/** 色の占有範囲（経度区間）。範囲の情報がなければ null（行全体を走査） */
function colorIntervals(t: TargetState, key: number, width: number): [number, number][] | null {
  const id = t.idOfKey.get(key);
  if (id === undefined) return null;
  return lonIntervals(t.lonMask, id * LON_WORDS, width);
}

function extractSignature(req: Extract<AnalysisRequest, { type: 'boundaryExtract' }>): string {
  const s = req.subject;
  const subj = s.kind === 'color' ? `c${s.key}` : `w${s.id}`;
  return `${req.imageId}|${subj}|${req.waterVersion}|${req.regionVersion}|${req.kinds.join('')}`;
}

function rememberExtract(sig: string, edges: ClassifiedEdges): ExtractEntry {
  const entry: ExtractEntry = {
    id: nextExtractId++,
    sig,
    edges,
    raw: new Map(),
  };
  extracts.set(sig, entry);
  extractById.set(entry.id, entry);
  while (extracts.size > MAX_EXTRACTS) {
    const oldest = extracts.keys().next().value!;
    extractById.delete(extracts.get(oldest)!.id);
    extracts.delete(oldest);
  }
  return entry;
}

async function handle(req: AnalysisRequest): Promise<void> {
  const { id } = req;
  const reply = (result: unknown, transfer: Transferable[] = []) => ctx.postMessage({ id, type: 'result', result }, transfer);
  switch (req.type) {
    case 'loadLayer': {
      const { result, transfer } = await loadLayer(req);
      reply(result, transfer);
      break;
    }
    case 'dropLayer': {
      layers.delete(req.layerId);
      if (target?.layerId === req.layerId) {
        target = null;
        clearDerived();
      }
      reply(null);
      break;
    }
    case 'hasLayer': {
      reply(layers.has(req.layerId));
      break;
    }
    case 'tile': {
      const l: { width: number; index: IndexArray } | undefined =
        maritime && maritime.layerId === req.layerId
          ? { width: maritime.grid.gridW, index: maritime.grid.data as IndexArray }
          : waterMaskState && waterMaskState.layerId === req.layerId
            ? { width: waterMaskState.mask.byteW, index: waterMaskState.mask.data }
            : layers.get(req.layerId);
      if (!l) throw new Error('レイヤーのデータが Worker にありません。');
      const Ctor = l.index.constructor as { new (n: number): IndexArray };
      const out = new Ctor(req.w * req.h);
      for (let row = 0; row < req.h; row++) {
        const s = (req.y0 + row) * l.width + req.x0;
        out.set(l.index.subarray(s, s + req.w) as unknown as ArrayLike<number>, row * req.w);
      }
      const result: TileResult = { data: out };
      reply(result, [out.buffer]);
      break;
    }
    case 'pixel': {
      const l = layers.get(req.layerId);
      let result: PixelResult = { id: 0, key: -1 };
      if (l && req.y >= 0 && req.y < l.height) {
        const x = ((req.x % l.width) + l.width) % l.width;
        const pid = l.index[req.y * l.width + x];
        result = { id: pid, key: l.palette[pid] };
      }
      reply(result);
      break;
    }
    case 'extent': {
      const t = requireTarget(req.imageId);
      const cid = t.idOfKey.get(req.key);
      const result: ExtentResult = {
        maxAngle:
          cid === undefined
            ? null
            : regionMaxAngleRuns(t.runs, req.key, t.minY[cid], t.maxY[cid], colorIntervals(t, req.key, t.runs.width), req.center),
      };
      reply(result);
      break;
    }
    case 'labelWater': {
      const t = requireTarget(req.imageId);
      const roles = new Map(req.roles);
      ctx.postMessage({ id, type: 'progress', stage: 'water', ratio: null });
      const labels = labelWaterBodies(t.runs, (k) => roles.get(k) ?? 'land');
      water = { version: req.version, labels, roles };
      land = null;
      waterMaskState = null;
      extracts.clear();
      extractById.clear();
      allBordersCache = null;
      const result: WaterResult = {
        version: req.version,
        bodies: labels.bodies,
      };
      reply(result);
      break;
    }
    case 'waterAt': {
      const t = requireTarget(req.imageId);
      const w = requireWater(req.version);
      const result: WaterAtResult = {
        id: waterAt(t.runs, w.labels, req.x, req.y),
      };
      reply(result);
      break;
    }
    case 'boundaryExtract': {
      const t = requireTarget(req.imageId);
      const w = requireWater(req.waterVersion);
      if ((regions?.version ?? 0) !== req.regionVersion) throw new Error('海域区分マップが古くなっています（再計算します）。');
      const sig = extractSignature(req);
      let entry = extracts.get(sig);
      if (entry) {
        // 最近使ったものとして並べ直す
        extracts.delete(sig);
        extracts.set(sig, entry);
      } else {
        const report = progressReporter(id);
        const kinds = req.kinds;
        const subject = req.subject;
        const W = t.runs.width;
        let intervals: [number, number][] | null;
        if (subject.kind === 'color') intervals = colorIntervals(t, subject.key, W);
        else {
          const body = w.labels.bodies[subject.id];
          intervals = body ? lonIntervals(body.lonMask, 0, W) : null;
        }
        const edges = extractClassifiedEdges(
          {
            runs: t.runs,
            roleOf: (k) => w.roles.get(k) ?? 'land',
            water: w.labels,
            kindOf: (b) => (kinds[b] === 1 ? 'lake' : 'sea'),
            regions: regions?.runs ?? null,
          },
          subject,
          intervals,
          (r) => report('extract', r),
        );
        entry = rememberExtract(sig, edges);
      }
      const result: BoundaryExtractResult = {
        extractId: entry.id,
        edgeCount: entry.edges.count,
      };
      reply(result);
      break;
    }
    case 'boundaryMeasure': {
      const entry = extractById.get(req.extractId);
      if (!entry) throw new Error('境界の抽出結果が見つかりません。もう一度計測してください。');
      const polySig = req.polygon ? JSON.stringify(req.polygon) : '';
      let raw = entry.raw.get(polySig);
      const report = progressReporter(id);
      if (!raw) {
        raw = buildGroupChains(entry.edges, req.polygon, (r) => report('chains', r));
        entry.raw.set(polySig, raw);
        while (entry.raw.size > MAX_RAW_PER_EXTRACT) entry.raw.delete(entry.raw.keys().next().value!);
      }
      report('simplify', null);
      const groups = simplifyGroupChains(raw, entry.edges.width, entry.edges.height, req.epsRad);
      const result: BoundaryMeasureResult = { groups };
      reply(result, transferOfGroups(groups));
      break;
    }
    case 'allBorders': {
      const t = requireTarget(req.imageId);
      const w = requireWater(req.waterVersion);
      if (!allBordersCache || allBordersCache.waterVersion !== req.waterVersion || allBordersCache.layerId !== req.imageId) {
        const report = progressReporter(id);
        report('pairs', 0);
        const raw = buildAllBorderPieces(
          t.runs,
          (k) => (w.roles.get(k) ?? 'land') === 'land',
          (r) => report('pairs', r),
        );
        allBordersCache = {
          waterVersion: req.waterVersion,
          layerId: req.imageId,
          raw,
        };
      }
      ctx.postMessage({ id, type: 'progress', stage: 'simplify', ratio: null });
      const result: AllBordersResult = {
        pairs: measureAllBorderPieces(allBordersCache.raw, req.epsRad),
      };
      reply(result);
      break;
    }
    case 'loadRegions': {
      const d = decodePngPixels(new Uint8Array(await req.file.arrayBuffer()));
      const img = indexImage(d.source, d.width, d.height, { runs: true });
      if (!img.runs) throw new Error(img.runsError ?? '海域区分マップを解析できませんでした。');
      regions = { version: req.version, runs: img.runs };
      extracts.clear();
      extractById.clear();
      const result: RegionsResult = {
        width: d.width,
        height: d.height,
        colors: regionColors(img.runs),
      };
      reply(result);
      break;
    }
    case 'clearRegions': {
      regions = null;
      extracts.clear();
      extractById.clear();
      reply(null);
      break;
    }
    case 'colorBounds': {
      if (!target || target.layerId !== req.imageId)
        throw new Error('計測対象レイヤーの解析データがありません。画像を読み込み直してください。');
      const cid = target.idOfKey.get(req.key);
      let rect: CropRect | null = null;
      if (cid !== undefined) {
        rect = target.runs
          ? colorBoundsFromRuns(target.runs, req.key, target.minY[cid], target.maxY[cid])
          : colorBoundsFromIndex(layers.get(req.imageId), cid, target.minY[cid], target.maxY[cid]);
      }
      const result: ColorBoundsResult = { rect };
      reply(result);
      break;
    }
    case 'maritimeCoasts': {
      const t = requireTarget(req.imageId);
      const w = requireWater(req.waterVersion);
      const { classOf, ownerOf } = keyFunctions(t, w.roles);
      const counts = coastalOwnerCounts(t.runs, w.labels.runComp, w.labels.bodies.length, classOf, ownerOf) as Int32Array<ArrayBuffer>;
      const result: MaritimeCoastsResult = { waterVersion: req.waterVersion, counts };
      reply(result, [counts.buffer]);
      break;
    }
    case 'maritimeCompute': {
      const t = requireTarget(req.imageId);
      const w = requireWater(req.waterVersion);
      if (req.bodyMode.length !== w.labels.bodies.length) throw new Error('水塊の数が変わっています（再計算します）。');
      const t0 = now();
      // 前の結果は先に手放す（ピークを下げる）
      maritime = null;
      const { classOf, ownerOf } = keyFunctions(t, w.roles);
      const report = progressReporter(id);
      // 小島（岩）の判定は、大陸・島タブと共有する陸塊のラベリングを使う
      const rockOn = req.params.rockMinAreaUnit != null || req.params.rockMinPixels != null;
      const landLabels = rockOn ? getLand(t, req.waterVersion, req.landIncludeExcluded) : null;
      const out = computeMaritime(
        {
          runs: t.runs,
          runComp: w.labels.runComp,
          bodies: w.labels.bodies,
          bodyMode: req.bodyMode,
          classOf,
          ownerOf,
          land: landLabels ? { comp: landLabels.runComp, areaUnit: landLabels.areaUnit, pixels: landLabels.pixels } : null,
        },
        req.params,
        (stage, ratio) => report(stage === 'seeds' ? 'maritimeSeeds' : stage === 'zones' ? 'maritimeZones' : 'maritimeArea', ratio),
      );
      const layerId = `maritime:${req.imageId}:${req.version}`;
      maritime = {
        version: req.version,
        layerId,
        imageId: req.imageId,
        waterVersion: req.waterVersion,
        bodyMode: req.bodyMode,
        grid: { gridW: out.gridW, gridH: out.gridH, scale: out.scale, data: out.data },
        owners: out.owners,
      };
      const result: MaritimeComputeResult = {
        version: req.version,
        layerId,
        gridW: out.gridW,
        gridH: out.gridH,
        scale: out.scale,
        owners: out.owners as Int32Array<ArrayBuffer>,
        ownerAreas: out.ownerAreas as Float64Array<ArrayBuffer>,
        highSeasArea: out.highSeasArea,
        totalArea: out.totalArea,
        seedCount: out.seedCount,
        rockSeedCount: out.rockSeedCount,
        rockIslands: out.rockIslands,
        bands: out.bands,
        peakWorkBytes: out.peakWorkBytes,
        ms: now() - t0,
      };
      // owners は Worker でも使うので複製を送る
      reply({ ...result, owners: result.owners.slice() });
      break;
    }
    case 'maritimeLayer': {
      const m = maritime;
      if (!m || m.version !== req.version) throw new Error('領海・EEZ の計算結果がありません（再計算してください）。');
      const t = requireTarget(m.imageId);
      const w = requireWater(m.waterVersion);
      const l = layers.get(m.imageId);
      if (!l) throw new Error('レイヤーのデータが Worker にありません。');
      ctx.postMessage({ id, type: 'progress', stage: 'maritimeLayer', ratio: null });
      const img = buildMaritimeLayer(
        { runs: t.runs, runComp: w.labels.runComp, bodyMode: m.bodyMode, grid: m.grid, palette: l.palette, owners: m.owners },
        req.style,
        req.target,
      );
      const png =
        img.kind === 'indexed'
          ? encode({ width: img.width, height: img.height, data: img.data, channels: 1, depth: 8, palette: img.palette })
          : encode({ width: img.width, height: img.height, data: img.data, channels: 4, depth: 8 });
      const out = new Uint8Array(png.byteLength);
      out.set(png);
      const result: MaritimeLayerResult = { png: out, width: img.width, height: img.height, kind: img.kind };
      reply(result, [out.buffer]);
      break;
    }
    case 'maritimeDrop': {
      maritime = null;
      reply(null);
      break;
    }
    case 'waterMask': {
      const t = requireTarget(req.imageId);
      const w = requireWater(req.version);
      const body = w.labels.bodies[req.bodyId];
      if (!body) throw new Error('水塊が見つかりません（再計算します）。');
      waterMaskState = null;
      const mask = buildWaterMask(t.runs, w.labels.runComp, req.bodyId, body.minY, body.maxY);
      waterMaskState = { layerId: req.layerId, mask };
      const result: WaterMaskResult = {
        layerId: req.layerId,
        bodyId: req.bodyId,
        x0: mask.x0,
        y0: mask.y0,
        w: mask.w,
        h: mask.h,
        byteW: mask.byteW,
        pixelCount: mask.pixelCount,
      };
      reply(result);
      break;
    }
    case 'waterMaskDrop': {
      waterMaskState = null;
      reply(null);
      break;
    }
    case 'labelLand': {
      const t = requireTarget(req.imageId);
      const t0 = now();
      const labels = getLand(t, req.waterVersion, req.includeExcluded, id);
      const stats = landStatsCopy(labels);
      const result: LandResult = { waterVersion: req.waterVersion, includeExcluded: req.includeExcluded, stats, ms: now() - t0 };
      reply(result, landStatsTransfer(stats));
      break;
    }
    case 'landAt': {
      const t = requireTarget(req.imageId);
      const l = requireLand(req.waterVersion, req.includeExcluded);
      const result: WaterAtResult = { id: landAt(t.runs, l.runComp, req.x, req.y) };
      reply(result);
      break;
    }
    case 'landMask': {
      const t = requireTarget(req.imageId);
      const l = requireLand(req.waterVersion, req.includeExcluded);
      if (req.bodyId < 0 || req.bodyId >= l.count) throw new Error('陸塊が見つかりません（再計算します）。');
      waterMaskState = null;
      const mask = buildWaterMask(t.runs, l.runComp, req.bodyId, l.minY[req.bodyId], l.maxY[req.bodyId]);
      waterMaskState = { layerId: req.layerId, mask };
      const result: WaterMaskResult = {
        layerId: req.layerId,
        bodyId: req.bodyId,
        x0: mask.x0,
        y0: mask.y0,
        w: mask.w,
        h: mask.h,
        byteW: mask.byteW,
        pixelCount: mask.pixelCount,
      };
      reply(result);
      break;
    }
    case 'cropLayer': {
      const { result, transfer } = cropLayer(req);
      reply(result, transfer);
      break;
    }
    case 'reprojLoad': {
      edited = null;
      ctx.postMessage({ id, type: 'progress', stage: 'decode', ratio: null });
      const img = decodePngToRgba(await req.file.arrayBuffer());
      let transparentPixels = 0;
      let partialPixels = 0;
      const d = img.rgba;
      for (let i = 3; i < d.length; i += 4) {
        if (d[i] === 0) transparentPixels++;
        else if (d[i] < 255) partialPixels++;
      }
      edited = { width: img.width, height: img.height, data: img.rgba };
      const result: ReprojLoadResult = { width: img.width, height: img.height, info: img.info, transparentPixels, partialPixels };
      reply(result);
      break;
    }
    case 'reprojDrop': {
      edited = null;
      reply(null);
      break;
    }
    case 'reprojRun': {
      const { result, transfer } = await reprojRun(req);
      reply(result, transfer);
      break;
    }
    case 'encodePng': {
      const png = encode({
        width: req.width,
        height: req.height,
        data: req.rgba,
        channels: 4,
        depth: 8,
      });
      const out = new Uint8Array(png.byteLength);
      out.set(png);
      const result: EncodePngResult = { png: out };
      reply(result, [out.buffer]);
      break;
    }
  }
}

/** 色 → 種別（領土 / 水 / その他除外）と、領土の色 → 所属国 ID（計測対象レイヤーのパレット ID） */
function keyFunctions(t: TargetState, roles: Map<number, ColorRole>) {
  const classOf = (k: number) => {
    if (k < 0) return KEY_NONE;
    const r = roles.get(k) ?? 'land';
    return r === 'land' ? KEY_LAND : r === 'excluded' ? KEY_EXCLUDED : KEY_WATER;
  };
  const ownerOf = (k: number) => t.idOfKey.get(k) ?? 0;
  return { classOf, ownerOf };
}

/** ラン表現がないときの外接矩形（インデックスを直接走査） */
function colorBoundsFromIndex(l: LayerState | undefined, cid: number, y0: number, y1: number): CropRect | null {
  if (!l || y1 < y0) return null;
  const W = l.width;
  const occ = new Uint8Array(W);
  let yMin = Infinity;
  let yMax = -Infinity;
  for (let y = Math.max(0, y0); y <= Math.min(l.height - 1, y1); y++) {
    const row = y * W;
    let hit = false;
    for (let x = 0; x < W; x++) {
      if (l.index[row + x] === cid) {
        occ[x] = 1;
        hit = true;
      }
    }
    if (hit) {
      if (y < yMin) yMin = y;
      yMax = y;
    }
  }
  const c = circularCover(occ);
  if (!c || yMax < yMin) return null;
  return { x: c.x, y: yMin, w: c.w, h: yMax - yMin + 1 };
}

/** 逆投影で戻す元の図法画像（外部ソフトで描き込んだもの。RGBA 8bit） */
let edited: RgbaImage | null = null;

/** 1 帯の大きさ（RGBA で約 16 MB） */
const REPROJ_BAND_BYTES = 16 * 1024 * 1024;

async function reprojRun(
  req: Extract<AnalysisRequest, { type: 'reprojRun' }>,
): Promise<{ result: ReprojRunResult; transfer: Transferable[] }> {
  const src = edited;
  if (!src) throw new Error('編集済みの図法画像が Worker にありません。PNG を読み込み直してください。');
  const t0 = now();
  const { outW, outH, mode, id } = req;
  if (!(outW >= 1 && outH >= 1 && outW <= 65535 && outH <= 65535)) throw new Error('出力サイズが不正です。');
  const progress = (stage: ProgressStage, ratio: number) => ctx.postMessage({ id, type: 'progress', stage, ratio });
  const rep = createReprojector(req.meta, src, outW, outH, req.options);

  if (mode === 'preview') {
    const data = new Uint8ClampedArray(outW * outH * 4);
    let drawn = 0;
    for (let y = 0; y < outH; y++) drawn += rep.row(y, 0, outW, data, y * outW * 4);
    const bitmap = await createImageBitmap(new ImageData(data, outW, outH), { premultiplyAlpha: 'premultiply' });
    const result: ReprojRunResult = { mode, outW, outH, rect: { x: 0, y: 0, w: outW, h: outH }, drawn, ms: now() - t0, bitmap };
    return { result, transfer: [bitmap] };
  }

  const every = Math.max(1, Math.floor(outH / 200));
  let rect = { x: 0, y: 0, w: outW, h: outH };
  if (mode === 'patch') {
    const r = reprojectedBounds(rep, (y) => {
      if (y % every === 0) progress('reprojectScan', y / outH);
    });
    if (!r) throw new Error('戻しても描かれる画素がありません。復元用メタデータと画像の組み合わせを確かめてください。');
    rect = r;
  }
  const base = mode === 'composite' ? layers.get(req.baseLayerId ?? '') : undefined;
  if (mode === 'composite' && !base) throw new Error('合成するベースマップ（計測対象レイヤー）が Worker にありません。');

  // 帯ごとに描いて圧縮する（全体の RGBA は持たない）
  const enc = new PngStreamEncoder(rect.w, rect.h);
  const bandRows = Math.max(1, Math.min(rect.h, Math.floor(REPROJ_BAND_BYTES / (rect.w * 4))));
  const top = base ? new Uint8Array(outW * 4) : null;
  let drawn = 0;
  for (let y0 = 0; y0 < rect.h; y0 += bandRows) {
    const rows = Math.min(bandRows, rect.h - y0);
    const band = new Uint8Array(rect.w * rows * 4);
    for (let r = 0; r < rows; r++) {
      const y = rect.y + y0 + r;
      const off = r * rect.w * 4;
      if (base && top) {
        const row = band.subarray(off, off + outW * 4);
        baseMapRow(base, outW, outH, y, row);
        drawn += rep.row(y, 0, outW, top, 0);
        compositeOver(row, top, outW);
      } else {
        drawn += rep.row(y, rect.x, rect.w, band, off);
      }
    }
    await enc.addRows(band, rows);
    progress('reproject', (y0 + rows) / rect.h);
  }
  const png = await enc.finish();
  const result: ReprojRunResult = { mode, outW, outH, rect, drawn, ms: now() - t0, png };
  return { result, transfer: [png.buffer] };
}

function cropLayer(req: Extract<AnalysisRequest, { type: 'cropLayer' }>): { result: CropLayerResult; transfer: Transferable[] } {
  const l = layers.get(req.layerId);
  if (!l) throw new Error('レイヤーのデータが Worker にありません。画像を読み込み直してください。');
  const result = cropIndexedLayer(l, req);
  const buf = result.png ?? result.rgba!;
  return { result, transfer: [buf.buffer] };
}

// 要求は 1 つずつ順に処理する（読み込み中に届いたタイル要求などが、読み込みの完了を待つように）
let queue: Promise<void> = Promise.resolve();
ctx.onmessage = (e) => {
  const req = e.data;
  queue = queue.then(() =>
    handle(req).catch((err) => {
      ctx.postMessage({
        id: req.id,
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }),
  );
};
