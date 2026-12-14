/**
 * 海岸線・湖岸線・国境の計測と水塊（海・湖）の管理。
 *
 * - 画素は解析 Worker が「色ラン表現」で持つ。UI スレッドは条件（役割・水塊の分類・範囲・ε）を送るだけ。
 * - 抽出（種別つきの辺を集める）と計測（組み合わせごとにチェーン化・平滑化）を分け、
 *   ε や範囲を変えたときは計測だけをやり直す。
 */

import type { GroupMeasure } from '../lib/coast/boundary';
import { categoryTotals } from '../lib/coast/boundary';
export { CATEGORY_COLORS, CATEGORY_HINTS, CATEGORY_LABELS } from '../lib/coast/categories';
import { waterSeedKey, type WaterKind } from '../lib/coast/water';
import { downloadText, pickFiles, timestamp } from '../lib/browser';
import { keyToHex } from '../lib/color';
import { parseLands, parseWaters, serializeWaters } from '../lib/io/watersIO';
import { parseMaritime } from '../lib/maritime/settings';
import { waterKind, waterName } from '../lib/water/waterTable';
import { useLandStore } from './landStore';
import { useMaritimeStore } from './maritimeStore';
import { isColorRole, newId, type ColorRole } from '../lib/model';
import { worldBordersToCSV } from '../lib/io/borderTables';
import { ensureTargetInWorker, onWorkerLayersRestored } from './workerLayers';
import { latLonToVec3, type LatLon } from '../lib/geo/coords';
import { fitFovDeg } from '../lib/geo/projection';
import {
  clearRegionMap,
  extractBoundary,
  measureAllBorders,
  labelWater,
  loadRegionMap,
  measureBoundary,
  onAnalysisWorkerReset,
  type ProgressHandler,
  waterAtPixel,
} from '../workers/analysisClient';
import {
  useAppStore,
  type BoundaryRecord,
  type BoundaryResult,
  type BoundarySubjectRef,
  type WaterBodyInfo,
  type WaterMetaEntry,
} from './appStore';

// ---------------------------------------------------------------------------
// 計測対象レイヤーの色ラン表現
// ---------------------------------------------------------------------------

/** 海域区分マップの File（Worker が作り直されたときに送り直す。Blob ハンドルなので軽い） */
let regionFile: { version: number; file: Blob } | null = null;

onAnalysisWorkerReset(() => {
  // Worker 側の状態（水塊・海域区分・抽出結果）は失われた
  const st = useAppStore.getState();
  if (st.water) st.setWater(null);
});

onWorkerLayersRestored(() => {
  // 計測対象を読み直し終えたら、海域区分マップを送り直して計測を作り直す
  const st = useAppStore.getState();
  if (regionFile && st.regionMap) void loadRegionMap(regionFile.version, regionFile.file).catch(() => undefined);
  void refreshAll();
});

// ---------------------------------------------------------------------------
// 役割・水塊の分類
// ---------------------------------------------------------------------------

export function roleOfKey(key: number): ColorRole {
  const e = useAppStore.getState().palette[keyToHex(key)];
  return e && isColorRole(e.role) ? e.role : 'land';
}

