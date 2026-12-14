import { useEffect, useState } from 'react';
import { keyToHex } from '../../lib/color';
import { normalizeLon } from '../../lib/geo/coords';
import { maxFovDeg, MIN_FOV_DEG, PROJECTION_LABELS, type ProjectionKind, type ProjectionState } from '../../lib/geo/projection';
import { useAppStore, type ExportBackground } from '../../store/appStore';
import { GridStepSelect } from '../GridStepSelect';
import { NativeCropSection } from './NativeCropSection';
import { NativeProjectionSection } from './NativeProjectionSection';
import { ExportProjectionPicker, useOutputProjection } from './ExportProjectionPicker';
import { setProjectionKind, showInProjection } from '../../store/projectionActions';
import { exportMapPng, exportMaritimePng, maxExportSize } from '../map/exporter';
import { OUTPUT_PROJECTION_NAMES } from '../../lib/geo/outputProjection';
import { useMaritimeStore } from '../../store/maritimeStore';
import { useReprojectStore } from '../../store/reprojectStore';
import { ReprojectPanel } from './ReprojectPanel';

const KINDS: ProjectionKind[] = ['laea', 'aeqd', 'ortho'];

const KIND_NOTES: Record<ProjectionKind, string> = {
  laea: '面積が正しい図法。中心から離れるほど形は歪みますが、どこでも面積の比は正確です。国の大きさの比較向き。',
  aeqd: '中心からの距離と方位が正しい図法。中心から各地点までの距離を測るのに向きます。',
  ortho: '宇宙から見た地球儀の見え方。見えるのは中心から 90° 以内の半球だけです。',
};

const SIZE_PRESETS = [1024, 2048, 4096, 8192];

