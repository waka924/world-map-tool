import { useEffect, useRef, useState } from 'react';
import { isTypingTarget } from '../../lib/browser';
import { imageToPixel, latLonToImage, type LatLon, type Vec3 } from '../../lib/geo/coords';
import {
  applyDrag,
  grabDrag,
  interpolateProjection,
  latLonToScreenProj,
  lockedApplyDrag,
  lockedGrabDrag,
  maxFovDeg,
  MIN_FOV_DEG,
  projectionPixelZoom,
  rotateByScreenAngle,
  screenToLatLonProj,
  screenToWorldProj,
  type ProjectionFrame,
  type ProjectionState,
} from '../../lib/geo/projection';
import { handleDroppedFiles } from '../../store/actions';
import { WelcomeScreen } from '../WelcomeScreen';
import { useAppModeStore } from '../../store/appModeStore';
import { useAppStore, useCursorStore } from '../../store/appStore';
import { roleOfKey } from '../../store/boundaryActions';
import { notifySelectionLocked, pickLandAt, pickWaterAt, requestSelectColor, useSelectionMaskStore } from '../../store/selectionActions';
import { isSelectionLocked } from '../../lib/selection';
import { SelectionChip } from './SelectionChip';
import { ensureMaritimeOnGpu, toggleMaritimeBodyAt } from '../../store/maritimeActions';
import { useLandStore } from '../../store/landStore';
import { useMaritimeStore } from '../../store/maritimeStore';
import { fitSelectionInProjection, showInProjection } from '../../store/projectionActions';
import { registerExportRenderer } from './exporter';
import { MAP_THEMES, MapRenderer, type View } from './glRenderer';
import { OVERLAY_THEMES } from './overlayTheme';
import { gpuView, overlayCommon, screenLook } from './renderSpec';
import { equirectViewSpec, projectionViewSpec } from '../../lib/geo/outputProjection';
import { ensureLayerUploaded, hasUploadFailed, isPinned, isUploading, registerLayerRenderer } from './layerUpload';
import { syncDisplayTextures } from '../../store/displayVariantActions';
import { useDisplayVariantStore } from '../../store/displayVariantStore';
import { DisplayVariantSwitch } from './DisplayVariantSwitch';
import { ComparePanel } from './ComparePanel';
import { hitCompareShape } from './compareDraw';
import { moveCenter } from '../../lib/compare/shapes';
import { updateShape } from '../../store/compareActions';
import { useCompareStore } from '../../store/compareStore';
import { pixelInWorker } from '../../workers/analysisClient';
import { MeasureHud } from './MeasureHud';
import { AREA_COLOR, drawOverlay } from './overlayDraw';
import { ProjectionCompass } from './ProjectionCompass';
import { ProjectionHud } from './ProjectionHud';
import { reprojPreviewParam, useReprojectStore } from '../../store/reprojectStore';
import { drawProjectionOverlayCanvas } from './projectionOverlay';
import { clampView, fitBox, fitScale, MAX_SCALE, screenToLatLon, screenToWorld, latLonToScreen } from './viewMath';

const DRAFT_COLOR = '#22D3EE';
const CLICK_TOLERANCE = 4;
const VERTEX_HIT = 9;
const ANIM_MS = 520;

type Gesture =
  | {
      kind: 'pan';
      startX: number;
      startY: number;
      ox: number;
      oy: number;
      pointerId: number;
    }
  /**
   * 図法ビューのドラッグ。free: 3D トラックボール（自由回転）／ locked: 方位固定で中心だけ移動／
   * spin: Shift＋ドラッグで画面中心まわりに方位を回す
   */
  | {
      kind: 'rotate';
      mode: ProjDragMode;
      lastX: number;
      lastY: number;
      anchor: Vec3 | null;
      pointerId: number;
    }
  | {
      kind: 'pending';
      startX: number;
      startY: number;
      ox: number;
      oy: number;
      pointerId: number;
    }
  | { kind: 'vertex'; index: number; pointerId: number }
  /** 置いた実在の国・大陸を動かす（つかんだ地点 grab がカーソルに付いてくる） */
  | { kind: 'shape'; uid: string; grab: LatLon; center: LatLon; pointerId: number }
  | null;