/** 画像に出現する色のうち領土以外の役割のもの（[色, 役割]、色順） */
function nonLandRoles(): [number, ColorRole][] {
  const { target, palette } = useAppStore.getState();
  if (!target) return [];
  const out: [number, ColorRole][] = [];
  for (const c of target.stats.colors) {
    const r = palette[keyToHex(c.key)]?.role;
    if (r && r !== 'land') out.push([c.key, r]);
  }
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

function rolesSignature(roles: [number, ColorRole][]): string {
  return roles.map(([k, r]) => `${k}:${r[0]}`).join(',');
}

export function waterKindOf(b: WaterBodyInfo, meta: Record<string, WaterMetaEntry> = useAppStore.getState().waterMeta): WaterKind {
  return waterKind(b, meta);
}

/** 水塊の表示名（面積タブ・海岸線タブ・領海タブで共通の waterMeta から） */
export function waterNameOf(b: WaterBodyInfo, meta: Record<string, WaterMetaEntry> = useAppStore.getState().waterMeta): string {
  return waterName(b, meta);
}

function kindsSignature(): string {
  const { water, waterMeta } = useAppStore.getState();
  if (!water || water.status !== 'ready') return '';
  let s = '';
  for (const b of water.bodies) s += waterKindOf(b, waterMeta) === 'sea' ? 's' : 'l';
  return s;
}

let waterVersion = 0;
let waterPromise: Promise<boolean> | null = null;

/** 水塊のラベリングが最新でなければやり直す。成功したら true */
export async function ensureWater(): Promise<boolean> {
  const st = useAppStore.getState();
  const target = st.target;
  if (!target) return false;
  const roles = nonLandRoles();
  const sig = rolesSignature(roles);
  const w = st.water;
  if (w && w.targetId === target.id && w.rolesSig === sig) {
    if (w.status === 'ready') return true;
    if (w.status === 'labeling' && waterPromise) return waterPromise;
    if (w.status === 'error') return false;
  }
  const version = ++waterVersion;
  st.setWater({ targetId: target.id, version, rolesSig: sig, status: 'labeling', bodies: [] });
  const p = (async () => {
    try {
      await ensureTargetInWorker(target.id);
      const res = await labelWater(target.id, version, roles);
      const now = useAppStore.getState();
      if (now.water?.version !== version) return false;
      const bodies: WaterBodyInfo[] = res.bodies.map((b) => ({ ...b, seedKey: waterSeedKey(target.width, target.height, b) }));
      now.setWater({ ...now.water, status: 'ready', bodies });
      return true;
    } catch (e) {
      const now = useAppStore.getState();
      if (now.water?.version === version) now.setWater({ ...now.water, status: 'error', error: (e as Error).message });
      return false;
    }
  })();
  waterPromise = p;
  return p;
}

// ---------------------------------------------------------------------------
// 境界の抽出・計測
// ---------------------------------------------------------------------------

let regionVersion = 0;
let boundarySeq = 0;
let waterBoundarySeq = 0;
let measureTimer: ReturnType<typeof setTimeout> | null = null;

function inputSignature(): string {
  const st = useAppStore.getState();
  return `${st.water?.version ?? 0}|${kindsSignature()}|${st.regionMap?.version ?? 0}`;
}

function kindsArray(): Uint8Array<ArrayBuffer> {
  const { water, waterMeta } = useAppStore.getState();
  const n = water?.bodies.length ?? 0;
  const a = new Uint8Array(Math.max(1, n));
  if (water) for (const b of water.bodies) a[b.id] = waterKindOf(b, waterMeta) === 'lake' ? 1 : 0;
  return a;
}

type Slot = 'boundary' | 'waterBoundary';

function slotState(slot: Slot): BoundaryResult | null {
  return useAppStore.getState()[slot];
}

function patchSlot(slot: Slot, patch: Partial<BoundaryResult>): void {
  const st = useAppStore.getState();
  if (slot === 'boundary') st.patchBoundary(patch);
  else st.patchWaterBoundary(patch);
}

function setSlot(slot: Slot, b: BoundaryResult | null): void {
  const st = useAppStore.getState();
  if (slot === 'boundary') st.setBoundary(b);
  else st.setWaterBoundary(b);
}

function nextSeq(slot: Slot): number {
  return slot === 'boundary' ? ++boundarySeq : ++waterBoundarySeq;
}

function currentSeq(slot: Slot): number {
  return slot === 'boundary' ? boundarySeq : waterBoundarySeq;
}

/** Worker からの進捗を、その計測の表示に反映する（新しい計測が始まっていたら無視） */
function slotProgress(slot: Slot, seq: number): ProgressHandler {
  let last = -1;
  return (_stage, ratio) => {
    if (seq !== currentSeq(slot)) return;
    const r = ratio === null ? null : Math.round(ratio * 100) / 100;
    if (r === last) return;
    last = r ?? -1;
    patchSlot(slot, { progress: r });
  };
}

/** 対象の境界を抽出して計測する */
async function runSlot(slot: Slot, subject: BoundarySubjectRef): Promise<void> {
  const st = useAppStore.getState();
  const target = st.target;
  if (!target) return;
  const seq = nextSeq(slot);
  const prev = slotState(slot);
  const same = prev && sameSubject(prev.subject, subject) && prev.targetId === target.id;
  setSlot(slot, {
    subject,
    targetId: target.id,
    status: 'extracting',
    extractId: -1,
    inputSig: '',
    epsKm: null,
    polygon: null,
    // 同じ対象の再計算中は古い線を表示したままにする
    groups: same ? prev.groups : [],
  });
  try {
    if (!(await ensureWater())) throw new Error(useAppStore.getState().water?.error ?? '水塊を判定できませんでした。');
    if (seq !== currentSeq(slot)) return;
    let wsubject;
    if (subject.kind === 'color') {
      const stat = target.stats.colors.find((c) => c.key === subject.key);
      if (!stat) throw new Error('その色は画像にありません。');
      wsubject = { kind: 'color' as const, key: subject.key, minY: stat.minY, maxY: stat.maxY };
    } else {
      const body = useAppStore.getState().water?.bodies.find((b) => b.seedKey === subject.seedKey);
      if (!body) throw new Error('水域が見つかりません（役割を変えたため番号が変わった可能性があります）。');
      wsubject = { kind: 'water' as const, id: body.id };
    }
    const sig = inputSignature();
    await ensureTargetInWorker(target.id);
    const res = await extractBoundary(
      target.id,
      useAppStore.getState().water!.version,
      useAppStore.getState().regionMap?.version ?? 0,
      wsubject,
      kindsArray(),
      slotProgress(slot, seq),
    );
    if (seq !== currentSeq(slot)) return;
    patchSlot(slot, { extractId: res.extractId, inputSig: sig, status: 'measuring', progress: null });
    await measureSlot(slot, seq);
  } catch (e) {
    if (seq !== currentSeq(slot)) return;
    patchSlot(slot, { status: 'error', error: (e as Error).message });
  }
}

async function measureSlot(slot: Slot, seq = currentSeq(slot)): Promise<void> {
  const b = slotState(slot);
  if (!b || b.extractId < 0) return;
  const st = useAppStore.getState();
  const epsKm = st.coastEpsKm;
  const polygon = slot === 'boundary' ? st.areaFilter : null;
  const extractId = b.extractId;
  patchSlot(slot, { status: 'measuring', progress: null });
  try {
    const r = await measureBoundary(extractId, epsKm / st.settings.radiusKm, polygon, slotProgress(slot, seq));
    if (seq !== currentSeq(slot) || slotState(slot)?.extractId !== extractId) return;
    patchSlot(slot, { status: 'ready', error: undefined, groups: r.groups, epsKm, polygon });
  } catch (e) {
    if (seq !== currentSeq(slot)) return;
    const msg = (e as Error).message;
    // Worker のキャッシュから消えていたら抽出からやり直す
    if (msg.includes('見つかりません')) void runSlot(slot, b.subject);
    else patchSlot(slot, { status: 'error', error: msg });
  }
}

function sameSubject(a: BoundarySubjectRef, b: BoundarySubjectRef): boolean {
  if (a.kind === 'color' && b.kind === 'color') return a.key === b.key;
  if (a.kind === 'water' && b.kind === 'water') return a.seedKey === b.seedKey;
  return false;
}

/** 領土の色の境界を計測する（海岸線タブ・地図で国を選んだとき） */
export function runBoundaryForColor(key: number): Promise<void> {
  return runSlot('boundary', { kind: 'color', key });
}

/** 水塊の総湖岸線と国ごとの内訳を計測する（選択は変えない。選択は selectionActions が選択ロックに従って行う） */
export async function measureWaterBody(id: number): Promise<void> {
  const st = useAppStore.getState();
  const body = st.water?.bodies.find((b) => b.id === id);
  if (!body) return;
  await runSlot('waterBoundary', { kind: 'water', id, seedKey: body.seedKey });
}

/** 水塊の湖岸線の計測結果を捨てる */
export function cancelWaterMeasure(): void {
  waterBoundarySeq++;
  useAppStore.getState().setWaterBoundary(null);
}

/** 地図のピクセル (x, y) の水塊番号（水でなければ null） */
export async function waterIdAt(x: number, y: number): Promise<number | null> {
  const st = useAppStore.getState();
  const target = st.target;
  if (!target) return null;
  if (!(await ensureWater())) return null;
  const w = useAppStore.getState().water;
  if (!w || w.status !== 'ready') return null;
  try {
    await ensureTargetInWorker(target.id);
    const r = await waterAtPixel(target.id, w.version, x, y);
    return r.id < 0 ? null : r.id;
  } catch (e) {
    useAppStore.getState().toast('error', (e as Error).message);
    return null;
  }
}

/** ε・範囲・惑星半径が変わったら計測だけやり直す（スライダー操作中は少し待つ） */
export function scheduleRemeasure(delay = 90): void {
  if (measureTimer) clearTimeout(measureTimer);
  measureTimer = setTimeout(() => {
    measureTimer = null;
    void measureSlot('boundary');
    void measureSlot('waterBoundary');
  }, delay);
}

export function setCoastEpsilon(epsKm: number): void {
  useAppStore.getState().setCoastEpsKm(epsKm);
  scheduleRemeasure();
}

/** 役割・水塊の分類・海域区分マップが変わったら抽出からやり直す */
async function refreshAll(): Promise<void> {
  const st = useAppStore.getState();
  if (!st.target) return;
  const active = st.tab === 'coast' || st.boundary !== null || st.waterBoundary !== null;
  if (!active) return;
  const ok = await ensureWater();
  if (!ok) return;
  const now = useAppStore.getState();
  const sig = inputSignature();
  if (now.boundary && now.boundary.inputSig !== sig && now.boundary.status !== 'extracting') {
    const subj = now.boundary.subject;
    if (subj.kind === 'color' && roleOfKey(subj.key) !== 'land') now.setBoundary(null);
    else void runSlot('boundary', subj);
  }
  if (now.waterBoundary && now.waterBoundary.inputSig !== sig && now.waterBoundary.status !== 'extracting') {
    const subj = now.waterBoundary.subject;
    const body = subj.kind === 'water' ? now.water?.bodies.find((b) => b.seedKey === subj.seedKey) : undefined;
    if (!body) {
      if (now.selectedWaterId !== null) now.selectWater(null);
      now.setWaterBoundary(null);
    } else {
      if (now.selectedWaterId !== body.id) now.selectWater(body.id);
      void runSlot('waterBoundary', { kind: 'water', id: body.id, seedKey: body.seedKey });
    }
  }
}

let refreshTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshAll();
  }, 60);
}

