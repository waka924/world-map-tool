import type { ExportProjectionTarget } from '../lib/geo/outputProjection';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ImageStats } from '../lib/analysis/colorStats';
import type { BoundaryCategory, GroupMeasure } from '../lib/coast/boundary';
import type { WaterBody, WaterKind } from '../lib/coast/water';
import { EARTH_MEAN_RADIUS_KM } from '../lib/geo/constants';
import type { LatLon } from '../lib/geo/coords';
import { isEmptyEntry } from '../lib/io/paletteIO';
import {
  EMPTY_ENTRY,
  MEASURE_KIND_COLORS,
  newId,
  normalizePaletteEntry,
  type MeasureKind,
  type Measurement,
  type Palette,
  type PaletteEntry,
} from '../lib/model';
import type { PngSourceInfo } from '../lib/png/decode';
import type { IndexBits } from '../lib/raster/indexer';
import { isGridStepSetting, type GridStepSetting } from '../lib/geo/grid';
import type { CropRect } from '../lib/raster/cropGuide';
import type { ProjectionState } from '../lib/geo/projection';
import { DEFAULT_HIGHLIGHT_COLOR, DEFAULT_HIGHLIGHT_OPACITY, sanitizeHighlightColor, sanitizeHighlightOpacity } from '../lib/highlight';
import { applyHover, applySelect, NO_SELECTION, type SelectOutcome } from '../lib/selection';
import { setWaterMetaEntry } from '../lib/water/waterTable';
import { APP_SHARED_FIELDS } from '../lib/workspace/sharedPrefs';
import { workspaceStorage } from './workspaceNs';

/** メインの保存キー（プリセットを開いている間は後ろに @preset:<id> が付いた別のキーに保存する。src/lib/workspace/nsStorage.ts） */
export const APP_STORE_KEY = 'fictional-map-tool:v1';
/** 海岸線の簡略化の幅（km）の既定値 */
export const DEFAULT_COAST_EPS_KM = 10;

// ---------------------------------------------------------------------------
// 型
// ---------------------------------------------------------------------------

export interface ImageLayer {
  id: string;
  name: string;
  width: number;
  height: number;
  info: PngSourceInfo;
  /**
   * 画素は解析 Worker が色 ID のインデックスとして持ち、GPU にはタイルで載せる（UI スレッドは RGBA を持たない）。
   * ここにあるのは ID → 0xRRGGBB の表（[0] = -1 = 透過）と、インデックスのビット幅だけ。
   */
  palette: Int32Array<ArrayBuffer>;
  colorCount: number;
  bits: IndexBits;
}

export interface TargetLayer extends ImageLayer {
  stats: ImageStats;
}

export interface OverlayLayer extends ImageLayer {
  visible: boolean;
  opacity: number;
  /** 計測対象レイヤーの上に重ねるか下に敷くか */
  placement: 'above' | 'below';
}

/** select: 選択 / distance: 2点距離 / polyline: ポリライン / area: 海岸線・国境を測る範囲（多角形）の指定 */
export type Mode = 'select' | 'distance' | 'polyline' | 'area';
/** 地図の表示方法：正距円筒の 2D 地図 / 方位図法ビュー */
export type ViewMode = 'map' | 'projection';
export type PanelTab = 'area' | 'coast' | 'maritime' | 'measure' | 'projection';
export type GridStep = GridStepSetting;
export type ThemeMode = 'light' | 'dark';
/** 面積タブの表示：国・領土（色ごと）／大陸・島（陸塊ごと）／水域（水塊ごと） */
export type AreaView = 'colors' | 'land' | 'water';

export interface Settings {
  radiusKm: number;
  showGrid: boolean;
  gridStep: GridStep;
  /** true: ドットをくっきり（NEAREST）、false: なめらか（表示のみ。計算には影響しない） */
  pixelated: boolean;
  /** 海・湖の役割の色を透過して表示する（表示のみ。パレット LUT の書き換えだけで切り替わる） */
  transparentWater: boolean;
  /** 選択中の色以外を目立たなくする（2D 地図・図法ビュー共通。ダークでは暗く、ライトでは薄く） */
  dimOthers: boolean;
  /** 画面の配色 */
  theme: ThemeMode;
  /** 選択ハイライト（蛍光ペン風）の色 '#RRGGBB' */
  highlightColor: string;
  /** 選択ハイライトの塗りの不透明度（0.1〜0.85） */
  highlightOpacity: number;
}