type ProjDragMode = 'free' | 'locked' | 'spin';

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function MapCanvas() {
  const containerRef = useRef<HTMLDivElement>(null);
  const glCanvasRef = useRef<HTMLCanvasElement>(null);
  const ovCanvasRef = useRef<HTMLCanvasElement>(null);
  const [glError, setGlError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const hasWorld = useAppStore((s) => s.target !== null || s.overlays.length > 0);
  const busy = useAppStore((s) => s.busy);
  const mode = useAppStore((s) => s.mode);
  const viewMode = useAppStore((s) => s.viewMode);

  useEffect(() => {
    const container = containerRef.current!;
    const glCanvas = glCanvasRef.current!;
    const ovCanvas = ovCanvasRef.current!;

    let renderer: MapRenderer | null = null;
    try {
      renderer = new MapRenderer(glCanvas);
    } catch (e) {
      setGlError((e as Error).message);
    }

    let view: View = { scale: 1, ox: 0, oy: 0 };
    let size = {
      w: container.clientWidth,
      h: container.clientHeight,
      dpr: window.devicePixelRatio || 1,
    };
    let gesture: Gesture = null;
    let spaceHeld = false;
    let hoverVertex: number | null = null;
    let hoverShape = false;
    let cursorLatLon: LatLon | null = null;
    let raf = 0;
    let hadWorld = false;
    const store = useAppStore;
    registerLayerRenderer(renderer);
    // コンテキストが復帰したら描き直す（タイルの載せ直しは layerUpload と syncTextures が行う）
    const onGlRestored = () => requestRender();
    glCanvas.addEventListener('webglcontextrestored', onGlRestored);

    // --- 図法ビューの表示状態（ドラッグ中・アニメーション中はストアより先行する） ---
    let shown: ProjectionState = store.getState().projection;
    let anim: {
      from: ProjectionState;
      to: ProjectionState;
      start: number;
    } | null = null;
    let localEdit = false;
    let lastCommit = 0;
    let commitTimer: ReturnType<typeof setTimeout> | null = null;

    const isProj = () => store.getState().viewMode === 'projection';
    // 画面の図法の枠は書き出しと同じ関数（出力 = 画面サイズ）で作る
    const pframe = (): ProjectionFrame => projectionViewSpec(shown, { w: size.w, h: size.h }).frame;

    const commitProjection = () => {
      lastCommit = performance.now();
      const { lat0, lon0, rot, fov } = shown;
      store.getState().setProjection({ lat0, lon0, rot, fov });
    };
    /** 操作中の視点を即座に表示し、ストアへは間引いて書き戻す */
    const setShownLocal = (p: ProjectionState) => {
      shown = p;
      anim = null;
      localEdit = true;
      if (performance.now() - lastCommit > 120) commitProjection();
      if (commitTimer) clearTimeout(commitTimer);
      commitTimer = setTimeout(() => {
        commitTimer = null;
        commitProjection();
        localEdit = false;
      }, 160);
      updateZoomReadout();
      requestRender();
    };

    const worldSize = (): { w: number; h: number } | null => {
      const s = store.getState();
      if (s.target) return { w: s.target.width, h: s.target.height };
      const o = s.overlays[0];
      return o ? { w: o.width, h: o.height } : null;
    };

    /**
     * 書き出しの直前に呼ぶ：アニメーション中なら行き先へ進め、ドラッグなどで間引いて書き戻している視点も確定させる。
     * これで「画面に出ている図法・中心・回転・範囲」とストアの projection が必ず一致する。
     */
    const settleProjection = (): ProjectionState => {
      if (anim) {
        shown = anim.to;
        anim = null;
      }
      if (commitTimer) {
        clearTimeout(commitTimer);
        commitTimer = null;
      }
      const p = store.getState().projection;
      if (p.lat0 !== shown.lat0 || p.lon0 !== shown.lon0 || p.rot !== shown.rot || p.fov !== shown.fov) commitProjection();
      localEdit = false;
      requestRender();
      return store.getState().projection;
    };
    if (renderer)
      registerExportRenderer({
        renderer,
        screen: () => ({ w: size.w, h: size.h }),
        settleProjection,
        view2d: () => ({ ...view }),
      });

    const updateZoomReadout = () => {
      if (isProj()) {
        const world = worldSize();
        if (world) useCursorStore.getState().setZoom(projectionPixelZoom(pframe(), world.w));
        // コンパスの針は操作中の視点に追従させる
        useCursorStore.getState().setProjRot(shown.rot);
      } else useCursorStore.getState().setZoom(view.scale);
    };
    /** 図法ビューのドラッグの種類（Shift で方位回転、そうでなければ方位固定の設定に従う） */
    const projDragMode = (e: { shiftKey: boolean }): ProjDragMode =>
      e.shiftKey ? 'spin' : store.getState().projOptions.lockBearing ? 'locked' : 'free';

    const setView = (v: View) => {
      const world = worldSize();
      view = world ? clampView(v, size.w, size.h, world.w, world.h) : v;
      updateZoomReadout();
      requestRender();
    };

    const fitAll = () => {
      const world = worldSize();
      if (!world || size.w <= 0) return;
      const scale = fitScale(size.w, size.h, world.w, world.h);
      setView({
        scale,
        ox: (size.w - world.w * scale) / 2,
        oy: (size.h - world.h * scale) / 2,
      });
    };

    const applyViewRequest = () => {
      const req = store.getState().viewRequest;
      const world = worldSize();
      if (!req || !world) return;
      if (req.kind === 'fitAll') fitAll();
      else if (req.kind === 'fitBox') setView(fitBox(size.w, size.h, req));
      else if (req.kind === 'fitLatLon' && req.points.length > 0) {
        const uv = req.points.map((p) => latLonToImage(p, world.w, world.h));
        const box = {
          minU: Math.min(...uv.map((p) => p.u)),
          maxU: Math.max(...uv.map((p) => p.u)),
          minV: Math.min(...uv.map((p) => p.v)),
          maxV: Math.max(...uv.map((p) => p.v)),
        };
        setView(fitBox(size.w, size.h, box, 64, 16));
      }
    };

    // --- 画面座標 ⇔ 緯度経度（表示方法ごと） ---
    const toLatLon = (x: number, y: number): LatLon | null => {
      const world = worldSize();
      if (!world) return null;
      if (isProj()) return screenToLatLonProj(pframe(), x, y);
      const ll = screenToLatLon(view, x, y, world.w, world.h);
      return ll.lat >= -90 && ll.lat <= 90 && ll.lon >= -180 && ll.lon <= 180 ? ll : null;
    };
    const toScreen = (p: LatLon): { x: number; y: number } | null => {
      const world = worldSize();
      if (!world) return null;
      if (isProj()) return latLonToScreenProj(pframe(), p);
      return latLonToScreen(view, p, world.w, world.h);
    };
    /**
     * 計測対象レイヤーのその地点の画素。色は GPU のインデックスを 1 texel 読み戻してパレットで引く。
     * まだ GPU に載っていなければ known = false（クリックでは Worker に問い合わせる）
     */
    const pixelAt = (x: number, y: number, ll: LatLon | null) => {
      const target = store.getState().target;
      if (!target || !ll) return null;
      let px: { x: number; y: number } | null;
      if (isProj()) {
        const { u, v } = latLonToImage(ll, target.width, target.height);
        px = imageToPixel(
          ((u % target.width) + target.width) % target.width,
          Math.min(v, target.height - 1e-9),
          target.width,
          target.height,
        );
      } else {
        const { u, v } = screenToWorld(view, x, y);
        px = imageToPixel(u, v, target.width, target.height);
      }
      if (!px) return null;
      const id = renderer?.readIndex(target.id, px.x, px.y) ?? null;
      if (id === null || id >= target.palette.length) return { ...px, alpha: null, key: null, known: false };
      const key = id === 0 ? null : target.palette[id];
      return { ...px, alpha: id === 0 ? 0 : 255, key, known: true };
    };

    // --- テクスチャ同期（ストアのレイヤーを GPU に載せ、外れたものを捨てる） ---
    const syncTextures = () => {
      if (!renderer) return;
      const s = store.getState();
      const wanted = new Map<string, NonNullable<typeof s.target> | (typeof s.overlays)[number]>();
      if (s.target) wanted.set(s.target.id, s.target);
      for (const o of s.overlays) wanted.set(o.id, o);
      for (const id of renderer.ids()) if (!wanted.has(id) && !isPinned(id) && !isUploading(id)) renderer.remove(id);
      for (const [id, layer] of wanted) {
        if (renderer.isComplete(id) || isUploading(id) || hasUploadFailed(id)) continue;
        ensureLayerUploaded(id, layer, () => requestRender())
          .then(() => requestRender())
          .catch((e: unknown) => store.getState().toast('error', (e as Error).message));
      }
      // 領海・EEZ のグリッド（計算済みでまだ載っていなければ）
      ensureMaritimeOnGpu(() => requestRender());
      // 表示用テクスチャ（衛星写真など）。失われていたら載せ直し、関係のなくなったものは捨てる
      syncDisplayTextures(s.target?.id ?? null, () => requestRender());
    };

    const draftColor = () => {
      const s = store.getState();
      if (s.mode === 'area') return AREA_COLOR;
      const id = s.draft?.editingId;
      return (id && s.measurements.find((m) => m.id === id)?.color) || DRAFT_COLOR;
    };

    let lastView2d = '';
    const frame = () => {
      raf = 0;
      const s = store.getState();
      const world = worldSize();
      if (world && !hadWorld) {
        hadWorld = true;
        fitAll();
      } else if (!world) hadWorld = false;

      let animating = false;
      if (anim) {
        const k = Math.min(1, (performance.now() - anim.start) / ANIM_MS);
        shown = k >= 1 ? anim.to : interpolateProjection(anim.from, anim.to, ease(k));
        if (k >= 1) anim = null;
        else animating = true;
        updateZoomReadout();
      }

      syncTextures();
      const proj = s.viewMode === 'projection';
      // 視点（書き出しと同じ関数。出力 = 画面サイズ）
      const spec = proj ? projectionViewSpec(shown, { w: size.w, h: size.h }) : equirectViewSpec(view, { w: size.w, h: size.h });
      const pf = spec.output === 'equirect' ? null : spec.frame;
      // 見た目（書き出しと同じ組み立て）。選択中の対象は蛍光ペン風に静止表示する（点滅しない）。
      // 選択中（ロック中）は一覧のホバーで上書きしない。水塊を選択中は、その水塊だけのマスクで塗る
      const look = screenLook(s, proj);
      const common = overlayCommon(s);
      const themeMode = s.settings.theme;
      const overlayTheme = OVERLAY_THEMES[themeMode];
      if (!proj && world) {
        const key = `${view.scale}|${view.ox}|${view.oy}|${size.w}|${size.h}`;
        if (key !== lastView2d) {
          lastView2d = key;
          useCursorStore.getState().setView2d({ ...view, cssW: size.w, cssH: size.h });
        }
      }
      const cursor = s.mode === 'select' || hoverVertex !== null || gesture?.kind === 'vertex' ? null : cursorLatLon;

      const g = gpuView(spec);
      renderer?.render({
        cssWidth: size.w,
        cssHeight: size.h,
        dpr: size.dpr,
        view: g.view ?? view,
        projection: g.projection,
        worldWidth: world?.w ?? 0,
        worldHeight: world?.h ?? 0,
        ...look,
        theme: MAP_THEMES[themeMode],
        preview: reprojPreviewParam(),
      });
      if (pf && world) {
        drawProjectionOverlayCanvas(ovCanvas, {
          ...common,
          frame: pf,
          w: size.w,
          h: size.h,
          dpr: size.dpr,
          showGrid: s.settings.showGrid,
          showScaleBar: s.projOptions.showScaleBar,
          selectedMeasurementId: s.selectedMeasurementId,
          draft: s.mode === 'select' ? null : s.draft,
          draftColor: draftColor(),
          cursor,
          hoverVertex,
          theme: overlayTheme,
        });
      } else {
        drawOverlay(ovCanvas, {
          cssW: size.w,
          cssH: size.h,
          dpr: size.dpr,
          view,
          worldW: world?.w ?? 0,
          worldH: world?.h ?? 0,
          ...common,
          showGrid: s.settings.showGrid,
          selectedMeasurementId: s.selectedMeasurementId,
          draft: s.mode === 'select' ? null : s.draft,
          draftColor: draftColor(),
          // 頂点のホバー・ドラッグ中は「次の区間」のプレビュー線を出さない
          cursor,
          hoverVertex,
          theme: overlayTheme,
          cropRect: s.target ? useCursorStore.getState().cropPreview : null,
        });
      }
      // 連続して描くのは図法ビューのアニメーション中だけ（ハイライトは静止表示なので描き直さない）
      if (animating) requestRender();
    };

    function requestRender() {
      if (!raf) raf = requestAnimationFrame(frame);
    }

    const unsubCursor = useCursorStore.subscribe((s, prev) => {
      if (s.cropPreview !== prev.cropPreview) requestRender();
    });
    const unsubMask = useSelectionMaskStore.subscribe((s, prev) => {
      if (s.mask !== prev.mask) requestRender();
    });
    // 表示用テクスチャの切り替え（表の色だけが変わる。視点・選択・計測には触れない）
    const unsubVariant = useDisplayVariantStore.subscribe((s, prev) => {
      if (s.shown !== prev.shown || s.targetId !== prev.targetId || s.variants !== prev.variants) requestRender();
    });
    const unsubCompare = useCompareStore.subscribe((s, prev) => {
      if (s.placed !== prev.placed || s.shapes !== prev.shapes || s.selectedUid !== prev.selectedUid) requestRender();
      if (s.earthShown !== prev.earthShown || s.earthOpacity !== prev.earthOpacity) requestRender();
    });
    const unsubReproj = useReprojectStore.subscribe((s, prev) => {
      if (s.preview !== prev.preview || s.settings.previewOpacity !== prev.settings.previewOpacity) requestRender();
    });
    const unsubMaritime = useMaritimeStore.subscribe((s, prev) => {
      if (s.result?.layerId !== prev.result?.layerId) syncTextures();
      if (s.settings !== prev.settings || s.result?.layerId !== prev.result?.layerId || s.result?.gpuReady !== prev.result?.gpuReady)
        requestRender();
      if (s.pick !== prev.pick) updateCursorStyle();
    });
    const unsub = store.subscribe((s, prev) => {
      if (s.viewRequest !== prev.viewRequest) applyViewRequest();
      if (s.projection !== prev.projection) {
        if (s.projectionAnim !== prev.projectionAnim && s.viewMode === 'projection' && prev.viewMode === 'projection') {
          anim = { from: shown, to: s.projection, start: performance.now() };
          localEdit = false;
          if (commitTimer) {
            clearTimeout(commitTimer);
            commitTimer = null;
          }
        } else if (!localEdit && gesture?.kind !== 'rotate') {
          anim = null;
          shown = s.projection;
        } else if (s.projection.kind !== shown.kind) {
          shown = {
            ...shown,
            kind: s.projection.kind,
            fov: Math.min(shown.fov, maxFovDeg(s.projection.kind)),
          };
        }
      }
      if (s.viewMode !== prev.viewMode) {
        // 2D 地図から切り替えた直後はアニメーションせずに目的の視点を出す
        anim = null;
        shown = s.projection;
        hoverVertex = null;
        updateCursorStyle();
      }
      if (s.viewMode !== prev.viewMode || s.projection !== prev.projection) updateZoomReadout();
      requestRender();
    });

    // --- サイズ変更 ---
    const ro = new ResizeObserver(() => {
      const prevW = size.w;
      const prevH = size.h;
      size = {
        w: container.clientWidth,
        h: container.clientHeight,
        dpr: window.devicePixelRatio || 1,
      };
      if (prevW > 0 && prevH > 0) {
        // 中心を保つ
        setView({
          ...view,
          ox: view.ox + (size.w - prevW) / 2,
          oy: view.oy + (size.h - prevH) / 2,
        });
      } else fitAll();
      requestRender();
    });
    ro.observe(container);

    // --- 座標ヘルパ ---
    const local = (e: { clientX: number; clientY: number }) => {
      const r = container.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    const updateCursor = (x: number, y: number) => {
      const ll = toLatLon(x, y);
      cursorLatLon = ll;
      if (!ll) {
        useCursorStore.getState().setCursor(null);
        return;
      }
      const px = pixelAt(x, y, ll);
      if (px && !px.known) {
        // GPU にまだ載っていない部分は Worker に問い合わせる（遅れて表示）
        const target = store.getState().target!;
        void pixelInWorker(target.id, px.x, px.y)
          .then((r) => {
            if (cursorLatLon !== ll || store.getState().target !== target) return;
            useCursorStore.getState().setCursor({
              lat: ll.lat,
              lon: ll.lon,
              x: px.x,
              y: px.y,
              key: r.id === 0 ? null : r.key,
              alpha: r.id === 0 ? 0 : 255,
            });
          })
          .catch(() => undefined);
      }
      useCursorStore.getState().setCursor({
        lat: ll.lat,
        lon: ll.lon,
        x: px?.x ?? null,
        y: px?.y ?? null,
        key: px?.key ?? null,
        alpha: px?.alpha ?? null,
      });
    };

    const hitDraftVertex = (x: number, y: number): number | null => {
      const s = store.getState();
      if (!worldSize() || !s.draft || s.draft.finished || s.mode === 'select') return null;
      let best: number | null = null;
      let bestD = VERTEX_HIT;
      s.draft.points.forEach((p, i) => {
        const sp = toScreen(p);
        if (!sp) return;
        const d = Math.hypot(sp.x - x, sp.y - y);
        if (d <= bestD) {
          bestD = d;
          best = i;
        }
      });
      return best;
    };

    function updateCursorStyle() {
      const m = store.getState().mode;
      let c = m === 'select' ? 'default' : 'crosshair';
      if (m === 'select' && store.getState().tab === 'maritime' && useMaritimeStore.getState().pick) c = 'cell';
      if (spaceHeld) c = 'grab';
      if (hoverVertex !== null || hoverShape) c = 'move';
      if (gesture?.kind === 'pan' || gesture?.kind === 'rotate') c = 'grabbing';
      if (gesture?.kind === 'vertex' || gesture?.kind === 'shape') c = 'move';
      container.style.cursor = c;
    }

    /** 選択モードで、その画面位置にある実在の国・大陸（「地球と比べる」で置いたもの） */
    const shapeAt = (x: number, y: number) => {
      const s = store.getState();
      if (s.mode !== 'select' || useCompareStore.getState().placed.length === 0) return null;
      const ll = toLatLon(x, y);
      const p = ll && hitCompareShape(s.settings.radiusKm, ll);
      return p ? { p, ll } : null;
    };

    // --- クリック処理 ---
    const handleClick = (x: number, y: number) => {
      const s = store.getState();
      if (!worldSize()) return;
      const ll = toLatLon(x, y);
      if (s.mode === 'select') {
        if (!s.target || !ll) return;
        const px = pixelAt(x, y, ll);
        if (!px) return;
        if (!px.known) {
          const target = s.target;
          void pixelInWorker(target.id, px.x, px.y)
            .then((r) => {
              if (store.getState().target === target) selectAt(px.x, px.y, r.id === 0 ? null : r.key);
            })
            .catch(() => undefined);
          return;
        }
        selectAt(px.x, px.y, px.key);
        return;
      }
      if (!ll) return;
      // ポリラインの保存待ち中はクリックを無視（保存か取消を先に）
      if (s.mode === 'polyline' && s.draft?.finished) return;
      s.addDraftPoint(ll);
    };

    /**
     * 選択モードで画素 (x, y)（色 key）をクリックしたとき。
     * 選択ロック：何かを選択している間は、別の対象・同じ対象のクリックで選択を切り替えも解除もしない
     * （解除は「解除 ×」ボタンだけ。透過部分のクリックでも外れない）。
     */
    const selectAt = (pxX: number, pxY: number, key: number | null) => {
      const s = store.getState();
      if (key === null) return;
      const role = roleOfKey(key);
      const isWater = role === 'sea' || role === 'lake';
      // 領海・EEZ タブの「地図から水塊を選択」中は、クリックした水塊を ON/OFF する（選択とは別の操作）
      if (s.tab === 'maritime' && useMaritimeStore.getState().pick && isWater) {
        void toggleMaritimeBodyAt(pxX, pxY);
        return;
      }
      const locked = isSelectionLocked(s);
      // 面積タブの「大陸・島」では、陸地をクリックするとその連続した陸塊全体（国境をまたぐ大陸・1 つの島）を選ぶ
      if (s.tab === 'area' && s.areaView === 'land') {
        const landish = role === 'land' || (role === 'excluded' && useLandStore.getState().settings.includeExcluded);
        if (!landish) return;
        if (locked && s.selectedLandId === null) {
          notifySelectionLocked();
          return;
        }
        void pickLandAt(pxX, pxY).then((o) => {
          if (o === 'selected' && isProj() && store.getState().projOptions.clickToCenter) fitSelectionInProjection({ switchView: false });
        });
        return;
      }
      // 海岸線タブ・面積タブの「水域」では、水域をクリックするとその水塊（連結した海・湖）を選ぶ
      if (isWater && (s.tab === 'coast' || (s.tab === 'area' && s.areaView === 'water'))) {
        if (locked && s.selectedKey !== null) notifySelectionLocked();
        else void pickWaterAt(pxX, pxY);
        return;
      }
      if (locked) {
        if (s.selectedKey !== key) notifySelectionLocked();
        return;
      }
      if (isProj() && s.projOptions.clickToCenter && role === 'land') void showInProjection(key, { focus: true });
      else requestSelectColor(key, { focus: true });
    };

    // --- ポインタ ---
    const onPointerDown = (e: PointerEvent) => {
      const { x, y } = local(e);
      if (e.button === 1 || (e.button === 0 && spaceHeld)) {
        e.preventDefault();
        gesture = isProj()
          ? {
              kind: 'rotate',
              mode: projDragMode(e),
              lastX: x,
              lastY: y,
              anchor: screenToWorldProj(pframe(), x, y),
              pointerId: e.pointerId,
            }
          : {
              kind: 'pan',
              startX: x,
              startY: y,
              ox: view.ox,
              oy: view.oy,
              pointerId: e.pointerId,
            };
      } else if (e.button === 0) {
        const vi = hitDraftVertex(x, y);
        const hit = vi === null ? shapeAt(x, y) : null;
        if (hit) useCompareStore.setState({ selectedUid: hit.p.uid });
        if (vi !== null) gesture = { kind: 'vertex', index: vi, pointerId: e.pointerId };
        else if (hit)
          gesture = { kind: 'shape', uid: hit.p.uid, grab: hit.ll, center: { lat: hit.p.lat, lon: hit.p.lon }, pointerId: e.pointerId };
        else
          gesture = {
            kind: 'pending',
            startX: x,
            startY: y,
            ox: view.ox,
            oy: view.oy,
            pointerId: e.pointerId,
          };
      } else return;
      container.setPointerCapture(e.pointerId);
      updateCursorStyle();
    };

    const onPointerMove = (e: PointerEvent) => {
      const { x, y } = local(e);
      if (gesture?.kind === 'pending') {
        if (Math.hypot(x - gesture.startX, y - gesture.startY) > CLICK_TOLERANCE) {
          gesture = isProj()
            ? {
                kind: 'rotate',
                mode: projDragMode(e),
                lastX: gesture.startX,
                lastY: gesture.startY,
                anchor: screenToWorldProj(pframe(), gesture.startX, gesture.startY),
                pointerId: gesture.pointerId,
              }
            : { ...gesture, kind: 'pan' };
        }
      }
      if (gesture?.kind === 'pan') {
        setView({
          scale: view.scale,
          ox: gesture.ox + (x - gesture.startX),
          oy: gesture.oy + (y - gesture.startY),
        });
      } else if (gesture?.kind === 'rotate') {
        const x0 = gesture.lastX;
        const y0 = gesture.lastY;
        const dx = x - x0;
        const dy = y - y0;
        gesture.lastX = x;
        gesture.lastY = y;
        if (dx !== 0 || dy !== 0) {
          const f = pframe();
          if (gesture.mode === 'spin') {
            // Shift＋ドラッグ：画面中心まわりに方位 γ だけを回す
            setShownLocal({
              ...shown,
              rot: rotateByScreenAngle(shown.rot, f.cx, f.cy, x0, y0, x, y),
            });
          } else if (gesture.mode === 'locked') {
            // 方位固定：γ を変えずに中心だけ動かし、つかんだ地点をカーソルに追従させる
            setShownLocal(gesture.anchor ? lockedGrabDrag(shown, f, gesture.anchor, x, y) : lockedApplyDrag(shown, f, dx, dy));
          } else {
            // 自由回転：つかんだ地点をカーソルの下に保つ（球面の最小回転）。地球儀の外をつかんだときは近似で回す
            setShownLocal(gesture.anchor ? grabDrag(shown, f, gesture.anchor, x, y) : applyDrag(shown, f, dx, dy));
          }
        }
      } else if (gesture?.kind === 'vertex') {
        const ll = toLatLon(x, y);
        if (ll) {
          const lat = Math.max(-90, Math.min(90, ll.lat));
          const lon = Math.max(-180, Math.min(180, ll.lon));
          store.getState().moveDraftPoint(gesture.index, { lat, lon });
        }
      } else if (gesture?.kind === 'shape') {
        const ll = toLatLon(x, y);
        if (ll) updateShape(gesture.uid, moveCenter(gesture.center, gesture.grab, ll));
      } else if (!gesture) {
        hoverShape = shapeAt(x, y) !== null;
        const hv = hitDraftVertex(x, y);
        if (hv !== hoverVertex) hoverVertex = hv;
      }
      updateCursor(x, y);
      updateCursorStyle();
      requestRender();
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!gesture || gesture.pointerId !== e.pointerId) return;
      const g = gesture;
      gesture = null;
      if (container.hasPointerCapture(e.pointerId)) container.releasePointerCapture(e.pointerId);
      if (g.kind === 'pending') {
        const { x, y } = local(e);
        handleClick(x, y);
      }
      updateCursorStyle();
      requestRender();
    };

    const onPointerLeave = () => {
      if (!gesture) {
        useCursorStore.getState().setCursor(null);
        cursorLatLon = null;
        requestRender();
      }
    };

    const onDblClick = (e: MouseEvent) => {
      const s = store.getState();
      if (s.mode === 'select' && isProj()) {
        // 図法ビュー：ダブルクリックした地点を中心へ
        const { x, y } = local(e);
        const ll = toLatLon(x, y);
        if (ll) s.setProjection({ lat0: ll.lat, lon0: ll.lon }, { animate: true });
        e.preventDefault();
        return;
      }
      if (s.mode === 'select') {
        // 2D 地図：ダブルクリックでは何もしない（選択の解除は「解除 ×」だけ）
        e.preventDefault();
        return;
      }
      if ((s.mode !== 'polyline' && s.mode !== 'area') || !s.draft || s.draft.finished) return;
      const pts = s.draft.points;
      // ダブルクリックの 2 回目のクリックで追加された重複点を取り除く
      if (pts.length >= 2) {
        const a = toScreen(pts[pts.length - 1]);
        const b = toScreen(pts[pts.length - 2]);
        if (a && b && Math.hypot(a.x - b.x, a.y - b.y) <= CLICK_TOLERANCE * 2) s.popDraftPoint();
      }
      store.getState().finishDraft();
      e.preventDefault();
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      const s = store.getState();
      if ((s.mode === 'polyline' || s.mode === 'area') && s.draft && !s.draft.finished) {
        if (s.mode === 'area' && s.draft.points.length < 3) s.toast('info', '範囲は 3 点以上で指定してください。');
        s.finishDraft();
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault(); // 中ボタンの自動スクロールを抑止
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const world = worldSize();
      if (!world) return;
      const { x, y } = local(e);
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const factor = Math.exp(-delta * 0.0015);
      if (isProj()) {
        // 表示範囲（中心角）を変え、カーソル下の地点が動かないよう球を回す
        const anchor = screenToWorldProj(pframe(), x, y);
        const fov = Math.min(maxFovDeg(shown.kind), Math.max(MIN_FOV_DEG, shown.fov / factor));
        let next: ProjectionState = { ...shown, fov };
        if (anchor) {
          const f = projectionViewSpec(next, { w: size.w, h: size.h }).frame;
          next = store.getState().projOptions.lockBearing ? lockedGrabDrag(next, f, anchor, x, y) : grabDrag(next, f, anchor, x, y);
        }
        setShownLocal(next);
      } else {
        const minScale = fitScale(size.w, size.h, world.w, world.h) * 0.5;
        const scale = Math.min(MAX_SCALE, Math.max(minScale, view.scale * factor));
        const k = scale / view.scale;
        setView({
          scale,
          ox: x - (x - view.ox) * k,
          oy: y - (y - view.oy) * k,
        });
      }
      updateCursor(x, y);
    };

    // --- キーボード ---
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || useAppModeStore.getState().mode !== 'sphere') return;
      const s = store.getState();
      if (e.key === ' ') {
        e.preventDefault();
        if (!spaceHeld) {
          spaceHeld = true;
          updateCursorStyle();
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      switch (e.key) {
        case 'Backspace':
          if (s.draft && !s.draft.finished) {
            e.preventDefault();
            s.popDraftPoint();
          }
          break;
        case 'Enter':
          if ((s.mode === 'polyline' || s.mode === 'area') && s.draft && !s.draft.finished) {
            e.preventDefault();
            s.finishDraft();
          }
          break;
        case 'Escape':
          // 選択は解除しない（選択ロック。解除は「解除 ×」ボタンだけ）
          if (s.draft) s.cancelDraft();
          else if (s.mode === 'area') s.setMode('select');
          break;
        case 'v':
        case 'V':
          s.setMode('select');
          break;
        case 'd':
        case 'D':
          s.setMode('distance');
          break;
        case 'p':
        case 'P':
          s.setMode('polyline');
          break;
        case 'g':
        case 'G':
          if (worldSize()) s.setViewMode(s.viewMode === 'map' ? 'projection' : 'map');
          break;
        case 'f':
        case 'F':
          if (isProj()) {
            if (!fitSelectionInProjection({ switchView: false })) s.setProjection({ fov: maxFovDeg(s.projection.kind) }, { animate: true });
          } else fitAll();
          break;
        case 'n':
        case 'N':
          if (isProj()) s.setProjection({ rot: 0 }, { animate: true });
          break;
      }
      updateCursorStyle();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        spaceHeld = false;
        updateCursorStyle();
      }
    };
    const onBlur = () => {
      spaceHeld = false;
      updateCursorStyle();
    };

    container.addEventListener('pointerdown', onPointerDown);
    container.addEventListener('pointermove', onPointerMove);
    container.addEventListener('pointerup', onPointerUp);
    container.addEventListener('pointercancel', onPointerUp);
    container.addEventListener('pointerleave', onPointerLeave);
    container.addEventListener('dblclick', onDblClick);
    container.addEventListener('contextmenu', onContextMenu);
    container.addEventListener('mousedown', onMouseDown);
    container.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    updateCursorStyle();
    requestRender();

    return () => {
      unsub();
      unsubCursor();
      unsubMask();
      unsubMaritime();
      unsubReproj();
      unsubVariant();
      unsubCompare();
      ro.disconnect();
      cancelAnimationFrame(raf);
      if (commitTimer) clearTimeout(commitTimer);
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('pointermove', onPointerMove);
      container.removeEventListener('pointerup', onPointerUp);
      container.removeEventListener('pointercancel', onPointerUp);
      container.removeEventListener('pointerleave', onPointerLeave);
      container.removeEventListener('dblclick', onDblClick);
      container.removeEventListener('contextmenu', onContextMenu);
      container.removeEventListener('mousedown', onMouseDown);
      container.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      registerExportRenderer(null);
      registerLayerRenderer(null);
      glCanvas.removeEventListener('webglcontextrestored', onGlRestored);
      renderer?.dispose();
    };
  }, []);

  return (
    <div
      className="relative h-full w-full overflow-hidden bg-[var(--map-bg)]"
      onDragOver={(e) => {
        if ([...e.dataTransfer.types].includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        handleDroppedFiles([...e.dataTransfer.files]);
      }}
    >
      <div ref={containerRef} className="absolute inset-0 touch-none select-none" data-testid="map-surface">
        <canvas ref={glCanvasRef} className="absolute inset-0 h-full w-full" />
        <canvas ref={ovCanvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
      </div>

      {mode !== 'select' && hasWorld && <MeasureHud />}
      {hasWorld && <SelectionChip />}
      {hasWorld && (
        <div className="pointer-events-none absolute bottom-3 right-3 z-20 flex flex-col items-end gap-2">
          <ComparePanel />
          <DisplayVariantSwitch />
        </div>
      )}
      {viewMode === 'projection' && hasWorld && <ProjectionHud />}
      {viewMode === 'projection' && hasWorld && <ProjectionCompass />}

      {/* 地図を読み込む前：初期画面（自分の地図を測る／登録済みマップを開く） */}
      {!hasWorld && <WelcomeScreen />}

      {glError && (
        <div className="absolute left-1/2 top-4 -translate-x-1/2 rounded-md border border-red-500/60 bg-red-950/90 px-4 py-2 text-sm text-red-100">
          地図を表示できません: {glError}
        </div>
      )}

      {dragOver && (
        <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-xl border-2 border-dashed border-sky-400 bg-sky-500/10">
          <span className="rounded-md bg-slate-900/90 px-4 py-2 text-sm text-sky-200">ドロップして読み込み</span>
        </div>
      )}

      {busy && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-950/50">
          <div className="w-80 rounded-lg border border-slate-700 bg-slate-900 p-4 shadow-xl">
            <div className="mb-3 truncate text-sm text-slate-200">{busy.label}</div>
            <div className="h-1.5 overflow-hidden rounded bg-slate-700">
              {busy.ratio === null ? (
                <div className="h-full w-1/3 animate-[indeterminate_1.2s_ease-in-out_infinite] rounded bg-sky-500" />
              ) : (
                <div className="h-full rounded bg-sky-500 transition-[width]" style={{ width: `${Math.round(busy.ratio * 100)}%` }} />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