useAppStore.subscribe((s, prev) => {
  if (s.target !== prev.target) {
    regionFile = regionFile && s.regionMap ? regionFile : null;
    return;
  }
  if (s.palette !== prev.palette || s.waterMeta !== prev.waterMeta || s.regionMap !== prev.regionMap) scheduleRefresh();
  if (s.tab === 'coast' && prev.tab !== 'coast') {
    void ensureWater();
    // 海岸線タブを開いたとき、選択中の国があれば計測する
    const key = s.selectedKey;
    if (key !== null && roleOfKey(key) === 'land' && !(s.boundary?.subject.kind === 'color' && s.boundary.subject.key === key)) {
      void runBoundaryForColor(key);
    }
    // 面積タブなどで水塊を選んでいたら、その湖岸線を計測する
    if (s.selectedWaterId !== null && !s.waterBoundary) void measureWaterBody(s.selectedWaterId);
  }
  // 海岸線タブで国を選び直したら自動で計測する
  if (s.tab === 'coast' && s.selectedKey !== prev.selectedKey && s.selectedKey !== null && roleOfKey(s.selectedKey) === 'land') {
    void runBoundaryForColor(s.selectedKey);
  }
  if (s.areaFilter !== prev.areaFilter) scheduleRemeasure(0);
  if (s.settings.radiusKm !== prev.settings.radiusKm) scheduleRemeasure(0);
});