export interface ProjectionOptions {
  showScaleBar: boolean;
  /** 選択中の色だけを切り抜いて表示（透過背景） */
  isolate: boolean;
  /** 図法ビューで国をクリックしたら、その国の球面重心へ自動センタリング */
  clickToCenter: boolean;
  /** 方位固定：ドラッグで回転角を変えずに中心だけ動かす（OFF なら 3D トラックボールの自由回転） */
  lockBearing: boolean;
}

export type ExportBackground = 'transparent' | 'dark' | 'white';

/** 等倍切り出しの範囲の決め方 */
export type NativeCropRange = 'selection' | 'view' | 'manual';

export interface NativeCropOptions {
  range: NativeCropRange;
  /** 選択範囲にフィットするときの余白（元画像 px） */
  margin: number;
  /** 手動指定（元画像 px） */
  manual: { x: number; y: number; w: number; h: number };
  /** ファイル名に座標（_x{x}_y{y}_{w}x{h}）を付ける */
  appendCoords: boolean;
  /** 経緯線グリッドを合成する */
  overlayGrid: boolean;
  /** 海岸線・国境・計測線を合成する */
  overlayLines: boolean;
}

export interface ExportOptions {
  /** 書き出し方：図法ビューを描き直す / 元画像から等倍で切り出す */
  mode: 'projection' | 'native';
  width: number;
  height: number;
  background: ExportBackground;
  /** グリッド・スケールバー・海岸線・計測線を焼き込む */
  includeOverlay: boolean;
  /** 選択中の色を輪郭で示し、ほかを目立たなくして書き出す */
  emphasize: boolean;
  native: NativeCropOptions;
  /**
   * 書き出す図法：current = いまの表示（図法ビューならその図法、2D 地図なら正距円筒）/ equirect = 常に正距円筒。
   * 保存しない（開くたびに current に戻す）。
   */
  projectionTarget: ExportProjectionTarget;
  /** 図法で書き出すとき、逆投影用の復元メタデータ（.proj.json）も一緒にダウンロードする */
  saveProjMeta: boolean;
}

/** 水塊（ラベリング結果 1 件）。seedKey は名前・海／湖の切り替えを覚えておくためのキー */
export interface WaterBodyInfo extends WaterBody {
  seedKey: string;
}

export interface WaterState {
  targetId: string;
  version: number;
  /** ラベリングに使った役割（領土以外の色）の署名 */
  rolesSig: string;
  status: 'labeling' | 'ready' | 'error';
  error?: string;
  bodies: WaterBodyInfo[];
}

/** 水塊ごとのユーザー設定（名前・海／湖の手動切り替え） */
export interface WaterMetaEntry {
  name: string;
  kind?: WaterKind;
}

export type BoundarySubjectRef = { kind: 'color'; key: number } | { kind: 'water'; id: number; seedKey: string };

/** 種別つき境界の抽出・計測結果 */
export interface BoundaryResult {
  subject: BoundarySubjectRef;
  targetId: string;
  status: 'extracting' | 'measuring' | 'ready' | 'error';
  error?: string;
  /** 抽出・計測の進み具合（0〜1、Worker からの通知） */
  progress?: number | null;
  extractId: number;
  /** 抽出に使った条件（役割・水塊の分類・海域区分マップ）の署名。変わったら抽出し直す */
  inputSig: string;
  /** groups を計算した計測スケール（km）と範囲指定 */
  epsKm: number | null;
  polygon: LatLon[] | null;
  groups: GroupMeasure[];
}

/** 海域区分マップ（読み込んだ PNG の情報。画素は Worker が持つ） */
export interface RegionMapInfo {
  name: string;
  width: number;
  height: number;
  version: number;
  colors: { key: number; count: number; areaUnit: number }[];
}

export interface RegionEntry {
  name: string;
  note: string;
}

/** 地図上で強調する組み合わせ（内訳表の行を選んだとき） */
export interface BoundaryHighlight {
  by: 'cat' | 'nb' | 'reg';
  cat?: BoundaryCategory;
  value: number;
}

export interface CoastView {
  /** 地図に表示する種別 */
  show: Record<BoundaryCategory, boolean>;
  highlight: BoundaryHighlight | null;
  /** 小さな水塊を一覧から隠すしきい値（px） */
  minWaterPx: number;
}