export function ProjectionPanel() {
  const viewMode = useAppStore((s) => s.viewMode);
  const setViewMode = useAppStore((s) => s.setViewMode);
  const projection = useAppStore((s) => s.projection);
  const setProjection = useAppStore((s) => s.setProjection);
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const opts = useAppStore((s) => s.projOptions);
  const updateOpts = useAppStore((s) => s.updateProjOptions);
  const selectedKey = useAppStore((s) => s.selectedKey);
  const palette = useAppStore((s) => s.palette);
  const hasWorld = useAppStore((s) => s.target !== null || s.overlays.length > 0);
  const hasTarget = useAppStore((s) => s.target !== null);
  const selName = selectedKey !== null ? palette[keyToHex(selectedKey)]?.name || keyToHex(selectedKey) : null;

  const set = (patch: Partial<ProjectionState>) => setProjection(patch);
  const maxFov = maxFovDeg(projection.kind);
  const panel = useReprojectStore((s) => s.panel);
  const setPanel = useReprojectStore((s) => s.setPanel);

  const subTabs = (
    <div className="border-b border-slate-800 px-3 pt-3 pb-2">
      <div className="grid grid-cols-2 gap-1 rounded-md bg-slate-800 p-0.5" role="tablist" aria-label="図法・出力">
        <ToggleButton active={panel === 'view'} onClick={() => setPanel('view')}>
          図法ビュー・書き出し
        </ToggleButton>
        <ToggleButton active={panel === 'reproject'} onClick={() => setPanel('reproject')}>
          図法から戻す（逆投影）
        </ToggleButton>
      </div>
    </div>
  );

  if (panel === 'reproject')
    return (
      <div className="h-full overflow-y-auto text-xs text-slate-300">
        {subTabs}
        <ReprojectPanel />
      </div>
    );

  return (
    <div className="h-full overflow-y-auto text-xs text-slate-300">
      {subTabs}
      <Section title="表示">
        <div className="grid grid-cols-2 gap-1 rounded-md bg-slate-800 p-0.5">
          <ToggleButton active={viewMode === 'map'} onClick={() => setViewMode('map')}>
            2D 地図（正距円筒）
          </ToggleButton>
          <ToggleButton active={viewMode === 'projection'} onClick={() => setViewMode('projection')} disabled={!hasWorld}>
            図法ビュー
          </ToggleButton>
        </div>
        <p className="text-slate-500">G キーでも切り替えられます。</p>
        <button
          type="button"
          disabled={!hasTarget || selectedKey === null}
          onClick={() => selectedKey !== null && void showInProjection(selectedKey)}
          className="w-full rounded bg-sky-700 px-2 py-1.5 font-medium text-white hover:bg-sky-600 disabled:bg-slate-700 disabled:text-slate-400"
          title="選択中の国・管区の球面重心を中心にし、全体が収まるように表示"
        >
          {selName ? `「${selName}」を正しい形で見る` : '国・管区を選択すると正しい形で見られます'}
        </button>
      </Section>

      <Section title="図法">
        <div className="space-y-1">
          {KINDS.map((k) => (
            <label key={k} className="flex cursor-pointer items-start gap-2 rounded px-1 py-1 hover:bg-slate-800/60">
              <input
                type="radio"
                name="proj-kind"
                checked={projection.kind === k}
                onChange={() => setProjectionKind(k)}
                className="mt-0.5"
              />
              <span>
                <span className="block text-slate-100">{PROJECTION_LABELS[k]}</span>
                {projection.kind === k && <span className="block leading-relaxed text-slate-500">{KIND_NOTES[k]}</span>}
              </span>
            </label>
          ))}
        </div>
      </Section>

      <Section title="中心・回転・範囲">
        <SliderRow
          label="中心緯度"
          unit="°"
          min={-90}
          max={90}
          step={0.01}
          value={projection.lat0}
          digits={4}
          onChange={(v) => set({ lat0: Math.max(-90, Math.min(90, v)) })}
        />
        <SliderRow
          label="中心経度"
          unit="°"
          min={-180}
          max={180}
          step={0.01}
          value={projection.lon0}
          digits={4}
          onChange={(v) => set({ lon0: normalizeLon(v) })}
        />
        <SliderRow
          label="回転"
          unit="°"
          min={-180}
          max={180}
          step={0.1}
          value={projection.rot}
          digits={2}
          title="画面の上が向く方位（北から時計回り）。0° で北が上"
          onChange={(v) => set({ rot: ((((v + 180) % 360) + 360) % 360) - 180 })}
        />
        <FovRow value={projection.fov} max={maxFov} onChange={(fov) => set({ fov })} />
        <div className="flex gap-1 pt-1">
          <SmallButton onClick={() => setProjection({ rot: 0 }, { animate: viewMode === 'projection' })}>北を上に</SmallButton>
          <SmallButton onClick={() => setProjection({ fov: maxFov }, { animate: viewMode === 'projection' })}>
            {projection.kind === 'ortho' ? '半球全体' : '全球'}
          </SmallButton>
          <SmallButton onClick={() => setProjection({ lat0: 90, lon0: 0, rot: 0 }, { animate: viewMode === 'projection' })}>
            北極中心
          </SmallButton>
          <SmallButton onClick={() => setProjection({ lat0: -90, lon0: 0, rot: 0 }, { animate: viewMode === 'projection' })}>
            南極中心
          </SmallButton>
        </div>
        <p className="leading-relaxed text-slate-500">「範囲」は画面の短辺の半分に収める中心角です（小さいほど拡大）。</p>
      </Section>

      <Section title="重ね表示">
        <Check label="経緯線グリッド" checked={settings.showGrid} onChange={(v) => updateSettings({ showGrid: v })}>
          <GridStepSelect value={settings.gridStep} onChange={(v) => updateSettings({ gridStep: v })} />
        </Check>
        <Check label="スケールバー（中心での縮尺）" checked={opts.showScaleBar} onChange={(v) => updateOpts({ showScaleBar: v })} />
        <Check
          label="選択中の色以外を目立たなくする"
          checked={settings.dimOthers}
          onChange={(v) => updateSettings({ dimOthers: v })}
          hint="ダークテーマでは暗く、ライトテーマでは薄くします（2D 地図と共通）。選択中の色は常に静止した輪郭で示します。"
        />
        <Check
          label="選択中の色だけ切り抜く（透過背景）"
          checked={opts.isolate}
          onChange={(v) => updateOpts({ isolate: v })}
          hint={opts.isolate && selectedKey === null ? '色が選択されていないため、いまは全体を表示しています。' : undefined}
        />
        <Check
          label="クリックで選択した国へ自動センタリング"
          checked={opts.clickToCenter}
          onChange={(v) => updateOpts({ clickToCenter: v })}
        />
        <Check
          label="方位固定（ドラッグで方位を変えずに中心だけ動かす）"
          checked={opts.lockBearing}
          onChange={(v) => updateOpts({ lockBearing: v })}
        />
        <Check
          label="ドットをくっきり表示"
          checked={settings.pixelated}
          onChange={(v) => updateSettings({ pixelated: v })}
          hint="オフにすると補間してなめらかに表示します（書き出しにも反映）。"
        />
        <Check
          label="海・湖を透過表示"
          checked={settings.transparentWater}
          onChange={(v) => updateSettings({ transparentWater: v })}
          hint="役割が「海」「湖」の色を透明にします（書き出しにも反映）。"
        />
      </Section>

      <ExportSection />
    </div>
  );
}