// ---------------------------------------------------------------------------
// 海域区分マップ
// ---------------------------------------------------------------------------

export async function loadRegionMapFile(file: File): Promise<void> {
  const st = useAppStore.getState();
  st.setBusy({ label: `${file.name}（海域区分マップ）を読み込み中…`, ratio: null });
  try {
    const version = ++regionVersion;
    regionFile = { version, file };
    const res = await loadRegionMap(version, file);
    const now = useAppStore.getState();
    now.setRegionMap({ name: file.name, width: res.width, height: res.height, version, colors: res.colors });
    const t = now.target;
    if (Math.abs(res.width - res.height * 2) > 1) {
      now.toast('info', `海域区分マップが 2:1 ではありません（${res.width}×${res.height}px）。縦横の比率で対応させます。`);
    } else if (t && (t.width !== res.width || t.height !== res.height)) {
      now.toast('info', `海域区分マップ（${res.width}×${res.height}px）は計測対象と解像度が違うため、比率で対応させます。`);
    } else {
      now.toast('success', `海域区分マップを読み込みました（${res.colors.length} 色）`);
    }
  } catch (e) {
    regionFile = null;
    useAppStore.getState().toast('error', `${file.name}: ${(e as Error).message}`);
  } finally {
    useAppStore.getState().setBusy(null);
  }
}