/** 計測リストに保存した海岸線・湖岸線・国境（長さは単位球の rad。表示時に惑星半径を掛ける） */
export interface BoundaryRecord {
  id: string;
  name: string;
  createdAt: string;
  subjectLabel: string;
  subjectHex: string | null;
  epsKm: number;
  polygon: LatLon[] | null;
  totals: Record<BoundaryCategory, number>;
  rows: {
    cat: BoundaryCategory;
    partner: string;
    region: string;
    lengthRad: number;
  }[];
  /** 地図表示用の線（平滑化後、[lat, lon, …]）。大きすぎる場合は保存しない */
  lines: { cat: BoundaryCategory; latlon: number[]; offsets: number[] }[] | null;
  visible: boolean;
}

export interface Draft {
  tool: 'distance' | 'polyline' | 'area';
  points: LatLon[];
  /** 既存の計測を編集中ならその id */
  editingId: string | null;
  /** 確定済み（保存待ち） */
  finished: boolean;
}

export type ViewRequest =
  { kind: 'fitAll' } | { kind: 'fitBox'; minU: number; minV: number; maxU: number; maxV: number } | { kind: 'fitLatLon'; points: LatLon[] };

export type DialogState =
  | {
      kind: 'aspect';
      file: File;
      width: number;
      height: number;
      as: 'target' | 'overlay';
    }
  | { kind: 'dropChoice'; file: File }
  | null;

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

const DEFAULT_SETTINGS: Settings = {
  radiusKm: EARTH_MEAN_RADIUS_KM,
  showGrid: false,
  gridStep: 'auto',
  pixelated: true,
  transparentWater: false,
  dimOthers: false,
  theme: 'light',
  highlightColor: DEFAULT_HIGHLIGHT_COLOR,
  highlightOpacity: DEFAULT_HIGHLIGHT_OPACITY,
};

export const DEFAULT_PROJECTION: ProjectionState = {
  kind: 'laea',
  lat0: 0,
  lon0: 0,
  rot: 0,
  fov: 90,
};

/** 保存されていた設定のうち、今の版で使えない値を既定に戻す */
function sanitizeSettings(s: Settings): Settings {
  return {
    ...s,
    gridStep: isGridStepSetting(s.gridStep) ? s.gridStep : DEFAULT_SETTINGS.gridStep,
    theme: s.theme === 'dark' ? 'dark' : 'light',
    highlightColor: sanitizeHighlightColor(s.highlightColor),
    highlightOpacity: sanitizeHighlightOpacity(s.highlightOpacity),
  };
}

const DEFAULT_PROJ_OPTIONS: ProjectionOptions = {
  showScaleBar: true,
  isolate: false,
  clickToCenter: true,
  lockBearing: true,
};

const DEFAULT_COAST_VIEW: CoastView = {
  show: { coast: true, lake: true, border: true, other: false },
  highlight: null,
  minWaterPx: 4,
};

const DEFAULT_EXPORT: ExportOptions = {
  width: 2048,
  height: 2048,
  background: 'transparent',
  includeOverlay: true,
  emphasize: false,
  mode: 'projection',
  projectionTarget: 'current',
  saveProjMeta: false,
  native: {
    range: 'selection',
    margin: 32,
    manual: { x: 0, y: 0, w: 1024, h: 512 },
    appendCoords: true,
    overlayGrid: false,
    overlayLines: false,
  },
};

export interface AppState {
  target: TargetLayer | null;
  overlays: OverlayLayer[];
  palette: Palette;
  measurements: Measurement[];
  settings: Settings;

  viewMode: ViewMode;
  projection: ProjectionState;
  /** 図法の中心・範囲が変わるとき、なめらかに動かすための連番（0 は即時） */
  projectionAnim: number;
  projOptions: ProjectionOptions;
  exportOptions: ExportOptions;
  coastEpsKm: number;
  water: WaterState | null;
  waterMeta: Record<string, WaterMetaEntry>;
  /** 選択中の水塊（色の選択とは排他。どちらかを選んでいる間は選択ロック） */
  selectedWaterId: number | null;
  /** 選択中の水塊の目印（ラベリングし直して番号が変わっても同じ水塊を指す） */
  selectedWaterSeed: string | null;
  /** 選択中の陸塊（大陸・島。色・水塊の選択とは排他） */
  selectedLandId: number | null;
  /** 選択中の陸塊の目印（ラベリングし直して番号が変わっても同じ陸塊を指す） */
  selectedLandSeed: string | null;
  boundary: BoundaryResult | null;
  waterBoundary: BoundaryResult | null;
  coastView: CoastView;
  /** 内訳表の行にマウスを乗せている間だけの強調（保存しない） */
  boundaryHover: BoundaryHighlight | null;
  /** 海岸線・国境を測る範囲（球面多角形）。null なら全体 */
  areaFilter: LatLon[] | null;
  regionMap: RegionMapInfo | null;
  regionPalette: Record<string, RegionEntry>;
  boundaryRecords: BoundaryRecord[];

