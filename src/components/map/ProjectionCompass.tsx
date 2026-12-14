import { useRef } from 'react';
import { normalizeDeg, rotateByScreenAngle } from '../../lib/geo/projection';
import { useAppStore, useCursorStore } from '../../store/appStore';

const SIZE = 84;
const C = SIZE / 2;
const R_OUT = 39;
const R_IN = 27;
const R_HIT = (R_OUT + R_IN) / 2;

/**
 * 図法ビュー左上の方位コンパス。
 * - 赤い N の針が画面上の北を指す（回転角 γ のとき −γ 回転）。
 * - 中央の N をクリックで北を上に（γ = 0）。外周リングのドラッグで任意の方位へ（Shift で 15° 刻み）。
 * - 下のトグルで、地図のドラッグを「方位固定（中心だけ移動）」と「自由回転」で切り替える。
 */
export function ProjectionCompass() {
  const storeRot = useAppStore((s) => s.projection.rot);
  const liveRot = useCursorStore((s) => s.projRot);
  const lock = useAppStore((s) => s.projOptions.lockBearing);
  const mode = useAppStore((s) => s.mode);
  const setProjection = useAppStore((s) => s.setProjection);
  const updateProjOptions = useAppStore((s) => s.updateProjOptions);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{
    x: number;
    y: number;
    rot: number;
    pointerId: number;
  } | null>(null);

  const rot = liveRot ?? storeRot;
  const shownDeg = Math.round(rot * 10) / 10;
  const label = `${Object.is(shownDeg, -0) ? 0 : shownDeg}°`;

  const center = () => {
    const r = svgRef.current!.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  };
  const setRot = (deg: number) => setProjection({ rot: normalizeDeg(deg) });

  const onRingDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    svgRef.current!.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, rot, pointerId: e.pointerId };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const { cx, cy } = center();
    // ドラッグ開始時の角度からの差だけ回す（つかんだ位置で針が跳ばない）
    let next = rotateByScreenAngle(d.rot, cx, cy, d.x, d.y, e.clientX, e.clientY);
    if (e.shiftKey) next = Math.round(next / 15) * 15;
    setRot(next);
  };
  const onUp = (e: React.PointerEvent) => {
    if (drag.current?.pointerId !== e.pointerId) return;
    drag.current = null;
    if (svgRef.current?.hasPointerCapture(e.pointerId)) svgRef.current.releasePointerCapture(e.pointerId);
  };
  const onKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 15 : 5;
    // ← / → でコンパス（北の針）を反時計回り / 時計回りに回す
    if (e.key === 'ArrowLeft') setRot(rot + step);
    else if (e.key === 'ArrowRight') setRot(rot - step);
    else if (e.key === 'Home') setProjection({ rot: 0 }, { animate: true });
    else return;
    e.preventDefault();
  };

  const ticks = [];
  for (let a = 0; a < 360; a += 15) {
    const major = a % 90 === 0;
    const r1 = R_OUT - (major ? 7 : a % 45 === 0 ? 5 : 3);
    const t = (a * Math.PI) / 180;
    ticks.push(
      <line
        key={a}
        x1={C + Math.sin(t) * r1}
        y1={C - Math.cos(t) * r1}
        x2={C + Math.sin(t) * (R_OUT - 1)}
        y2={C - Math.cos(t) * (R_OUT - 1)}
        className={major ? 'stroke-slate-300' : 'stroke-slate-500'}
        strokeWidth={major ? 1.5 : 1}
      />,
    );
  }
  const cardinal = (deg: number, text: string, color: string) => {
    const t = (deg * Math.PI) / 180;
    const r = R_IN - 7;
    return (
      <text
        x={C + Math.sin(t) * r}
        y={C - Math.cos(t) * r}
        className={color}
        fontSize={8}
        fontWeight={600}
        textAnchor="middle"
        dominantBaseline="central"
        transform={`rotate(${deg} ${C + Math.sin(t) * r} ${C - Math.cos(t) * r})`}
        style={{ pointerEvents: 'none' }}
      >
        {text}
      </text>
    );
  };

  return (
    <div
      className={`absolute top-3 flex flex-col items-center gap-1 ${mode !== 'select' ? 'left-[19.25rem]' : 'left-3'}`}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      data-testid="projection-compass"
    >
      <div className="relative rounded-full bg-slate-900/80 shadow-lg ring-1 ring-slate-700 backdrop-blur">
        <svg
          ref={svgRef}
          width={SIZE}
          height={SIZE}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          className="block"
        >
          {/* 方位盤（地図と一緒に回る） */}
          <g transform={`rotate(${-rot} ${C} ${C})`}>
            <circle cx={C} cy={C} r={R_OUT} fill="none" className="stroke-slate-600" strokeWidth={1} />
            <circle cx={C} cy={C} r={R_IN} fill="none" className="stroke-slate-600" strokeWidth={1} />
            {ticks}
            {cardinal(90, 'E', 'fill-slate-400')}
            {cardinal(180, 'S', 'fill-slate-400')}
            {cardinal(270, 'W', 'fill-slate-400')}
            {/* 北の針（赤）と南の針 */}
            <polygon
              points={`${C},${C - R_OUT + 2} ${C - 5},${C - 8} ${C + 5},${C - 8}`}
              fill="#ef4444"
              stroke="#fecaca"
              strokeWidth={0.6}
            />
            <polygon points={`${C},${C + R_IN - 4} ${C - 4},${C + 8} ${C + 4},${C + 8}`} className="fill-slate-500" />
          </g>
          {/* 外周リング（ドラッグで回す。太い透明の線を当たり判定にする） */}
          <circle
            cx={C}
            cy={C}
            r={R_HIT}
            fill="none"
            stroke="transparent"
            strokeWidth={R_OUT - R_IN + 6}
            style={{ cursor: 'grab', pointerEvents: 'stroke' }}
            onPointerDown={onRingDown}
            role="slider"
            tabIndex={0}
            aria-label="方位（外周をドラッグ、←→キーで回す）"
            aria-valuemin={-180}
            aria-valuemax={180}
            aria-valuenow={shownDeg}
            aria-valuetext={`画面上が北から${label}`}
            onKeyDown={onKey}
          >
            <title>外周をドラッグして方位を回す（Shift で 15° 刻み）</title>
          </circle>
        </svg>
        {/* 中央の N：クリックで北を上に */}
        <button
          type="button"
          onClick={() => setProjection({ rot: 0 }, { animate: true })}
          className="absolute left-1/2 top-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full border border-slate-600 bg-slate-800 leading-none text-red-400 hover:border-red-400 hover:bg-slate-700"
          title="北を上にする（N）"
          aria-label="北を上にする"
        >
          <span className="text-[11px] font-bold">N</span>
        </button>
      </div>
      <span className="rounded bg-slate-900/80 px-1.5 font-mono text-[10px] text-slate-300" title="画面の上が向く方位（北から時計回り）">
        {label}
      </span>
      <button
        type="button"
        onClick={() => updateProjOptions({ lockBearing: !lock })}
        aria-pressed={lock}
        className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] shadow ring-1 ${
          lock ? 'bg-sky-700 text-white ring-sky-500 hover:bg-sky-600' : 'bg-slate-800/90 text-slate-300 ring-slate-600 hover:bg-slate-700'
        }`}
        title={
          lock
            ? '方位固定：ドラッグしても方位は変わらず、中心だけが動きます（クリックで自由回転に）'
            : '自由回転：ドラッグで地球儀のように自由に回します（クリックで方位固定に）'
        }
      >
        {lock ? '🔒 方位固定' : '🔓 自由回転'}
      </button>
    </div>
  );
}
