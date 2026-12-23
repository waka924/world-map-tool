/**
 * 白地図塗り分けモードの操作。画素の処理と配色の計算は専用 Worker で行い、
 * ここでは「抽出 → 調整の引き継ぎ → 配色」の順番と、手動の調整だけを扱う。
 */

import { downloadBytes, pickFiles, timestamp } from '../lib/browser';
import { hexToKey } from '../lib/color';
import { dropSingles, isExcluded, NO_EDITS, remapEdits, type RegionEdits } from '../lib/coloring/edits';
import { uniqueColors } from '../lib/coloring/palettes';
import type { Segmentation } from '../lib/coloring/segment';
import { readPngSize } from '../lib/png/decode';
import { coloringWorker, onColoringWorkerReset } from '../workers/coloringClient';
import type { ColoringExportMode, ColorizeJob, ColorizeResult } from '../workers/coloringProtocol';
import { useAppStore } from './appStore';
import {
  activeKind,
  colorOfSlot,
  DEFAULT_LINE_PARAMS,
  useColoringHover,
  useColoringStore,
  type ColoringLineParams,
  type ColoringTool,
} from './coloringStore';

const store = useColoringStore;
const toast = (kind: 'success' | 'error' | 'info', text: string) => useAppStore.getState().toast(kind, text);

/** 読み込める画素数の上限（展開した RGBA で約 400 MB） */
export const MAX_COLORING_PIXELS = 100_000_000;
/** 一辺の上限（GPU のテクスチャ 1 枚に収まる大きさ） */
export const MAX_COLORING_SIDE = 16384;

onColoringWorkerReset(() => {
  imageSeq++;
  store.getState().image?.bitmap.close();
  store.setState({ image: null, seg: null, result: null, busy: null, edits: NO_EDITS, activeGroup: null, selected: 0 });
});

// ---------------------------------------------------------------------------
// 読み込み
// ---------------------------------------------------------------------------

let imageSeq = 0;

export async function openColoringPng(file: File): Promise<void> {
  try {
    const { width, height } = readPngSize(new Uint8Array(await file.slice(0, 33).arrayBuffer()));
    if (width * height > MAX_COLORING_PIXELS)
      throw new Error(`${width.toLocaleString()}×${height.toLocaleString()}px は大きすぎます（1 億画素まで）。`);
    if (Math.max(width, height) > MAX_COLORING_SIDE)
      throw new Error(
        `一辺が ${MAX_COLORING_SIDE.toLocaleString()}px を超えています（${width.toLocaleString()}×${height.toLocaleString()}px）。`,
      );
  } catch (e) {
    toast('error', `「${file.name}」を読み込めませんでした: ${(e as Error).message}`);
    return;
  }
  await load(file, file.name);
}

export const openColoringSample = () => load(null, 'sample-blank-map.png');

export async function pickColoringPng(): Promise<void> {
  const [file] = await pickFiles('image/png,.png');
  if (file) await openColoringPng(file);
}

async function load(file: File | null, name: string): Promise<void> {
  const seq = ++imageSeq;
  store.setState({ busy: { label: `${name} を読み込み中…`, ratio: null } });
  try {
    const r = await coloringWorker.load(file);
    if (seq !== imageSeq) {
      r.bitmap.close();
      return;
    }
    store.getState().image?.bitmap.close();
    useColoringHover.setState({ region: 0 });
    store.setState((s) => ({
      image: {
        name,
        width: r.width,
        height: r.height,
        info: r.info,
        autoKind: r.guess.kind,
        hasAlpha: r.guess.hasAlpha,
        bitmap: r.bitmap,
      },
      // 抽出のしかたと調整は画像ごとのものなので、初期値に戻す（「隣とみなす境界」は好みに近いので残す）
      lines: { ...DEFAULT_LINE_PARAMS, minSharedBorderPx: s.lines.minSharedBorderPx },
      seg: null,
      result: null,
      edits: NO_EDITS,
      activeGroup: null,
      selected: 0,
      seed: 1,
      tool: 'inspect',
    }));
    await segment();
  } catch (e) {
    if (seq !== imageSeq) return;
    store.setState({ busy: null });
    toast('error', `「${name}」を読み込めませんでした: ${(e as Error).message}`);
  }
}