  mode: Mode;
  tab: PanelTab;
  areaView: AreaView;
  selectedKey: number | null;
  /** テーブル行ホバー中の色（何も選択していないときだけの地図ハイライト用） */
  hoverRowKey: number | null;
  /** 地図クリックで名前入力欄にフォーカスさせるための連番 */
  focusRequest: number;
  selectedMeasurementId: string | null;
  draft: Draft | null;
  viewRequest: (ViewRequest & { nonce: number }) | null;
  busy: { label: string; ratio: number | null } | null;
  dialog: DialogState;
  toasts: Toast[];

  setTarget(layer: TargetLayer): void;
  addOverlay(layer: Omit<OverlayLayer, 'visible' | 'opacity' | 'placement'>): void;
  updateOverlay(id: string, patch: Partial<Pick<OverlayLayer, 'visible' | 'opacity' | 'placement' | 'name'>>): void;
  removeOverlay(id: string): void;

  updatePaletteEntry(hex: string, patch: Partial<PaletteEntry>): void;
  removePaletteEntry(hex: string): void;
  mergePalette(p: Palette): void;

  updateSettings(patch: Partial<Settings>): void;
  setViewMode(mode: ViewMode): void;
  setProjection(patch: Partial<ProjectionState>, opts?: { animate?: boolean }): void;
  updateProjOptions(patch: Partial<ProjectionOptions>): void;
  updateExportOptions(patch: Partial<ExportOptions>): void;
  setCoastEpsKm(eps: number): void;
  setWater(water: WaterState | null): void;
  updateWaterMeta(seedKey: string, patch: Partial<WaterMetaEntry>): void;
  /** 水塊の選択を直接書き換える（ラベリングのやり直しに追従するときなど。ロックは見ない） */
  selectWater(id: number | null): void;
  /** 水塊を選ぶ（選択ロックに従う：ほかを選択中なら切り替えない） */
  trySelectWater(id: number, seedKey: string): SelectOutcome;
  /** 陸塊の番号を直接書き換える（ラベリングのやり直しに追従するとき。ロックは見ない） */
  selectLandId(id: number): void;
  /** 陸塊を選ぶ（選択ロックに従う） */
  trySelectLand(id: number, seedKey: string): SelectOutcome;
  setBoundary(b: BoundaryResult | null): void;
  patchBoundary(patch: Partial<BoundaryResult>): void;
  setWaterBoundary(b: BoundaryResult | null): void;
  patchWaterBoundary(patch: Partial<BoundaryResult>): void;
  updateCoastView(patch: Partial<CoastView>): void;
  setBoundaryHover(h: BoundaryHighlight | null): void;
  setAreaFilter(poly: LatLon[] | null): void;
  setRegionMap(info: RegionMapInfo | null): void;
  updateRegionEntry(hex: string, patch: Partial<RegionEntry>): void;
  mergeRegionPalette(p: Record<string, RegionEntry>): void;
  addBoundaryRecord(r: BoundaryRecord): void;
  updateBoundaryRecord(id: string, patch: Partial<Omit<BoundaryRecord, 'id'>>): void;
  removeBoundaryRecord(id: string): void;
  setMode(mode: Mode): void;
  setTab(tab: PanelTab): void;
  setAreaView(v: AreaView): void;
  /** 色（国・管区）を選ぶ（選択ロックに従う：ほかを選択中なら切り替えず、同じものなら何もしない） */
  selectColor(key: number, opts?: { focus?: boolean }): SelectOutcome;
  /** 選択を解除する（「解除 ×」ボタンからだけ呼ぶ） */
  clearSelection(): void;
  setHoverRow(key: number | null): void;

  addDraftPoint(p: LatLon): void;
  moveDraftPoint(index: number, p: LatLon): void;
  popDraftPoint(): void;
  finishDraft(): void;
  cancelDraft(): void;
  editMeasurement(id: string): void;
  saveDraft(meta: { name: string; kind: MeasureKind; color: string }): void;

  updateMeasurement(id: string, patch: Partial<Omit<Measurement, 'id' | 'createdAt'>>): void;
  removeMeasurement(id: string): void;
  importMeasurements(list: Measurement[]): { added: number; replaced: number };
  selectMeasurement(id: string | null): void;