export async function pickRegionMap(): Promise<void> {
  const files = await pickFiles('image/png,.png', false);
  if (files[0]) await loadRegionMapFile(files[0]);
}

export async function removeRegionMap(): Promise<void> {
  regionVersion++;
  regionFile = null;
  useAppStore.getState().setRegionMap(null);
  try {
    await clearRegionMap();
  } catch {
    /* Worker が落ちていても状態は消えている */
  }
}

/** 海域区分の色名と水域の名前・分類を JSON で書き出す */
export function exportWatersJson(): void {
  const { regionPalette, waterMeta } = useAppStore.getState();
  const { settings, bodies } = useMaritimeStore.getState();
  const land = useLandStore.getState();
  downloadText(
    `waters_${timestamp()}.json`,
    serializeWaters(regionPalette, waterMeta, { settings, bodies }, { settings: land.settings, masses: land.meta }),
    'application/json',
  );
}

export async function importWatersJson(): Promise<void> {
  const files = await pickFiles('application/json,.json', false);
  const f = files[0];
  if (!f) return;
  try {
    const text = await f.text();
    const { regions, waterBodies } = parseWaters(text);
    const st = useAppStore.getState();
    st.mergeRegionPalette(regions);
    for (const [k, v] of Object.entries(waterBodies)) st.updateWaterMeta(k, v);
    // 領海・EEZ の設定が含まれていれば読み込む
    if (text.includes('"maritime"')) {
      try {
        const m = parseMaritime(text);
        useMaritimeStore.getState().replaceAll(m.settings, m.bodies);
      } catch {
        /* 含まれていなければ無視 */
      }
    }
    // 大陸・島の設定・名前・メモが含まれていれば読み込む
    const lands = parseLands(text);
    if (lands) {
      useLandStore.getState().updateSettings(lands.settings);
      useLandStore.getState().mergeMeta(lands.masses);
    }
    st.toast(
      'success',
      `海域 ${Object.keys(regions).length} 件・水域 ${Object.keys(waterBodies).length} 件${lands ? `・大陸／島 ${Object.keys(lands.masses).length} 件` : ''}の設定を読み込みました`,
    );
  } catch (e) {
    useAppStore.getState().toast('error', `${f.name}: ${(e as Error).message}`);
  }
}

// ---------------------------------------------------------------------------
// 表示用の名前・計測リストへの保存
// ---------------------------------------------------------------------------

export function colorLabel(key: number): string {
  const hex = keyToHex(key);
  const n = useAppStore.getState().palette[hex]?.name;
  return n ? `${n}（${hex}）` : hex;
}

export function regionLabel(key: number): string {
  if (key < 0) return '（区分なし）';
  const hex = keyToHex(key);
  const n = useAppStore.getState().regionPalette[hex]?.name;
  return n ? `${n}（${hex}）` : hex;
}

/** 境界の相手の名前（国境: 隣国、海岸線・湖岸線: 水域、水塊が対象なら国） */
export function partnerLabel(g: Pick<GroupMeasure, 'cat' | 'nb'>, subjectKind: 'color' | 'water'): string {
  if (subjectKind === 'water') return g.nb >= 0 ? colorLabel(g.nb) : '透過（未塗り）';
  if (g.cat === 'coast' || g.cat === 'lake') {
    const w = useAppStore.getState().water;
    const b = w?.bodies[g.nb];
    return b ? waterNameOf(b) : '（水域）';
  }
  if (g.nb < 0) return '透過（未塗り）';
  return colorLabel(g.nb);
}