// ---------------------------------------------------------------------------
// 区画の抽出
// ---------------------------------------------------------------------------

let segSeq = 0;
let segTimer: ReturnType<typeof setTimeout> | undefined;

export function setLineParams(p: Partial<ColoringLineParams>): void {
  store.setState((s) => ({ lines: { ...s.lines, ...p } }));
  if (p.minSharedBorderPx !== undefined && Object.keys(p).length === 1 && !store.getState().busy) {
    // 隣の判定だけが変わる（抽出し直さなくてよい）
    void recolor('keep');
    return;
  }
  clearTimeout(segTimer);
  segTimer = setTimeout(() => void segment(), 180);
}

async function segment(): Promise<void> {
  clearTimeout(segTimer);
  const s = store.getState();
  if (!s.image) return;
  const seq = ++segSeq;
  const img = imageSeq;
  const kind = activeKind(s);
  store.setState({ busy: { label: '区画を調べています…', ratio: null } });
  try {
    const r = await coloringWorker.segment(kind, s.lines.threshold[kind], { closeGap: s.lines.closeGap, minArea: s.lines.minArea });
    if (seq !== segSeq || img !== imageSeq) return;
    const prev = store.getState();
    const edits = prev.seg ? remapEdits(prev.edits, prev.seg.data, r.seg) : NO_EDITS;
    // 配色まで終えてから画面を差し替える（スライダーを動かす間、塗りが消えてちらつかないように）
    const result = await coloringWorker.colorize(colorJob(r.segId, r.seg, edits, prev.seed));
    if (seq !== segSeq || img !== imageSeq) return;
    colorSeq++;
    useColoringHover.setState({ region: 0 });
    store.setState({
      seg: { id: r.segId, data: r.seg, ms: r.ms },
      edits,
      activeGroup: null,
      result,
      seed: result.seed,
      selected: 0,
      busy: null,
    });
    noteFallback(result, prev.result);
  } catch (e) {
    if (seq !== segSeq || img !== imageSeq) return;
    store.setState({ busy: null });
    toast('error', (e as Error).message);
  }
}

// ---------------------------------------------------------------------------
// 配色
// ---------------------------------------------------------------------------

let colorSeq = 0;

function perRegion(seg: Segmentation, edits: RegionEdits) {
  const n = seg.count + 1;
  const excluded = new Uint8Array(n);
  const group = new Int32Array(n);
  const pins = new Int32Array(n).fill(-1);
  for (let r = 1; r < n; r++) {
    excluded[r] = isExcluded(seg, edits, r) ? 1 : 0;
    group[r] = edits.group.get(r) ?? 0;
    pins[r] = edits.pin.get(r) ?? -1;
  }
  return { excluded, group, pins };
}

function colorJob(segId: number, seg: Segmentation, edits: RegionEdits, seed: number): ColorizeJob {
  const { prefs, lines } = store.getState();
  return { segId, ...perRegion(seg, edits), target: prefs.target, seed, minSharedBorderPx: lines.minSharedBorderPx };
}

/** 指定の色数では塗れずに色を増やしたとき、1 度だけ控えめに知らせる（その後はパネルに出し続ける） */
function noteFallback(result: ColorizeResult, prev: ColorizeResult | null): void {
  if (result.fallback && result.used > store.getState().prefs.target && !(prev?.fallback && prev.used === result.used))
    toast('info', fallbackNote(result.used));
}

/**
 * 配色を計算する。
 * - 'fresh'：いまの seed で最初から / 'keep'：いまの配色をできるだけ残す / 'reroll'：違う配色になるまで seed を進める
 */