  requestView(req: ViewRequest): void;
  setBusy(busy: AppState['busy']): void;
  setDialog(dialog: DialogState): void;
  toast(kind: Toast['kind'], text: string): void;
  dismissToast(id: number): void;
}

let toastSeq = 1;
let viewSeq = 1;

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      target: null,
      overlays: [],
      palette: {},
      measurements: [],
      settings: DEFAULT_SETTINGS,

      viewMode: 'map',
      projection: DEFAULT_PROJECTION,
      projectionAnim: 0,
      projOptions: DEFAULT_PROJ_OPTIONS,
      exportOptions: DEFAULT_EXPORT,
      coastEpsKm: DEFAULT_COAST_EPS_KM,
      water: null,
      waterMeta: {},
      selectedWaterId: null,
      selectedWaterSeed: null,
      selectedLandId: null,
      selectedLandSeed: null,
      boundary: null,
      waterBoundary: null,
      coastView: DEFAULT_COAST_VIEW,
      boundaryHover: null,
      areaFilter: null,
      regionMap: null,
      regionPalette: {},
      boundaryRecords: [],

      mode: 'select',
      tab: 'area',
      areaView: 'colors',
      selectedKey: null,
      hoverRowKey: null,
      focusRequest: 0,
      selectedMeasurementId: null,
      draft: null,
      viewRequest: null,
      busy: null,
      dialog: null,
      toasts: [],

      // --- レイヤー ---
      setTarget: (layer) => {
        const prev = get().target;
        const keepView = prev !== null && prev.width === layer.width && prev.height === layer.height;
        set((s) => ({
          target: layer,
          // 新しい地図に存在しない色の選択は解除（パレット設定は色コード単位なのでそのまま維持）
          selectedKey: s.selectedKey !== null && layer.stats.colors.some((c) => c.key === s.selectedKey) ? s.selectedKey : null,
          hoverRowKey: null,
          viewRequest: keepView ? s.viewRequest : { kind: 'fitAll', nonce: viewSeq++ },
          // 水塊・境界の結果は画像に結びつくので破棄
          water: null,
          selectedWaterId: null,
          selectedWaterSeed: null,
          selectedLandId: null,
          selectedLandSeed: null,
          boundary: null,
          waterBoundary: null,
        }));
      },
      addOverlay: (layer) =>
        set((s) => ({
          overlays: [...s.overlays, { ...layer, visible: true, opacity: 0.6, placement: 'above' }],
        })),
      updateOverlay: (id, patch) =>
        set((s) => ({
          overlays: s.overlays.map((o) => (o.id === id ? { ...o, ...patch } : o)),
        })),
      removeOverlay: (id) => set((s) => ({ overlays: s.overlays.filter((o) => o.id !== id) })),

      // --- パレット ---
      updatePaletteEntry: (hex, patch) =>
        set((s) => {
          const next = { ...(s.palette[hex] ?? EMPTY_ENTRY), ...patch };
          const palette = { ...s.palette };
          if (isEmptyEntry(next)) delete palette[hex];
          else palette[hex] = next;
          return { palette };
        }),
      removePaletteEntry: (hex) =>
        set((s) => {
          const palette = { ...s.palette };
          delete palette[hex];
          return { palette };
        }),
      mergePalette: (p) => set((s) => ({ palette: { ...s.palette, ...p } })),

      // --- 設定・UI ---
      updateSettings: (patch) => set((s) => ({ settings: { ...s.settings, ...patch } })),
      setViewMode: (viewMode) => set({ viewMode }),
      setProjection: (patch, opts) =>
        set((s) => ({
          projection: { ...s.projection, ...patch },
          projectionAnim: opts?.animate ? s.projectionAnim + 1 : s.projectionAnim,
        })),
      updateProjOptions: (patch) => set((s) => ({ projOptions: { ...s.projOptions, ...patch } })),
      updateExportOptions: (patch) => set((s) => ({ exportOptions: { ...s.exportOptions, ...patch } })),
      setCoastEpsKm: (coastEpsKm) => set({ coastEpsKm }),
      setWater: (water) => set({ water }),
      updateWaterMeta: (seedKey, patch) => set((s) => ({ waterMeta: setWaterMetaEntry(s.waterMeta, seedKey, patch) })),
      selectWater: (selectedWaterId) =>
        set((s) => ({
          selectedWaterId,
          selectedWaterSeed:
            selectedWaterId === null ? null : (s.water?.bodies.find((b) => b.id === selectedWaterId)?.seedKey ?? s.selectedWaterSeed),
          selectedKey: selectedWaterId === null ? s.selectedKey : null,
          selectedLandId: selectedWaterId === null ? s.selectedLandId : null,
          selectedLandSeed: selectedWaterId === null ? s.selectedLandSeed : null,
          waterBoundary: selectedWaterId === null ? null : s.waterBoundary,
        })),
      trySelectWater: (id, seedKey) => {
        const { outcome, next } = applySelect(get(), { kind: 'water', id, seedKey });
        if (next) set({ ...next, waterBoundary: null });
        return outcome;
      },
      selectLandId: (id) => set((s) => (s.selectedLandId === null ? {} : { selectedLandId: id })),
      trySelectLand: (id, seedKey) => {
        const { outcome, next } = applySelect(get(), { kind: 'land', id, seedKey });
        if (next) set({ ...next, waterBoundary: null });
        return outcome;
      },
      setBoundary: (boundary) => set({ boundary }),
      patchBoundary: (patch) => set((s) => (s.boundary ? { boundary: { ...s.boundary, ...patch } } : {})),
      setWaterBoundary: (waterBoundary) => set({ waterBoundary }),
      patchWaterBoundary: (patch) => set((s) => (s.waterBoundary ? { waterBoundary: { ...s.waterBoundary, ...patch } } : {})),
      updateCoastView: (patch) => set((s) => ({ coastView: { ...s.coastView, ...patch } })),
      setBoundaryHover: (boundaryHover) => set({ boundaryHover }),
      setAreaFilter: (areaFilter) => set({ areaFilter }),
      setRegionMap: (regionMap) => set({ regionMap }),
      updateRegionEntry: (hex, patch) =>
        set((s) => {
          const next: RegionEntry = {
            ...(s.regionPalette[hex] ?? { name: '', note: '' }),
            ...patch,
          };
          const regionPalette = { ...s.regionPalette };
          if (!next.name && !next.note) delete regionPalette[hex];
          else regionPalette[hex] = next;
          return { regionPalette };
        }),
      mergeRegionPalette: (p) => set((s) => ({ regionPalette: { ...s.regionPalette, ...p } })),
      addBoundaryRecord: (r) => set((s) => ({ boundaryRecords: [...s.boundaryRecords, r] })),
      updateBoundaryRecord: (id, patch) =>
        set((s) => ({
          boundaryRecords: s.boundaryRecords.map((r) => (r.id === id ? { ...r, ...patch } : r)),
        })),
      removeBoundaryRecord: (id) =>
        set((s) => ({
          boundaryRecords: s.boundaryRecords.filter((r) => r.id !== id),
        })),
      setMode: (mode) =>
        set((s) => {
          if (s.mode === mode) return {};
          // 編集中の下書きはモード切替で破棄（保存待ちのものも含む）
          return { mode, draft: null };
        }),
      setTab: (tab) => set({ tab }),
      setAreaView: (areaView) => set({ areaView }),
      selectColor: (key, opts) => {
        const s = get();
        const { outcome, next } = applySelect(s, { kind: 'color', key });
        if (!next) return outcome;
        // 海岸線タブで作業中なら、地図で国を選んでもタブは切り替えない
        const toArea = opts?.focus && s.tab !== 'coast';
        set({
          ...next,
          waterBoundary: null,
          tab: toArea ? 'area' : s.tab,
          areaView: toArea ? 'colors' : s.areaView,
          focusRequest: opts?.focus ? s.focusRequest + 1 : s.focusRequest,
        });
        return outcome;
      },
      clearSelection: () => set({ ...NO_SELECTION, waterBoundary: null }),
      setHoverRow: (key) =>
        set((s) => {
          const n = applyHover(s, key);
          return n === s ? {} : { hoverRowKey: n.hoverRowKey };
        }),

      // --- 計測の下書き ---
      addDraftPoint: (p) =>
        set((s) => {
          const tool = s.mode === 'distance' ? 'distance' : s.mode === 'area' ? 'area' : 'polyline';
          let d = s.draft;
          if (!d || d.finished || d.tool !== tool) d = { tool, points: [], editingId: null, finished: false };
          const points = [...d.points, p];
          const finished = tool === 'distance' && points.length >= 2;
          return { draft: { ...d, points, finished } };
        }),
      moveDraftPoint: (index, p) =>
        set((s) => {
          if (!s.draft) return {};
          const points = s.draft.points.slice();
          points[index] = p;
          return { draft: { ...s.draft, points } };
        }),
      popDraftPoint: () =>
        set((s) => {
          if (!s.draft || s.draft.points.length === 0) return {};
          const points = s.draft.points.slice(0, -1);
          return {
            draft: points.length ? { ...s.draft, points, finished: false } : null,
          };
        }),
      finishDraft: () =>
        set((s) => {
          if (!s.draft) return {};
          // 範囲指定は 3 点以上で確定し、そのまま海岸線・国境の計測範囲にする
          if (s.draft.tool === 'area') {
            if (s.draft.points.length < 3) return {};
            return { areaFilter: s.draft.points, draft: null, mode: 'select' };
          }
          if (s.draft.points.length < 2) return {};
          return { draft: { ...s.draft, finished: true } };
        }),
      cancelDraft: () => set({ draft: null }),
      editMeasurement: (id) => {
        const m = get().measurements.find((x) => x.id === id);
        if (!m) return;
        set({
          mode: 'polyline',
          selectedMeasurementId: id,
          draft: {
            tool: 'polyline',
            points: m.points.map((p) => ({ ...p })),
            editingId: id,
            finished: false,
          },
          viewRequest: {
            kind: 'fitLatLon',
            points: m.points,
            nonce: viewSeq++,
          },
        });
      },
      saveDraft: (meta) => {
        const d = get().draft;
        if (!d || d.points.length < 2) return;
        const now = new Date().toISOString();
        if (d.editingId) {
          const id = d.editingId;
          set((s) => ({
            measurements: s.measurements.map((m) => (m.id === id ? { ...m, ...meta, points: d.points, updatedAt: now } : m)),
            draft: null,
            selectedMeasurementId: id,
          }));
        } else {
          const m: Measurement = {
            id: newId(),
            ...meta,
            visible: true,
            points: d.points,
            createdAt: now,
            updatedAt: now,
          };
          set((s) => ({
            measurements: [...s.measurements, m],
            draft: null,
            selectedMeasurementId: m.id,
          }));
        }
      },

      // --- 保存済み計測 ---
      updateMeasurement: (id, patch) =>
        set((s) => ({
          measurements: s.measurements.map((m) => (m.id === id ? { ...m, ...patch, updatedAt: new Date().toISOString() } : m)),
        })),
      removeMeasurement: (id) =>
        set((s) => ({
          measurements: s.measurements.filter((m) => m.id !== id),
          selectedMeasurementId: s.selectedMeasurementId === id ? null : s.selectedMeasurementId,
          draft: s.draft?.editingId === id ? null : s.draft,
        })),
      importMeasurements: (list) => {
        let added = 0;
        let replaced = 0;
        set((s) => {
          const map = new Map(s.measurements.map((m) => [m.id, m]));
          for (const m of list) {
            if (map.has(m.id)) replaced++;
            else added++;
            map.set(m.id, m);
          }
          return { measurements: [...map.values()] };
        });
        return { added, replaced };
      },
      selectMeasurement: (id) => set({ selectedMeasurementId: id }),

      // --- その他 ---
      requestView: (req) => set({ viewRequest: { ...req, nonce: viewSeq++ } }),
      setBusy: (busy) => set({ busy }),
      setDialog: (dialog) => set({ dialog }),
      toast: (kind, text) => {
        const id = toastSeq++;
        set((s) => ({ toasts: [...s.toasts, { id, kind, text }] }));
        setTimeout(() => get().dismissToast(id), kind === 'error' ? 8000 : 3500);
      },
      dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
    }),
    {
      name: APP_STORE_KEY,
      version: 2,
      // v1 → v2（isExcluded → role）。形の変換は merge でまとめて行うので、ここではそのまま渡す
      // （migrate がないと zustand は古い版の保存内容を捨ててしまう）
      migrate: (persisted) => persisted as Partial<AppState>,
      // 名前空間（ローカル・プリセットごと）に分けて保存する。表示の好みはどの名前空間でも共通
      storage: workspaceStorage(APP_SHARED_FIELDS),
      // 永続化するのはパレット・計測・設定・図法の状態のみ（画像は保存しない）
      partialize: (s) => ({
        palette: s.palette,
        measurements: s.measurements,
        settings: s.settings,
        projection: s.projection,
        projOptions: s.projOptions,
        exportOptions: s.exportOptions,
        coastEpsKm: s.coastEpsKm,
        coastView: { ...s.coastView, highlight: null },
        waterMeta: s.waterMeta,
        regionPalette: s.regionPalette,
        boundaryRecords: s.boundaryRecords,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<
          Pick<
            AppState,
            | 'palette'
            | 'measurements'
            | 'settings'
            | 'projection'
            | 'projOptions'
            | 'exportOptions'
            | 'coastEpsKm'
            | 'coastView'
            | 'waterMeta'
            | 'regionPalette'
            | 'boundaryRecords'
          >
        >;
        // 旧形式（isExcluded）のパレットは role に移行する（true → 海、false → 領土）
        const palette: Palette = {};
        for (const [hex, e] of Object.entries(p.palette ?? {})) {
          const n = normalizePaletteEntry(e);
          if (n && !isEmptyEntry(n)) palette[hex] = n;
        }
        const proj = { ...DEFAULT_PROJECTION, ...(p.projection ?? {}) };
        const finite = [proj.lat0, proj.lon0, proj.rot, proj.fov].every(Number.isFinite);
        return {
          ...current,
          palette,
          measurements: p.measurements ?? current.measurements,
          settings: sanitizeSettings({
            ...DEFAULT_SETTINGS,
            ...(p.settings ?? {}),
          }),
          projection: finite && ['laea', 'aeqd', 'ortho'].includes(proj.kind) ? proj : DEFAULT_PROJECTION,
          projOptions: { ...DEFAULT_PROJ_OPTIONS, ...(p.projOptions ?? {}) },
          exportOptions: {
            ...DEFAULT_EXPORT,
            ...(p.exportOptions ?? {}),
            projectionTarget: DEFAULT_EXPORT.projectionTarget,
            native: {
              ...DEFAULT_EXPORT.native,
              ...(p.exportOptions?.native ?? {}),
              manual: {
                ...DEFAULT_EXPORT.native.manual,
                ...(p.exportOptions?.native?.manual ?? {}),
              },
            },
          },
          coastEpsKm: typeof p.coastEpsKm === 'number' && p.coastEpsKm > 0 ? p.coastEpsKm : current.coastEpsKm,
          coastView: {
            ...DEFAULT_COAST_VIEW,
            ...(p.coastView ?? {}),
            show: { ...DEFAULT_COAST_VIEW.show, ...(p.coastView?.show ?? {}) },
            highlight: null,
          },
          waterMeta: p.waterMeta && typeof p.waterMeta === 'object' ? p.waterMeta : {},
          regionPalette: p.regionPalette && typeof p.regionPalette === 'object' ? p.regionPalette : {},
          boundaryRecords: Array.isArray(p.boundaryRecords) ? p.boundaryRecords : [],
        };
      },
    },
  ),
);