export function subjectLabel(subject: BoundarySubjectRef): string {
  if (subject.kind === 'color') return colorLabel(subject.key);
  const b = useAppStore.getState().water?.bodies.find((x) => x.seedKey === subject.seedKey);
  return b ? waterNameOf(b) : '水域';
}

/** 地図表示用に保存する頂点数の上限（これを超えたら線は保存しない） */
const MAX_SAVED_POINTS = 200_000;

export function saveBoundaryRecord(slot: Slot, name: string): BoundaryRecord | null {
  const st = useAppStore.getState();
  const b = st[slot];
  if (!b || b.status !== 'ready' || b.epsKm === null) return null;
  const t = categoryTotals(b.groups);
  const totals = { coast: t.coast.lengthRad, lake: t.lake.lengthRad, border: t.border.lengthRad, other: t.other.lengthRad };
  const rows = b.groups.map((g) => ({
    cat: g.cat,
    partner: partnerLabel(g, b.subject.kind),
    region: g.cat === 'coast' || g.cat === 'lake' ? regionLabel(g.reg) : '',
    lengthRad: g.lengthRad,
  }));
  let points = 0;
  for (const g of b.groups) points += g.pointCount;
  let lines: BoundaryRecord['lines'] = null;
  if (points <= MAX_SAVED_POINTS) {
    lines = b.groups.map((g) => ({
      cat: g.cat,
      latlon: Array.from(g.latlon, (v) => Math.round(v * 1e5) / 1e5),
      offsets: Array.from(g.offsets),
    }));
  }
  const hex = b.subject.kind === 'color' ? keyToHex(b.subject.key) : null;
  const rec: BoundaryRecord = {
    id: newId(),
    name: name.trim() || `${subjectLabel(b.subject)} の境界${b.polygon ? '（範囲）' : ''}`,
    createdAt: new Date().toISOString(),
    subjectLabel: subjectLabel(b.subject),
    subjectHex: hex,
    epsKm: b.epsKm,
    polygon: b.polygon,
    totals,
    rows,
    lines,
    visible: true,
  };
  st.addBoundaryRecord(rec);
  st.toast(
    lines ? 'success' : 'info',
    lines ? `計測リストに「${rec.name}」を保存しました` : `「${rec.name}」を保存しました（頂点が多いため地図用の線は保存していません）`,
  );
  return rec;
}

/** 1 つの隣接国との国境を計測リストに保存する */
export function saveBorderRecord(nb: number, name: string): BoundaryRecord | null {
  const st = useAppStore.getState();
  const b = st.boundary;
  if (!b || b.status !== 'ready' || b.epsKm === null || b.subject.kind !== 'color') return null;
  const g = b.groups.find((x) => x.cat === 'border' && x.nb === nb);
  if (!g) return null;
  const pair = `${colorLabel(b.subject.key)} – ${colorLabel(nb)}`;
  const rec: BoundaryRecord = {
    id: newId(),
    name: name.trim() || `${pair} 国境`,
    createdAt: new Date().toISOString(),
    subjectLabel: pair,
    subjectHex: keyToHex(b.subject.key),
    epsKm: b.epsKm,
    polygon: b.polygon,
    totals: { coast: 0, lake: 0, border: g.lengthRad, other: 0 },
    rows: [{ cat: 'border', partner: colorLabel(nb), region: '', lengthRad: g.lengthRad }],
    lines:
      g.pointCount <= MAX_SAVED_POINTS
        ? [{ cat: 'border', latlon: Array.from(g.latlon, (v) => Math.round(v * 1e5) / 1e5), offsets: Array.from(g.offsets) }]
        : null,
    visible: true,
  };
  st.addBoundaryRecord(rec);
  st.toast('success', `計測リストに「${rec.name}」を保存しました`);
  return rec;
}

