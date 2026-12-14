import { useLayoutEffect, useRef, useState } from 'react';
import { formatLatLon } from '../../lib/geo/format';
import { maxFovDeg, PROJECTION_LABELS, PROJECTION_SHORT_LABELS, type ProjectionKind } from '../../lib/geo/projection';
import { clampPanelPos, dragPanelPos, type PanelPos, type Size } from '../../lib/ui/floatingPanel';
import { useAppStore } from '../../store/appStore';
import { fitSelectionInProjection, setProjectionKind } from '../../store/projectionActions';
import { useUiStore } from '../../store/uiStore';
import { useSelectionInfo } from '../selectionInfo';

const KINDS: ProjectionKind[] = ['laea', 'aeqd', 'ortho'];

/**
 * 図法ビューの操作パネル：図法の切り替え・中心の表示・よく使う操作。
 * - ヘッダーの「−」で右上の極小バー（図法名と展開ボタンだけ）に縮小できる。
 * - 展開時はヘッダーをドラッグして好きな位置へ動かせる（地図の外にははみ出さない）。
 * - 縮小／展開と位置はブラウザに保存する。
 */
export function ProjectionHud() {
  const projection = useAppStore((s) => s.projection);
  const hud = useUiStore((s) => s.projHud);
  const setCollapsed = useUiStore((s) => s.setProjHudCollapsed);
  const setPos = useUiStore((s) => s.setProjHudPos);
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Size | null>(null);
  const [panel, setPanel] = useState<Size>({ w: 256, h: 220 });
  const [dragPos, setDragPos] = useState<PanelPos | null>(null);
  const drag = useRef<{ x: number; y: number; start: PanelPos; pointerId: number } | null>(null);

  // 地図とパネルの大きさを追う（地図が狭くなったらパネルを内側に収める）
  useLayoutEffect(() => {
    const el = ref.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    const measure = () => {
      setBox({ w: parent.clientWidth, h: parent.clientHeight });
      setPanel({ w: el.offsetWidth, h: el.offsetHeight });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(parent);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hud.collapsed]);

  const stop = {
    onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
    onWheel: (e: React.WheelEvent) => e.stopPropagation(),
    onDoubleClick: (e: React.MouseEvent) => e.stopPropagation(),
  };

  if (hud.collapsed) {
    return (
      <div
        ref={ref}
        className="absolute right-3 top-3 flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900/92 py-1 pl-3 pr-1 text-xs text-slate-300 shadow-xl backdrop-blur"
        data-testid="projection-hud-collapsed"
        {...stop}
      >
        <span className="whitespace-nowrap">
          図法: <span className="font-medium text-slate-100">{PROJECTION_SHORT_LABELS[projection.kind]}</span>
        </span>
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          className="flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-slate-200 hover:bg-slate-700"
          title="図法ビューの操作パネルを開く"
          aria-label="図法ビューの操作パネルを展開"
        >
          展開 <span aria-hidden="true">▾</span>
        </button>
      </div>
    );
  }

  const base = dragPos ?? hud;
  const pos = box ? clampPanelPos(base, panel, box) : base;

  const onHeaderDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, start: pos, pointerId: e.pointerId };
    setDragPos(pos);
  };
  const onHeaderMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId || !box) return;
    setDragPos(dragPanelPos(d.start, e.clientX - d.x, e.clientY - d.y, panel, box));
  };
  const onHeaderUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    drag.current = null;
    if (dragPos) setPos(dragPos);
    setDragPos(null);
  };

  return (
    <div
      ref={ref}
      className="absolute w-64 rounded-lg border border-slate-700 bg-slate-900/92 text-xs text-slate-300 shadow-xl backdrop-blur"
      style={{ right: pos.right, top: pos.top }}
      data-testid="projection-hud"
      {...stop}
    >
      <div
        className={`flex select-none items-center gap-1 rounded-t-lg border-b border-slate-800 px-2.5 py-1.5 ${dragPos ? 'cursor-grabbing' : 'cursor-grab'}`}
        onPointerDown={onHeaderDown}
        onPointerMove={onHeaderMove}
        onPointerUp={onHeaderUp}
        onPointerCancel={onHeaderUp}
        title="ドラッグで移動"
        data-testid="projection-hud-header"
      >
        <span className="text-slate-500" aria-hidden="true">
          ⠿
        </span>
        <span className="text-sm font-semibold text-slate-100">図法ビュー</span>
        <button
          type="button"
          className="ml-auto rounded px-2 py-0.5 text-slate-200 hover:bg-slate-700"
          onClick={() => useAppStore.getState().setViewMode('map')}
          title="正距円筒の 2D 地図に戻る（G）"
        >
          2D 地図へ
        </button>
        <button
          type="button"
          className="rounded px-1.5 py-0.5 text-base leading-none text-slate-300 hover:bg-slate-700 hover:text-slate-50"
          onClick={() => setCollapsed(true)}
          title="折りたたむ（右上の小さなバーにする）"
          aria-label="図法ビューの操作パネルを折りたたむ"
        >
          −
        </button>
      </div>
      <HudBody />
    </div>
  );
}

