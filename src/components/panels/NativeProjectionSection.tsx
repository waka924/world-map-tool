import { useEffect, useState } from 'react';
import { exportFileName, OUTPUT_PROJECTION_NAMES } from '../../lib/geo/outputProjection';
import { useAppStore, type ExportBackground, type NativeCropOptions } from '../../store/appStore';
import { exportNativeProjectionPng, nativeProjectionPreview } from '../map/exporter';
import { Check } from './ProjectionPanel';

const n = (v: number) => v.toLocaleString('ja-JP');

/** 図法ビューの原寸書き出し：いまの図法・中心・回転・範囲のまま、元画像の地上縮尺（πR/H km/px）で描く */
export function NativeProjectionSection() {
  const ex = useAppStore((s) => s.exportOptions);
  const o = ex.native;
  const update = useAppStore((s) => s.updateExportOptions);
  const busy = useAppStore((s) => s.busy);
  const transparentWater = useAppStore((s) => s.settings.transparentWater);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const isolate = useAppStore((s) => s.projOptions.isolate);
  const selectedKey = useAppStore((s) => s.selectedKey);
  const updateProjOptions = useAppStore((s) => s.updateProjOptions);
  const target = useAppStore((s) => s.target);
  // 図法・範囲・画面サイズが変わったら大きさを計算し直す
  useAppStore((s) => s.projection);
  useAppStore((s) => s.viewMode);
  const [, setTick] = useState(0);
  useEffect(() => {
    const onResize = () => setTick((t) => t + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const p = nativeProjectionPreview();
  const setNative = (patch: Partial<NativeCropOptions>) => update({ native: { ...o, ...patch } });
  if (!p) return null;
  const name = OUTPUT_PROJECTION_NAMES[p.output];
  const tooBig = p.width > p.max || p.height > p.max;
  const filename = exportFileName({
    baseName: target?.name ?? 'map',
    output: p.output,
    variant: 'native',
    width: p.width,
    height: p.height,
    stamp: '…',
  });

  return (
    <div className="space-y-2">
      <p className="leading-relaxed text-slate-500">
        いまの{name}の中心・回転・範囲のまま、中心の縮尺が元画像と同じ 1px ≈ {p.kmPerPx.toFixed(p.kmPerPx < 10 ? 2 : 1)}{' '}
        km（πR/H）になる大きさで描きます。 中心から離れるほど図法による伸び縮みがあります。
      </p>
      <div className="flex items-center gap-1.5 font-mono text-[11px]">
        <span className="text-slate-400">出力</span>
        <span className={tooBig ? 'text-amber-300' : 'text-slate-200'}>
          {n(p.width)} × {n(p.height)} px
        </span>
        {tooBig && <span className="text-amber-300">（上限 {n(p.max)}px を超えます。範囲を狭めてください）</span>}
      </div>
      <div className="flex items-center gap-2">
        <span className="text-slate-400">背景</span>
        {(
          [
            ['transparent', '透明'],
            ['dark', '暗色'],
            ['white', '白'],
          ] as [ExportBackground, string][]
        ).map(([b, label]) => (
          <label key={b} className="flex items-center gap-1">
            <input type="radio" name="native-proj-bg" checked={ex.background === b} onChange={() => update({ background: b })} />
            {label}
          </label>
        ))}
      </div>
      <Check label="海・湖を透過" checked={transparentWater} onChange={(v) => updateSettings({ transparentWater: v })} />
      <Check
        label="選択中の色だけ切り抜く"
        checked={isolate}
        onChange={(v) => updateProjOptions({ isolate: v })}
        hint={isolate && selectedKey === null ? '色が選択されていないため、いまは全体を描きます。' : undefined}
      />
      <Check label="経緯線グリッド・スケールバーを合成" checked={o.overlayGrid} onChange={(v) => setNative({ overlayGrid: v })} />
      <Check label="海岸線・国境・計測線を合成" checked={o.overlayLines} onChange={(v) => setNative({ overlayLines: v })} />
      <button
        type="button"
        disabled={tooBig || busy !== null}
        onClick={() => void exportNativeProjectionPng()}
        className="w-full rounded bg-emerald-700 px-2 py-1.5 font-medium text-white hover:bg-emerald-600 disabled:bg-slate-700 disabled:text-slate-400"
      >
        {name}で原寸書き出し（{n(p.width)}×{n(p.height)}）
      </button>
      <p className="break-all font-mono text-[11px] text-slate-500">{filename}</p>
      <p className="text-slate-500">元画像の画素をそのまま切り出す等倍出力は、書き出す図法を「正距円筒全体」にすると使えます。</p>
    </div>
  );
}