async function recolor(how: 'fresh' | 'keep' | 'reroll'): Promise<void> {
  const s = store.getState();
  if (!s.seg || s.busy) return;
  const seq = ++colorSeq;
  const prev = s.result;
  try {
    const result = await coloringWorker.colorize({
      ...colorJob(s.seg.id, s.seg.data, s.edits, how === 'reroll' ? s.seed + 1 : s.seed),
      keep: how === 'keep' ? prev?.slots : undefined,
      differFrom: how === 'reroll' ? prev?.slots : undefined,
    });
    if (seq !== colorSeq || store.getState().seg?.id !== s.seg.id) return;
    store.setState({ result, seed: result.seed });
    noteFallback(result, prev);
  } catch (e) {
    if (seq === colorSeq && store.getState().seg?.id === s.seg.id) toast('error', `配色に失敗しました: ${(e as Error).message}`);
  }
}

/** 指定の色数で塗れなかったときの案内 */
export function fallbackNote(used: number): string {
  const why = store.getState().edits.pin.size > 0 ? '飛び地や色の固定などの構造により' : '飛び地等の構造により';
  return `${why} ${used} 色使用しました`;
}

export const rerollColoring = () => recolor('reroll');

export function setColorTarget(target: number): void {
  store.getState().setPrefs({ target });
  void recolor('fresh');
}

export function setSlotColor(slot: number, hex: string): void {
  const { prefs, setPrefs } = store.getState();
  setPrefs({ custom: { ...prefs.custom, [prefs.themeId]: { ...prefs.custom[prefs.themeId], [slot]: hex.toUpperCase() } } });
}

export function resetThemeColors(): void {
  const { prefs, setPrefs } = store.getState();
  const custom = { ...prefs.custom };
  delete custom[prefs.themeId];
  setPrefs({ custom });
}

// ---------------------------------------------------------------------------
// 手動の調整
// ---------------------------------------------------------------------------

/** region と同じグループの区画（グループでなければ region だけ） */
export function membersOf(edits: RegionEdits, region: number): number[] {
  const g = edits.group.get(region);
  return g === undefined ? [region] : [...edits.group].filter(([, v]) => v === g).map(([r]) => r);
}

function applyEdits(edits: RegionEdits, extra: Partial<{ activeGroup: number | null }> = {}): void {
  store.setState({ edits, ...extra });
  void recolor('keep');
}

export function toggleExcluded(region: number): void {
  const { seg, edits } = store.getState();
  if (!seg || !region) return;
  const next = !isExcluded(seg.data, edits, region);
  const exclude = new Map(edits.exclude);
  // 自動の判定と同じなら、手動の指定としては残さない
  if (next === (seg.data.touchesEdge[region] === 1)) exclude.delete(region);
  else exclude.set(region, next);
  applyEdits({ ...edits, exclude });
}

/** グループ化ツールのクリック：いまのグループに入れる・外す。別のグループの区画なら、そのグループごと合流させる */
export function clickGroup(region: number): void {
  const { seg, edits, activeGroup } = store.getState();
  if (!seg || !region) return;
  if (isExcluded(seg.data, edits, region)) {
    toast('info', '除外中の区画です。グループに入れるには、先に「除外」ツールで塗る対象に戻してください。');
    return;
  }
  const group = new Map(edits.group);
  const cur = group.get(region);
  if (activeGroup === null) {
    // 最初のクリック：既存のグループなら編集を再開、なければ新しく始める
    const g = cur ?? Math.max(0, ...group.values()) + 1;
    group.set(region, g);
    store.setState({ edits: { ...edits, group }, activeGroup: g });
    return;
  }
  if (cur === activeGroup) group.delete(region);
  else for (const r of membersOf(edits, region)) group.set(r, activeGroup);
  const empty = ![...group.values()].includes(activeGroup);
  // 1 つでも固定した色があれば、グループ全体を同じ色に固定する
  const pin = new Map(edits.pin);
  const members = [...group].filter(([, g]) => g === activeGroup).map(([r]) => r);
  const fixed = members.map((r) => edits.pin.get(r)).find((v) => v !== undefined);
  if (fixed !== undefined) for (const r of members) pin.set(r, fixed);
  applyEdits({ ...edits, group, pin }, { activeGroup: empty ? null : activeGroup });
}

