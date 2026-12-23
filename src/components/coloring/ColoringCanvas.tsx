import { useEffect, useRef } from 'react';
import { isTypingTarget } from '../../lib/browser';
import { useAppStore } from '../../store/appStore';
import { clickRegion, finishGroup, rerollColoring, setColoringTool } from '../../store/coloringActions';
import { activeKind, useColoringHover, useColoringStore, type ColoringTool } from '../../store/coloringStore';
import { ColoringHud } from './ColoringHud';
import { buildColoringLut } from './coloringLut';
import { drawColoringOverlay } from './coloringOverlay';
import { ColoringRenderer, type ColoringView } from './coloringRenderer';
import { useColoringView } from './coloringViewStore';
import { ColoringWelcome } from './ColoringWelcome';

const MAX_SCALE = 40;
const TOOL_KEYS: Record<string, ColoringTool> = { v: 'inspect', e: 'exclude', g: 'group', p: 'pin' };

/** 白地図の表示。ホイールでズーム、ドラッグで移動、クリックでツールの操作 */
export function ColoringCanvas() {
  const hasImage = useColoringStore((s) => s.image !== null);
  const busy = useColoringStore((s) => s.busy);
  const containerRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const container = containerRef.current!;
    const glCanvas = glRef.current!;
    const overlay = overlayRef.current!;
    const store = useColoringStore;
    const size = { w: 0, h: 0 };
    let raf = 0;
    let lutDirty = true;

    const upload = () => {
      const s = store.getState();
      const img = s.image;
      if (img && Math.max(img.width, img.height) > renderer.maxSide) {
        useAppStore.getState().toast('error', `この PC の GPU で表示できる一辺は ${renderer.maxSide.toLocaleString()}px までです。`);
        renderer.setLineImage(null);
        renderer.setSegmentation(null);
        return;
      }
      renderer.setLineImage(img?.bitmap ?? null);
      renderer.setSegmentation(s.seg?.data ?? null);
      lutDirty = true;
    };
    const requestRender = () => {
      if (!raf) raf = requestAnimationFrame(render);
    };
    const renderer = new ColoringRenderer(glCanvas, () => {
      upload();
      requestRender();
    });

    const getView = () => useColoringView.getState().view;
    const setView = (view: ColoringView) => useColoringView.setState({ view });

    const fit = () => {
      const img = store.getState().image;
      if (!img || size.w === 0) return;
      const scale = Math.min((size.w - 48) / img.width, (size.h - 72) / img.height, 4);
      setView({ scale, ox: (size.w - img.width * scale) / 2, oy: (size.h - img.height * scale) / 2 + 12 });
    };

    function render(): void {
      raf = 0;
      const s = store.getState();
      const view = getView();
      if (lutDirty) {
        renderer.setLut(buildColoringLut(s, useColoringHover.getState().region));
        lutDirty = false;
      }
      renderer.draw(view, {
        spread: s.prefs.spread,
        opacity: s.prefs.fillOpacity,
        showLines: s.prefs.showLines,
        multiply: activeKind(s) === 'luma',
      });
      drawColoringOverlay(overlay, view, s);
    }

    const ro = new ResizeObserver(() => {
      const r = container.getBoundingClientRect();
      const first = size.w === 0;
      size.w = r.width;
      size.h = r.height;
      const dpr = window.devicePixelRatio || 1;
      for (const c of [glCanvas, overlay]) {
        c.width = Math.max(1, Math.round(r.width * dpr));
        c.height = Math.max(1, Math.round(r.height * dpr));
      }
      // 初めて開いたとき（前に見ていた位置があれば、そのまま）
      if (first && useColoringView.getState().imageKey !== store.getState().image?.bitmap) fitNew();
      cancelAnimationFrame(raf);
      raf = 0;
      if (size.w > 0) render();
    });
    const fitNew = () => {
      if (size.w === 0) return; // 大きさが決まったとき（ResizeObserver）に合わせる
      fit();
      useColoringView.setState({ imageKey: store.getState().image?.bitmap ?? null });
    };

    upload();
    ro.observe(container);

    const unsub = store.subscribe((s, p) => {
      if (s.image !== p.image) {
        upload();
        fitNew();
      } else if (s.seg !== p.seg) renderer.setSegmentation(s.seg?.data ?? null);
      lutDirty = true;
      if (s.tool !== p.tool) updateCursor();
      requestRender();
    });
    const unsubHover = useColoringHover.subscribe(() => {
      lutDirty = true;
      requestRender();
    });
    const unsubView = useColoringView.subscribe((s, p) => {
      if (s.fitRequest !== p.fitRequest) fit();
      requestRender();
    });

    // --- ポインター ---
    const local = (e: MouseEvent) => {
      const r = container.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const regionAt = (x: number, y: number): number => {
      const seg = store.getState().seg?.data;
      if (!seg) return 0;
      const v = getView();
      const px = Math.floor((x - v.ox) / v.scale);
      const py = Math.floor((y - v.oy) / v.scale);
      if (px < 0 || py < 0 || px >= seg.width || py >= seg.height) return 0;
      return seg.owner[py * seg.width + px];
    };
    const setHover = (region: number) => {
      if (useColoringHover.getState().region !== region) useColoringHover.setState({ region });
    };
    let drag: { id: number; x: number; y: number; view: ColoringView; moved: boolean; pan: boolean } | null = null;
    let spaceHeld = false;
    const updateCursor = () => {
      container.style.cursor = drag?.moved ? 'grabbing' : spaceHeld ? 'grab' : store.getState().image ? 'pointer' : 'default';
    };
    const isUi = (e: Event) => (e.target as HTMLElement).closest('[data-ui]') !== null;

    const onPointerDown = (e: PointerEvent) => {
      if (isUi(e) || !store.getState().image || (e.button !== 0 && e.button !== 1)) return;
      container.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, ...local(e), view: getView(), moved: false, pan: spaceHeld || e.button === 1 };
    };
    const onPointerMove = (e: PointerEvent) => {
      const { x, y } = local(e);
      if (drag) {
        if (e.pointerId !== drag.id) return;
        if (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < 4) return;
        drag.moved = true;
        setView({ ...drag.view, ox: drag.view.ox + x - drag.x, oy: drag.view.oy + y - drag.y });
        updateCursor();
        return;
      }
      setHover(isUi(e) ? 0 : regionAt(x, y));
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      const d = drag;
      drag = null;
      updateCursor();
      if (e.type === 'pointerup' && !d.moved && !d.pan) clickRegion(regionAt(d.x, d.y));
    };
    const onPointerLeave = () => setHover(0);
    const onWheel = (e: WheelEvent) => {
      const img = store.getState().image;
      if (isUi(e) || !img) return;
      e.preventDefault();
      const { x, y } = local(e);
      const v = getView();
      const min = Math.min(size.w / img.width, size.h / img.height, 1) * 0.4;
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const scale = Math.min(MAX_SCALE, Math.max(min, v.scale * Math.exp(-delta * 0.0015)));
      const k = scale / v.scale;
      setView({ scale, ox: x - (x - v.ox) * k, oy: y - (y - v.oy) * k });
      setHover(regionAt(x, y));
    };
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault(); // 中ボタンの自動スクロールを止める
    };

    // --- キーボード ---
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey || !store.getState().image) return;
      const key = e.key.toLowerCase();
      if (key === ' ') {
        e.preventDefault();
        spaceHeld = true;
        updateCursor();
      } else if (TOOL_KEYS[key]) setColoringTool(TOOL_KEYS[key]);
      else if (key === 'f') fit();
      else if (key === 'r' && !e.repeat) void rerollColoring();
      else if (key === 'l') store.getState().setPrefs({ showLines: !store.getState().prefs.showLines });
      else if (key === 'escape' || key === 'enter') {
        if (store.getState().activeGroup !== null) finishGroup();
        else if (key === 'escape') store.setState({ selected: 0 });
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== ' ') return;
      spaceHeld = false;
      updateCursor();
    };

    container.addEventListener('pointerdown', onPointerDown);
    container.addEventListener('pointermove', onPointerMove);
    container.addEventListener('pointerup', onPointerUp);
    container.addEventListener('pointercancel', onPointerUp);
    container.addEventListener('pointerleave', onPointerLeave);
    container.addEventListener('wheel', onWheel, { passive: false });
    container.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    updateCursor();

    return () => {
      unsub();
      unsubHover();
      unsubView();
      ro.disconnect();
      cancelAnimationFrame(raf);
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('pointermove', onPointerMove);
      container.removeEventListener('pointerup', onPointerUp);
      container.removeEventListener('pointercancel', onPointerUp);
      container.removeEventListener('pointerleave', onPointerLeave);
      container.removeEventListener('wheel', onWheel);
      container.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      setHover(0);
      renderer.dispose();
    };
  }, []);

  return (
    <div ref={containerRef} className="absolute inset-0 touch-none select-none overflow-hidden" style={{ background: 'var(--map-bg)' }}>
      <canvas ref={glRef} className="absolute inset-0 h-full w-full" data-testid="coloring-canvas" />
      <canvas ref={overlayRef} className="pointer-events-none absolute inset-0 h-full w-full" />
      {hasImage && <ColoringHud />}
      {!hasImage && !busy && <ColoringWelcome />}
      {busy && (
        <div
          role="status"
          className="pointer-events-none absolute bottom-4 left-1/2 w-72 -translate-x-1/2 rounded-lg border border-slate-700 bg-slate-900/95 px-4 py-2.5 text-sm text-slate-200 shadow-xl"
        >
          <div className="truncate">{busy.label}</div>
          <div className="mt-1.5 h-1 overflow-hidden rounded bg-slate-700">
            <div
              className={`h-full rounded bg-sky-500 ${busy.ratio === null ? 'w-1/3 animate-[indeterminate_1.2s_linear_infinite]' : ''}`}
              style={busy.ratio === null ? undefined : { width: `${busy.ratio * 100}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