function HudBody() {
  const projection = useAppStore((s) => s.projection);
  const hasTarget = useAppStore((s) => s.target !== null);
  const setProjection = useAppStore((s) => s.setProjection);
  const lockBearing = useAppStore((s) => s.projOptions.lockBearing);
  const sel = useSelectionInfo();
  const selName = sel ? `${sel.name}（${sel.badge}）` : null;
  const btn = 'rounded px-2 py-1 text-slate-200 hover:bg-slate-700 disabled:opacity-40';
  return (
    <div className="p-2.5">
      <div className="mb-2 grid grid-cols-3 gap-0.5 rounded-md bg-slate-800 p-0.5" role="radiogroup" aria-label="図法">
        {KINDS.map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={projection.kind === k}
            onClick={() => setProjectionKind(k)}
            title={PROJECTION_LABELS[k]}
            className={`rounded px-1 py-1 ${projection.kind === k ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-slate-700'}`}
          >
            {PROJECTION_SHORT_LABELS[k]}
          </button>
        ))}
      </div>
      <div className="mb-2 space-y-0.5 font-mono text-[11px] text-slate-400">
        <div>
          中心 <span className="text-slate-200">{formatLatLon({ lat: projection.lat0, lon: projection.lon0 }, 3)}</span>
        </div>
        <div>
          回転 <span className="text-slate-200">{projection.rot.toFixed(1)}°</span>　範囲{' '}
          <span className="text-slate-200">{projection.fov < 1 ? projection.fov.toPrecision(2) : projection.fov.toFixed(1)}°</span>
        </div>
        {selName && (
          <div className="truncate font-sans" title="解除は地図上部・右パネルの「解除 ×」">
            選択 <span className="text-slate-200">{selName}</span>
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        <button
          type="button"
          className={`${btn} bg-slate-800`}
          disabled={!hasTarget || !sel}
          onClick={() => fitSelectionInProjection({ switchView: false })}
          title="選択中の国・管区／水域／大陸・島の球面重心を中心にし、全体が収まるようにする（F）"
        >
          選択にフィット
        </button>
        <button
          type="button"
          className={`${btn} bg-slate-800`}
          onClick={() => setProjection({ fov: maxFovDeg(projection.kind) }, { animate: true })}
          title={projection.kind === 'ortho' ? '半球全体を表示' : '全球を表示'}
        >
          全体
        </button>
        <button
          type="button"
          className={`${btn} bg-slate-800`}
          disabled={Math.abs(projection.rot) < 1e-9}
          onClick={() => setProjection({ rot: 0 }, { animate: true })}
          title="北を上にする（N）。左上のコンパス中央の N と同じ"
        >
          北を上に
        </button>
      </div>
      <p className="mt-2 leading-relaxed text-slate-500">
        {lockBearing ? 'ドラッグ: 移動（方位固定）' : 'ドラッグ: 自由回転'} / Shift＋ドラッグ: 方位を回す / ホイール: ズーム /
        ダブルクリック: その地点を中心に
      </p>
    </div>
  );
}