/** グループの編集を終える */
export function finishGroup(): void {
  const { edits, activeGroup } = store.getState();
  if (activeGroup === null) return;
  const group = new Map(edits.group);
  dropSingles(group);
  store.setState({ edits: { ...edits, group }, activeGroup: null });
}

export function dissolveGroup(id: number): void {
  const { edits, activeGroup } = store.getState();
  applyEdits(
    { ...edits, group: new Map([...edits.group].filter(([, g]) => g !== id)) },
    { activeGroup: activeGroup === id ? null : activeGroup },
  );
}

/** 色を固定する（slot = null で固定をやめる）。グループなら全員に効く */
export function pinRegion(region: number, slot: number | null): void {
  const { seg, edits } = store.getState();
  if (!seg || !region) return;
  if (slot !== null && isExcluded(seg.data, edits, region)) {
    toast('info', '除外中の区画です。色を固定するには、先に塗る対象に戻してください。');
    return;
  }
  const pin = new Map(edits.pin);
  for (const r of membersOf(edits, region)) {
    if (slot === null) pin.delete(r);
    else pin.set(r, slot);
  }
  applyEdits({ ...edits, pin });
}

export function resetColoringEdits(): void {
  applyEdits(NO_EDITS, { activeGroup: null });
}

export function setColoringTool(tool: ColoringTool): void {
  finishGroup();
  store.setState({ tool });
}

/** 地図のクリック（region = 0 は、どの区画でもない所） */
export function clickRegion(region: number): void {
  const s = store.getState();
  if (s.busy) return;
  if (s.tool === 'exclude') toggleExcluded(region);
  else if (s.tool === 'group') clickGroup(region);
  else if (s.tool === 'pin') pinRegion(region, s.edits.pin.get(region) === s.pinSlot ? null : s.pinSlot);
  store.setState({ selected: s.tool === 'inspect' && s.selected === region ? 0 : region });
}

// ---------------------------------------------------------------------------
// 書き出し
// ---------------------------------------------------------------------------

const fileSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const EXPORT_SUFFIX: Record<ColoringExportMode, string> = { fill: 'fill', composite: 'composite', unique: 'regions' };

export async function exportColoring(): Promise<void> {
  const s = store.getState();
  if (!s.image || !s.seg || !s.result || s.busy) return;
  finishGroup();
  const { exportMode: mode, spread, compositeWhite } = s.prefs;
  const { slots, nodeOf, adj } = s.result;
  const unique = mode === 'unique' ? uniqueColors(adj.length) : null;
  const colors = slots.map((slot, r) => (slot < 0 ? -1 : unique ? unique[nodeOf[r]] : hexToKey(colorOfSlot(s.prefs, slot))!));
  const label = '塗り分けを書き出しています…';
  store.setState({ busy: { label, ratio: 0 } });
  try {
    const png = await coloringWorker.exportPng(
      { segId: s.seg.id, mode, colors, spread, kind: activeKind(s), white: compositeWhite },
      (ratio) => store.setState({ busy: { label, ratio } }),
    );
    const base = s.image.name.replace(/\.png$/i, '').replace(/[\\/:*?"<>|\s]+/g, '-') || 'map';
    const filename = `${base}_${EXPORT_SUFFIX[mode]}_${s.image.width}x${s.image.height}_${timestamp()}.png`;
    downloadBytes(filename, png, 'image/png');
    toast('success', `${filename} を書き出しました（${fileSize(png.byteLength)}）`);
  } catch (e) {
    toast('error', `書き出しに失敗しました: ${(e as Error).message}`);
  } finally {
    store.setState({ busy: null });
  }
}