function ExportSection() {
  const ex = useAppStore((s) => s.exportOptions);
  const update = useAppStore((s) => s.updateExportOptions);
  const busy = useAppStore((s) => s.busy);
  const hasWorld = useAppStore((s) => s.target !== null || s.overlays.length > 0);
  const isolate = useAppStore((s) => s.projOptions.isolate && s.selectedKey !== null);
  const viewMode = useAppStore((s) => s.viewMode);
  const out = useOutputProjection();
  const name = OUTPUT_PROJECTION_NAMES[out];
  const max = maxExportSize();
  const mb = (ex.width * ex.height * 4) / 1024 / 1024;

  const setSize = (w: number, h: number) =>
    update({
      width: Math.max(16, Math.min(max, Math.round(w))),
      height: Math.max(16, Math.min(max, Math.round(h))),
    });

  return (
    <Section title="PNG 書き出し">
      <ExportProjectionPicker />
      {out !== 'equirect' && (
        <Check
          label="逆投影用の .proj.json も一緒に保存する"
          checked={ex.saveProjMeta}
          onChange={(v) => update({ saveProjMeta: v })}
          hint="図法での書き出しは毎回、中心・回転・範囲を履歴に残します（「図法から戻す（逆投影）」で使います）。"
        />
      )}
      <div className="flex rounded-md bg-slate-800 p-0.5" role="tablist" aria-label="書き出し方">
        {(
          [
            ['projection', '指定サイズで描き直す'],
            ['native', out === 'equirect' ? '元画像から等倍切り出し' : '原寸スケール'],
          ] as const
        ).map(([m, label]) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={ex.mode === m}
            onClick={() => update({ mode: m })}
            className={`flex-1 rounded px-2 py-1 transition-colors ${ex.mode === m ? 'bg-sky-600 text-white shadow' : 'text-slate-300 hover:bg-slate-700'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {ex.mode === 'native' ? (
        out === 'equirect' ? (
          <NativeCropSection />
        ) : (
          <NativeProjectionSection />
        )
      ) : (
        <>
          <p className="leading-relaxed text-slate-500">
            {out !== 'equirect'
              ? `いまの${name}（中心・回転・範囲）を、指定したサイズで描き直して書き出します。`
              : viewMode === 'map' && ex.projectionTarget === 'current'
                ? 'いまの 2D 地図（正距円筒）の表示範囲を、指定したサイズで描き直して書き出します。'
                : '正距円筒の世界全体を、指定したサイズに収めて書き出します（2:1 以外は余白が付きます）。'}
          </p>
          <div className="flex flex-wrap gap-1">
            {SIZE_PRESETS.filter((s) => s <= max).map((s) => (
              <SmallButton key={s} active={ex.width === s && ex.height === s} onClick={() => setSize(s, s)}>
                {s}²
              </SmallButton>
            ))}
            <SmallButton
              onClick={() => {
                const el = document.querySelector('[data-testid="map-surface"]');
                const r = el?.getBoundingClientRect();
                if (!r || r.width < 1 || r.height < 1) return;
                const w = ex.width;
                setSize(w, (w * r.height) / r.width);
              }}
              title="横幅はそのままで、縦横比を画面の地図と同じにする"
            >
              画面の比率
            </SmallButton>
          </div>
          <div className="flex items-center gap-1.5">
            <NumberField value={ex.width} onCommit={(v) => setSize(v, ex.height)} />
            <span className="text-slate-500">×</span>
            <NumberField value={ex.height} onCommit={(v) => setSize(ex.width, v)} />
            <span className="text-slate-500">px</span>
            <span className="ml-auto text-slate-500">約 {mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB（展開時）</span>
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
                <input type="radio" name="export-bg" checked={ex.background === b} onChange={() => update({ background: b })} />
                {label}
              </label>
            ))}
          </div>
          <Check
            label="グリッド・スケールバー・海岸線・計測線を含める"
            checked={ex.includeOverlay}
            onChange={(v) => update({ includeOverlay: v })}
          />
          <Check
            label="選択中の対象を強調（蛍光ハイライト＋ほかを目立たなく）"
            checked={ex.emphasize}
            onChange={(v) => update({ emphasize: v })}
            hint="背景が白ならほかを薄く、暗色なら暗くします。"
          />
          <MaritimeExportRow />
          {isolate && (
            <p className="rounded border border-sky-700/50 bg-sky-950/40 px-2 py-1 leading-relaxed text-sky-200">
              切り抜き表示が有効です。選択中の色だけを書き出します
              {ex.background === 'transparent' ? '（背景は透明）' : ''}。
            </p>
          )}
          <button
            type="button"
            disabled={!hasWorld || busy !== null}
            onClick={() => void exportMapPng()}
            className="w-full rounded bg-emerald-700 px-2 py-1.5 font-medium text-white hover:bg-emerald-600 disabled:bg-slate-700 disabled:text-slate-400"
          >
            {name}で PNG 書き出し（{ex.width.toLocaleString()}×{ex.height.toLocaleString()}）
          </button>
          <p className="text-slate-500">最大 {max.toLocaleString()}px（この GPU の上限）。大きいサイズはエンコードに時間がかかります。</p>
        </>
      )}
    </Section>
  );
}

/** 領海・EEZ（計算済みのとき）：地図への合成と、透過レイヤー（書き出す図法で描く） */
function MaritimeExportRow() {
  const hasTarget = useAppStore((s) => s.target !== null);
  const out = useOutputProjection();
  const visible = useMaritimeStore((s) => s.settings.visible);
  const computed = useMaritimeStore((s) => !!s.result?.layerId);
  const setSettings = useMaritimeStore((s) => s.setSettings);
  if (!hasTarget) return null;
  return (
    <div className="rounded border border-slate-800 px-2 py-1.5">
      <Check
        label="領海・接続水域・EEZ を合成する"
        checked={visible}
        onChange={(v) => setSettings({ visible: v })}
        hint={computed ? undefined : '領海・EEZ タブで計算すると合成できます。'}
      >
        <SmallButton
          onClick={() => void exportMaritimePng()}
          title={
            out === 'equirect'
              ? '元の地図に重ねる用の透過 PNG（正距円筒・元画像と同じ大きさ）。領海・EEZ タブの表示設定で描きます'
              : `いまの${OUTPUT_PROJECTION_NAMES[out]}の範囲を元画像と同じ縮尺で描いた透過 PNG。領海・EEZ タブの表示設定で描きます`
          }
        >
          {OUTPUT_PROJECTION_NAMES[out]}で透過レイヤー PNG
        </SmallButton>
      </Check>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 部品
// ---------------------------------------------------------------------------

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2 border-b border-slate-800 px-3 py-3">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{title}</h3>
      {children}
    </section>
  );
}

function ToggleButton({
  active,
  onClick,
  disabled,
  children,
}: {
  active: boolean;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`rounded px-2 py-1 ${active ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-slate-700'} disabled:opacity-40`}
    >
      {children}
    </button>
  );
}

export function SmallButton({
  children,
  onClick,
  active,
  title,
}: {
  children: React.ReactNode;
  onClick: () => void;
  active?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={`rounded px-2 py-0.5 ${active ? 'bg-sky-700 text-white' : 'bg-slate-700 text-slate-100 hover:bg-slate-600'}`}
    >
      {children}
    </button>
  );
}

export function Check({
  label,
  checked,
  onChange,
  hint,
  children,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  hint?: string;
  children?: React.ReactNode;
}) {
  return (
    <div>
      <label className="flex cursor-pointer items-center gap-2">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="flex-1 text-slate-200">{label}</span>
        {children}
      </label>
      {hint && <p className="ml-5 mt-0.5 text-slate-500">{hint}</p>}
    </div>
  );
}

/** 数値入力（Enter・フォーカスアウトで確定） */
export function NumberField({
  value,
  onCommit,
  digits,
  className = 'w-20',
}: {
  value: number;
  onCommit: (v: number) => void;
  digits?: number;
  className?: string;
}) {
  const fmt = (v: number) => (digits === undefined ? String(v) : String(Number(v.toFixed(digits))));
  const [text, setText] = useState(fmt(value));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setText(fmt(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, editing]);
  const commit = () => {
    setEditing(false);
    const v = Number(text.replace(/,/g, ''));
    if (Number.isFinite(v)) onCommit(v);
    else setText(fmt(value));
  };
  return (
    <input
      value={text}
      inputMode="decimal"
      onFocus={() => setEditing(true)}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setText(fmt(value));
          setEditing(false);
          (e.target as HTMLInputElement).blur();
        }
      }}
      className={`${className} rounded border border-slate-600 bg-slate-800 px-1.5 py-0.5 text-right font-mono text-slate-100 outline-none focus:border-sky-500`}
    />
  );
}

function SliderRow({
  label,
  unit,
  min,
  max,
  step,
  value,
  digits,
  title,
  onChange,
}: {
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  value: number;
  digits: number;
  title?: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="grid grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-2" title={title}>
      <span className="text-slate-400">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="flex items-center gap-0.5">
        <NumberField value={value} digits={digits} onCommit={onChange} />
        <span className="text-slate-500">{unit}</span>
      </span>
    </div>
  );
}

/** 表示範囲（中心角）：対数スライダー */
function FovRow({ value, max, onChange }: { value: number; max: number; onChange: (v: number) => void }) {
  const lo = Math.log(MIN_FOV_DEG);
  const hi = Math.log(max);
  const pos = Math.round(((Math.log(Math.min(max, Math.max(MIN_FOV_DEG, value))) - lo) / (hi - lo)) * 1000);
  return (
    <div className="grid grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-2">
      <span className="text-slate-400">範囲</span>
      <input
        type="range"
        min={0}
        max={1000}
        step={1}
        value={pos}
        onChange={(e) => onChange(Math.exp(lo + (Number(e.target.value) / 1000) * (hi - lo)))}
      />
      <span className="flex items-center gap-0.5">
        <NumberField value={value} digits={value < 1 ? 4 : 2} onCommit={(v) => onChange(Math.min(max, Math.max(MIN_FOV_DEG, v)))} />
        <span className="text-slate-500">°</span>
      </span>
    </div>
  );
}