export function defaultMeasureColor(kind: MeasureKind): string {
  return MEASURE_KIND_COLORS[kind];
}

export { DEFAULT_SETTINGS };

// ---------------------------------------------------------------------------
// カーソル位置（高頻度更新なので別ストア）
// ---------------------------------------------------------------------------

export interface CursorInfo {
  lat: number;
  lon: number;
  /** ピクセル座標（画像外なら null） */
  x: number | null;
  y: number | null;
  /** 直下の色（透過・画像外なら null） */
  key: number | null;
  alpha: number | null;
}

/** 2D 地図の表示状態（CSS px）。等倍切り出しの「現在の 2D 表示範囲」に使う */
export interface View2D {
  scale: number;
  ox: number;
  oy: number;
  cssW: number;
  cssH: number;
}

interface CursorState {
  cursor: CursorInfo | null;
  /** 最後に表示した 2D 地図の範囲 */
  view2d: View2D | null;
  /** 等倍切り出しの範囲（元画像 px）。書き出しパネルが開いている間だけ 2D 地図に破線で示す */
  cropPreview: CropRect | null;
  setView2d(v: View2D): void;
  setCropPreview(r: CropRect | null): void;
  /** 画面 px / 画像 px */
  zoom: number;
  /** 図法ビューで操作中の回転角（度）。ストアへの書き戻しは間引かれるので、コンパスはこちらで追従する */
  projRot: number | null;
  setCursor(c: CursorInfo | null): void;
  setZoom(z: number): void;
  setProjRot(r: number | null): void;
}

export const useCursorStore = create<CursorState>()((set) => ({
  cursor: null,
  view2d: null,
  cropPreview: null,
  setView2d: (view2d) => set({ view2d }),
  setCropPreview: (cropPreview) => set({ cropPreview }),
  zoom: 1,
  projRot: null,
  setCursor: (cursor) => set({ cursor }),
  setZoom: (zoom) => set({ zoom }),
  setProjRot: (projRot) => set({ projRot }),
}));