/** 平滑化後の線全体が収まるように地図（または図法ビュー）を動かす */
export function zoomToLines(latlon: Float64Array): void {
  const st = useAppStore.getState();
  const n = latlon.length / 2;
  if (n === 0) return;
  const step = Math.max(1, Math.floor(n / 4000));
  const pts: LatLon[] = [];
  for (let i = 0; i < n; i += step) pts.push({ lat: latlon[i * 2], lon: latlon[i * 2 + 1] });
  pts.push({ lat: latlon[(n - 1) * 2], lon: latlon[(n - 1) * 2 + 1] });
  if (st.viewMode === 'projection') {
    let x = 0,
      y = 0,
      z = 0;
    const vs = pts.map((p) => latLonToVec3(p));
    for (const v of vs) {
      x += v[0];
      y += v[1];
      z += v[2];
    }
    const len = Math.hypot(x, y, z);
    if (len < 1e-9) return;
    x /= len;
    y /= len;
    z /= len;
    let maxAng = 0;
    for (const v of vs) maxAng = Math.max(maxAng, Math.acos(Math.max(-1, Math.min(1, v[0] * x + v[1] * y + v[2] * z))));
    const lat0 = (Math.asin(z) * 180) / Math.PI;
    const lon0 = (Math.atan2(y, x) * 180) / Math.PI;
    st.setProjection(
      { lat0, lon0, rot: 0, fov: fitFovDeg(st.projection.kind, Math.max(maxAng * 1.1, 0.2 * (Math.PI / 180))) },
      { animate: true },
    );
  } else {
    // 2D 地図は左右に折り返して表示しないので、日付変更線をまたぐ国境はその緯度帯の全幅で表示する
    st.requestView({ kind: 'fitLatLon', points: pts });
  }
}

let worldBordersBusy = false;

/** マップ上のすべての隣接国ペアの国境長を CSV で書き出す */
export async function exportWorldBordersCsv(): Promise<void> {
  if (worldBordersBusy) return;
  const st = useAppStore.getState();
  const target = st.target;
  if (!target) return;
  worldBordersBusy = true;
  st.setBusy({ label: '全ペアの国境を計測中…', ratio: null });
  try {
    if (!(await ensureWater())) throw new Error(useAppStore.getState().water?.error ?? '水域を判定できませんでした。');
    await ensureTargetInWorker(target.id);
    const now = useAppStore.getState();
    const epsKm = now.coastEpsKm;
    const radiusKm = now.settings.radiusKm;
    const res = await measureAllBorders(target.id, now.water!.version, epsKm / radiusKm, (stage, ratio) => {
      useAppStore.getState().setBusy({ label: stage === 'pairs' ? '全ペアの国境を抽出中…' : '全ペアの国境を平滑化・計測中…', ratio });
    });
    const pal = useAppStore.getState().palette;
    const rows = res.pairs.map((p) => {
      const aHex = keyToHex(p.a);
      const bHex = keyToHex(p.b);
      return {
        aHex,
        aName: pal[aHex]?.name ?? '',
        bHex,
        bName: pal[bHex]?.name ?? '',
        lengthKm: p.lengthRad * radiusKm,
        rawKm: p.rawLengthRad * radiusKm,
        segmentCount: p.segmentCount,
      };
    });
    downloadText(`borders_all_pairs_${timestamp()}.csv`, worldBordersToCSV({ epsKm, radiusKm }, rows), 'text/csv', true);
    useAppStore.getState().toast('success', `隣接国ペア ${rows.length.toLocaleString()} 組の国境長を書き出しました（ε = ${epsKm} km）`);
  } catch (e) {
    useAppStore.getState().toast('error', `全ペアの国境長を計測できませんでした: ${(e as Error).message}`);
  } finally {
    worldBordersBusy = false;
    useAppStore.getState().setBusy(null);
  }
}

/** 計測中の表示 */
export function boundaryStatusText(b: BoundaryResult | null): string | null {
  if (!b) return null;
  const pct = typeof b.progress === 'number' ? ` ${Math.round(b.progress * 100)}%` : '';
  if (b.status === 'extracting') return `境界を抽出中…${pct}`;
  if (b.status === 'measuring') return `平滑化・計測中…${pct}`;
  return null;
}

/** 水塊の分類を切り替える（既定に戻すときは kind を外す） */
export function setWaterKind(b: WaterBodyInfo, kind: WaterKind): void {
  const st = useAppStore.getState();
  st.updateWaterMeta(b.seedKey, { kind: kind === b.defaultKind ? undefined : kind });
}

export { isColorRole };
