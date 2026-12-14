import { useMemo, useState } from 'react';
import { keyToHex } from '../../lib/color';
import { fmtInt, fmtKm2, fmtPct } from '../../lib/format';
import type { MaritimeSettings } from '../../lib/maritime/settings';
import { sortMaritimeRows, type MaritimeSortKey } from '../../lib/maritime/table';
import { estimateMaritimeMemory, NM_KM, ZONE_PRESETS } from '../../lib/maritime/zones';
import { useAppStore, type WaterBodyInfo } from '../../store/appStore';
import { ensureWater, waterNameOf } from '../../store/boundaryActions';
import {
  bodySettingOf,
  bulkEnableLakes,
  computeMaritimeNow,
  copyMaritimeTable,
  exportMaritimeSettings,
  importMaritimeSettings,
  maritimeRows,
  setBodySetting,
} from '../../store/maritimeActions';
import { useMaritimeStore, type MaritimeResultState } from '../../store/maritimeStore';
import { requestSelectColor } from '../../store/selectionActions';
import { exportMapPng, exportMaritimePng } from '../map/exporter';
import { OUTPUT_PROJECTION_NAMES } from '../../lib/geo/outputProjection';
import { ExportProjectionPicker, useOutputProjection } from './ExportProjectionPicker';
import { Section, Swatch } from './coastUi';
import { Check, NumberField, SmallButton } from './ProjectionPanel';

const BODY_PAGE = 80;

export function MaritimePanel() {
  const target = useAppStore((s) => s.target);
  if (!target) {
    return <p className="p-4 text-xs text-slate-500">計測対象の地図を読み込むと、領海・接続水域・EEZ を球面上で自動計算できます。</p>;
  }
  return (
    <div className="h-full overflow-y-auto text-xs text-slate-300">
      <ComputeSection />
      <DistanceSection />
      <BodiesSection />
      <DisplaySection />
      <TableSection />
      <ExportSection />
    </div>
  );
}

function useSettings(): [MaritimeSettings, (p: Partial<MaritimeSettings>) => void] {
  const settings = useMaritimeStore((s) => s.settings);
  const set = useMaritimeStore((s) => s.setSettings);
  return [settings, set];
}

/** 進捗の表示（シード抽出中 → 領海・EEZ計算中 (XX%) → 面積集計中 → GPU転送中） */
export function maritimeStatusText(r: MaritimeResultState | null): string | null {
  if (!r || r.status !== 'computing') return null;
  const pct = r.progress !== null ? ` (${Math.round(r.progress * 100)}%)` : '';
  switch (r.stage) {
    case 'seeds':
      return 'シード抽出中…';
    case 'zones':
      return `領海・EEZ計算中${pct}`;
    case 'area':
      return '面積集計中…';
    case 'gpu':
      return `GPU転送中${pct}`;
    default:
      return '計算中…';
  }
}

function ComputeSection() {
  const [s, set] = useSettings();
  const result = useMaritimeStore((st) => st.result);
  const target = useAppStore((st) => st.target)!;
  const radiusKm = useAppStore((st) => st.settings.radiusKm);
  const water = useAppStore((st) => st.water);
  const maxKm = Math.max(s.territorialNm, s.contiguousOn ? s.contiguousNm : 0, s.eezOn ? s.eezNm : 0) * NM_KM;
  const est = (res: 'standard' | 'full') => estimateMaritimeMemory(target.width, target.height, res, radiusKm, maxKm);
  const cur = est(s.resolution);
  const status = maritimeStatusText(result);
  const fresh = result && result.targetId === target.id ? result : null;
  return (
    <Section
      title="計算"
      right={
        <SmallButton onClick={() => void computeMaritimeNow(true)} title="今の設定でもう一度計算します">
          再計算
        </SmallButton>
      }
    >
      <div className="space-y-1.5">
        <Check label="地図に重ねて表示（2D・図法ビュー・書き出し）" checked={s.visible} onChange={(v) => set({ visible: v })} />
        <div className="grid grid-cols-2 gap-1 rounded-md bg-slate-800 p-0.5" role="radiogroup" aria-label="計算解像度">
          {(['standard', 'full'] as const).map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={s.resolution === r}
              onClick={() => set({ resolution: r })}
              className={`rounded px-2 py-1 ${s.resolution === r ? 'bg-sky-600 text-white' : 'text-slate-300 hover:bg-slate-700'}`}
              title={`${est(r).gridW.toLocaleString()}×${est(r).gridH.toLocaleString()} セル・約 ${est(r).kmPerCell.toFixed(1)} km/セル`}
            >
              {r === 'standard' ? '標準（推奨）' : '高精細（等倍）'}
            </button>
          ))}
        </div>
        <p className="text-[10px] leading-relaxed text-slate-500" data-testid="maritime-memory">
          計算グリッド {cur.gridW.toLocaleString()}×{cur.gridH.toLocaleString()}（1/{cur.scale}・約 {cur.kmPerCell.toFixed(1)} km/セル）。
          結果 {cur.resultMB.toFixed(0)} MB（Worker）＋ GPU {cur.gpuMB.toFixed(0)} MB、計算中の作業領域 約 {cur.workMB.toFixed(0)} MB
          {cur.bands > 1 ? `（緯度 ${cur.bands} バンドに分割）` : ''}。シード（海岸）は元解像度のまま抽出します。
          {s.resolution === 'full' && cur.scale === 1 && target.width * target.height > 50_000_000 && (
            <span className="text-amber-300"> 高精細は時間とメモリを多く使います。</span>
          )}
        </p>
        {water?.status === 'labeling' && <p className="text-sky-300">水塊を判定中…</p>}
        {status && (
          <div className="space-y-1" data-testid="maritime-status">
            <p className="text-sky-300">{status}</p>
            <div className="h-1 overflow-hidden rounded bg-slate-800">
              <div className="h-full bg-sky-500 transition-[width]" style={{ width: `${Math.round((fresh?.progress ?? 0) * 100)}%` }} />
            </div>
          </div>
        )}
        {fresh?.status === 'error' && <p className="text-red-300">計算できませんでした: {fresh.error}</p>}
        {fresh?.status === 'ready' && fresh.ms !== undefined && (
          <p className="text-[10px] text-slate-500" data-testid="maritime-done">
            {(fresh.ms / 1000).toFixed(1)} 秒・シード {fmtInt(fresh.seedCount ?? 0)} 点
            {fresh.rockIslands ? `・EEZ を除外した小島 ${fmtInt(fresh.rockIslands)}` : ''}・作業領域のピーク 約{' '}
            {(fresh.peakWorkMB ?? 0).toFixed(0)} MB
          </p>
        )}
      </div>
    </Section>
  );
}

function NmRow({
  label,
  nm,
  onNm,
  enabled,
  onEnabled,
}: {
  label: string;
  nm: number;
  onNm: (v: number) => void;
  enabled?: boolean;
  onEnabled?: (v: boolean) => void;
}) {
  const on = enabled ?? true;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1.5">
      <label className="flex items-center gap-1.5 text-slate-200">
        {onEnabled ? <input type="checkbox" checked={on} onChange={(e) => onEnabled(e.target.checked)} /> : <span className="w-[13px]" />}
        {label}
      </label>
      <span className={`flex items-center gap-0.5 ${on ? '' : 'opacity-40'}`}>
        <NumberField value={nm} digits={2} onCommit={onNm} className="w-16" />
        <span className="text-slate-500">nm</span>
      </span>
      <span className={`w-24 text-right font-mono text-slate-400 ${on ? '' : 'opacity-40'}`}>= {(nm * NM_KM).toFixed(3)} km</span>
    </div>
  );
}

function DistanceSection() {
  const [s, set] = useSettings();
  const result = useMaritimeStore((st) => st.result);
  const isPreset = (k: keyof typeof ZONE_PRESETS) => {
    const v = ZONE_PRESETS[k].value;
    return (
      v.territorialNm === s.territorialNm &&
      v.contiguousOn === s.contiguousOn &&
      v.eezOn === s.eezOn &&
      (!v.contiguousOn || v.contiguousNm === s.contiguousNm) &&
      (!v.eezOn || v.eezNm === s.eezNm)
    );
  };
  return (
    <Section title="距離（1 nm = 1.852 km）">
      <div className="space-y-1.5">
        <div className="flex flex-wrap gap-1">
          {(Object.keys(ZONE_PRESETS) as (keyof typeof ZONE_PRESETS)[]).map((k) => (
            <SmallButton key={k} active={isPreset(k)} onClick={() => set(ZONE_PRESETS[k].value)}>
              {ZONE_PRESETS[k].label}
            </SmallButton>
          ))}
        </div>
        <NmRow label="領海" nm={s.territorialNm} onNm={(v) => set({ territorialNm: v })} />
        <NmRow
          label="接続水域"
          nm={s.contiguousNm}
          onNm={(v) => set({ contiguousNm: v })}
          enabled={s.contiguousOn}
          onEnabled={(v) => set({ contiguousOn: v })}
        />
        <NmRow label="EEZ" nm={s.eezNm} onNm={(v) => set({ eezNm: v })} enabled={s.eezOn} onEnabled={(v) => set({ eezOn: v })} />
        <p className="text-[10px] leading-relaxed text-slate-500">
          距離は海岸（ON の水塊に接する領土の画素）からの大円距離です。波面は ON の水塊の中だけを進むので、地峡を越えて別の海や OFF
          の湖には入りません。等距離の境界がそのまま中間線になります。
        </p>
        <div className="border-t border-slate-800 pt-1.5">
          <Check
            label="小島（岩）の EEZ を除外（UNCLOS 第 121 条 3 項）"
            checked={s.rockOn}
            onChange={(v) => set({ rockOn: v })}
            hint="しきい値未満の陸塊（島全体の面積）は領海だけを持ち、EEZ のシードにしません。"
          />
          <div className={`ml-5 mt-1 flex items-center gap-1.5 ${s.rockOn ? '' : 'opacity-40'}`}>
            <span className="text-slate-400">しきい値</span>
            <NumberField value={s.rockThreshold} onCommit={(v) => set({ rockThreshold: Math.max(0, v) })} className="w-20" />
            <select
              value={s.rockUnit}
              onChange={(e) => set({ rockUnit: e.target.value as 'km2' | 'px' })}
              className="rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-slate-200"
            >
              <option value="km2">km² 未満</option>
              <option value="px">px 未満</option>
            </select>
            {s.rockOn && result?.status === 'ready' && <span className="text-slate-500">→ {fmtInt(result.rockIslands ?? 0)} 島</span>}
          </div>
        </div>
      </div>
    </Section>
  );
}

function BodiesSection() {
  const [s, set] = useSettings();
  const water = useAppStore((st) => st.water);
  const target = useAppStore((st) => st.target)!;
  const waterMeta = useAppStore((st) => st.waterMeta);
  const radiusKm = useAppStore((st) => st.settings.radiusKm);
  const bodiesSet = useMaritimeStore((st) => st.bodies);
  const coasts = useMaritimeStore((st) => st.coasts);
  const pick = useMaritimeStore((st) => st.pick);
  const setPick = useMaritimeStore((st) => st.setPick);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(BODY_PAGE);
  const fresh = water && water.targetId === target.id ? water : null;
  const R2 = radiusKm * radiusKm;
  const list = useMemo(() => {
    if (!fresh || fresh.status !== 'ready') return [];
    const q = query.trim().toLowerCase();
    return fresh.bodies.filter((b) => {
      if (b.areaUnit * R2 < s.minAreaKm2 && !bodySettingOf(b, bodiesSet).on) return false;
      return !q || waterNameOf(b, waterMeta).toLowerCase().includes(q);
    });
  }, [fresh, query, s.minAreaKm2, R2, bodiesSet, waterMeta]);
  const onCount = fresh?.status === 'ready' ? fresh.bodies.filter((b) => bodySettingOf(b, bodiesSet).on).length : 0;
  const coastsFresh = coasts && fresh && coasts.waterVersion === fresh.version ? coasts.counts : null;

  return (
    <Section
      title="対象水塊"
      right={
        fresh?.status === 'ready' ? (
          <span className="text-[11px] text-slate-500">
            ON {onCount} / {fresh.bodies.length}
          </span>
        ) : null
      }
    >
      {!fresh && (
        <button
          type="button"
          className="rounded bg-slate-700 px-2 py-1 text-slate-100 hover:bg-slate-600"
          onClick={() => void ensureWater()}
        >
          水域を判定する
        </button>
      )}
      {fresh?.status === 'labeling' && <p className="text-sky-300">連結した水域を判定中…</p>}
      {fresh?.status === 'error' && <p className="text-red-300">水域を判定できませんでした: {fresh.error}</p>}
      {fresh?.status === 'ready' && fresh.bodies.length === 0 && (
        <p className="text-slate-500">「海」「湖」の役割の色がないため、水塊はありません（面積・パレットタブで役割を設定してください）。</p>
      )}
      {fresh?.status === 'ready' && fresh.bodies.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <SmallButton active={pick} onClick={() => setPick(!pick)} title="地図で海・湖をクリックすると、その水塊を ON/OFF します">
              {pick ? '地図から選択中（クリックで ON/OFF）' : '地図から水塊を選択'}
            </SmallButton>
            <span className="flex items-center gap-1">
              <SmallButton
                onClick={() => {
                  const n = bulkEnableLakes(s.bulkLakeKm2);
                  useAppStore.getState().toast('info', n > 0 ? `内陸湖 ${n} 件を ON にしました` : '条件に合う OFF の内陸湖はありません');
                }}
              >
                面積
              </SmallButton>
              <NumberField value={s.bulkLakeKm2} onCommit={(v) => set({ bulkLakeKm2: Math.max(0, v) })} className="w-20" />
              <span className="text-slate-400">km² 以上の内陸湖を一括 ON</span>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="名前で検索"
              className="w-28 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-slate-100"
            />
            <label className="flex items-center gap-1 text-slate-400" title="これより小さい水塊を一覧から隠します（ON のものは常に表示）">
              最小
              <NumberField value={s.minAreaKm2} onCommit={(v) => set({ minAreaKm2: Math.max(0, v) })} className="w-20" />
              km²
            </label>
            <span className="ml-auto text-slate-500">
              {list.length.toLocaleString()} / {fresh.bodies.length.toLocaleString()}
            </span>
          </div>
          <div className="max-h-72 overflow-y-auto rounded border border-slate-800" data-testid="maritime-bodies">
            {list.slice(0, limit).map((b) => (
              <BodyRow key={b.seedKey} body={b} km2={b.areaUnit * R2} coasts={coastsFresh ? coastsFresh[b.id] : null} />
            ))}
            {list.length > limit && (
              <button
                type="button"
                className="w-full py-1.5 text-[11px] text-sky-300 hover:bg-slate-800"
                onClick={() => setLimit((l) => l + BODY_PAGE)}
              >
                さらに表示（残り {(list.length - limit).toLocaleString()}）
              </button>
            )}
          </div>
          <p className="text-[10px] leading-relaxed text-slate-500">
            既定では最大の外洋だけを対象にします。「全面中間線」は距離の上限なしで水塊全体を沿岸国の等距離線で分けます（内海・湖向け）。
          </p>
        </div>
      )}
    </Section>
  );
}

function BodyRow({ body, km2, coasts }: { body: WaterBodyInfo; km2: number; coasts: number | null }) {
  const waterMeta = useAppStore((st) => st.waterMeta);
  const updateWaterMeta = useAppStore((st) => st.updateWaterMeta);
  const bodiesSet = useMaritimeStore((st) => st.bodies);
  const bs = bodySettingOf(body, bodiesSet);
  const name = waterMeta[body.seedKey]?.name ?? '';
  return (
    <div className={`flex items-center gap-1.5 border-b border-slate-800/70 px-2 py-1 ${bs.on ? 'bg-sky-950/40' : ''}`}>
      <input type="checkbox" checked={bs.on} onChange={(e) => setBodySetting(body, { on: e.target.checked })} aria-label="対象にする" />
      <Swatch color={keyToHex(body.colors[0] ?? 0)} />
      <span className="min-w-0 flex-1">
        <input
          key={`${body.seedKey}:${name}`}
          defaultValue={name}
          placeholder={waterNameOf(body, waterMeta)}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v !== name) updateWaterMeta(body.seedKey, { name: v });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          className="block w-full truncate rounded border border-transparent bg-transparent px-0.5 text-slate-100 placeholder:text-slate-400 hover:border-slate-700 focus:border-sky-500 focus:outline-none"
          title="名前（海岸線タブの水域名と共通）"
        />
        <span className="block font-mono text-[10px] text-slate-500">
          {fmtKm2(km2)} km²・沿岸国 {coasts ?? '–'}
        </span>
      </span>
      <select
        value={bs.mode}
        disabled={!bs.on}
        onChange={(e) => setBodySetting(body, { mode: e.target.value as 'standard' | 'median' })}
        className="rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-[11px] text-slate-200 disabled:opacity-40"
        title="標準（距離指定）/ 全面中間線分割"
      >
        <option value="standard">標準（距離指定）</option>
        <option value="median">全面中間線分割</option>
      </select>
    </div>
  );
}

function DisplaySection() {
  const [s, set] = useSettings();
  const selectedKey = useAppStore((st) => st.selectedKey);
  const palette = useAppStore((st) => st.palette);
  const selName = selectedKey !== null ? palette[keyToHex(selectedKey)]?.name || keyToHex(selectedKey) : null;
  const sample = selectedKey !== null ? keyToHex(selectedKey) : '#3b82f6';
  const legend = (alpha: number) => `color-mix(in srgb, ${sample} ${Math.round(alpha * s.opacity * 100)}%, transparent)`;
  return (
    <Section title="表示">
      <div className="space-y-1.5">
        <div className="grid grid-cols-2 gap-x-3 gap-y-1">
          <LegendCheck label="領海" color={legend(0.62)} checked={s.showTerritorial} onChange={(v) => set({ showTerritorial: v })} />
          <LegendCheck label="接続水域" color={legend(0.42)} checked={s.showContiguous} onChange={(v) => set({ showContiguous: v })} />
          <LegendCheck label="EEZ" color={legend(0.26)} checked={s.showEez} onChange={(v) => set({ showEez: v })} />
          <LegendCheck label="中間線" line checked={s.showMedian} onChange={(v) => set({ showMedian: v })} />
        </div>
        <div className="grid grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-2">
          <span className="text-slate-400">不透明度</span>
          <input type="range" min={0.1} max={1} step={0.05} value={s.opacity} onChange={(e) => set({ opacity: Number(e.target.value) })} />
          <span className="w-10 text-right font-mono text-slate-300">{Math.round(s.opacity * 100)}%</span>
        </div>
        <Check
          label={selName ? `選択中の「${selName}」の海域だけを表示` : '選択中の国の海域だけを表示'}
          checked={s.onlySelected}
          onChange={(v) => set({ onlySelected: v })}
          hint={s.onlySelected && selectedKey === null ? '国を選択すると、その国の海域だけを強調します。' : undefined}
        />
      </div>
    </Section>
  );
}

function LegendCheck({
  label,
  color,
  line,
  checked,
  onChange,
}: {
  label: string;
  color?: string;
  line?: boolean;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-1.5 text-slate-200">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {line ? (
        <span className="inline-block h-[3px] w-4 rounded bg-slate-200" />
      ) : (
        <span className="inline-block h-3 w-4 rounded-sm border border-slate-500" style={{ background: color }} />
      )}
      {label}
    </label>
  );
}

const SORT_LABELS: [MaritimeSortKey, string][] = [
  ['name', '国・地域'],
  ['land', '陸地'],
  ['territorial', '領海'],
  ['contiguous', '接続'],
  ['eez', 'EEZ'],
  ['total', '陸＋海'],
  ['share', 'シェア'],
];

function TableSection() {
  const [s, set] = useSettings();
  const result = useMaritimeStore((st) => st.result);
  const target = useAppStore((st) => st.target);
  const palette = useAppStore((st) => st.palette);
  const radiusKm = useAppStore((st) => st.settings.radiusKm);
  const selectedKey = useAppStore((st) => st.selectedKey);
  const [sortKey, setSortKey] = useState<MaritimeSortKey>('eez');
  const [desc, setDesc] = useState(true);
  // 結果・名前・半径が変わったら作り直す
  const rows = useMemo(() => maritimeRows(), [result, target, palette, radiusKm]); // eslint-disable-line react-hooks/exhaustive-deps
  const sorted = useMemo(
    () => sortMaritimeRows(rows, sortKey, desc, s.eezIncludesTerritorial),
    [rows, sortKey, desc, s.eezIncludesTerritorial],
  );
  if (!result || result.totalArea === undefined) return null;
  const contiguousOn = result.contiguousOn ?? s.contiguousOn;
  const r2 = radiusKm * radiusKm;
  const total = result.totalArea * r2;
  const high = (result.highSeasArea ?? 0) * r2;
  const cols = SORT_LABELS.filter(([k]) => k !== 'contiguous' || contiguousOn);
  const head = (k: MaritimeSortKey, label: string) => (
    <th key={k} className={`px-1.5 py-1 font-medium ${k === 'name' ? 'text-left' : 'text-right'}`}>
      <button
        type="button"
        className={`whitespace-nowrap hover:text-slate-100 ${sortKey === k ? 'text-sky-300' : ''}`}
        onClick={() => {
          if (sortKey === k) setDesc(!desc);
          else {
            setSortKey(k);
            setDesc(k !== 'name');
          }
        }}
      >
        {label}
        {sortKey === k ? (desc ? ' ▼' : ' ▲') : ''}
      </button>
    </th>
  );
  const km = (v: number) => fmtKm2(v);
  return (
    <Section
      title="国別の海域面積（km²）"
      right={
        <span className="flex gap-1">
          <SmallButton onClick={() => void copyMaritimeTable('csv', sortKey, desc)}>CSV</SmallButton>
          <SmallButton onClick={() => void copyMaritimeTable('markdown', sortKey, desc)}>Markdown</SmallButton>
        </span>
      }
    >
      <div className="space-y-1.5">
        <Check label="EEZ に領海を含める" checked={s.eezIncludesTerritorial} onChange={(v) => set({ eezIncludesTerritorial: v })} />
        <div
          className="grid grid-cols-2 gap-1 rounded border border-slate-800 bg-slate-900/60 p-1.5 font-mono text-[11px]"
          data-testid="maritime-summary"
        >
          <span className="text-slate-400">対象水塊の合計</span>
          <span className="text-right text-slate-100">{km(total)}</span>
          <span className="text-slate-400">公海（どの国にも属さない）</span>
          <span className="text-right text-slate-100">
            {km(high)}（{fmtPct(total > 0 ? (high / total) * 100 : 0)}%）
          </span>
        </div>
        {sorted.length === 0 ? (
          <p className="text-slate-500">海域を持つ国はありません（対象水塊に接する「領土」の色がありません）。</p>
        ) : (
          <div className="max-h-80 overflow-auto rounded border border-slate-800">
            <table className="w-full border-collapse text-[11px]" data-testid="maritime-table">
              <thead className="sticky top-0 bg-slate-900 text-slate-400">
                <tr>{cols.map(([k, l]) => head(k, l))}</tr>
              </thead>
              <tbody className="font-mono">
                {sorted.map((r) => (
                  <tr
                    key={r.owner}
                    onClick={() => r.key !== selectedKey && requestSelectColor(r.key)}
                    className={`cursor-pointer border-t border-slate-800/70 ${r.key === selectedKey ? 'bg-sky-950/60' : 'hover:bg-slate-800/60'}`}
                  >
                    <td className="max-w-[9rem] px-1.5 py-1 font-sans">
                      <span className="flex items-center gap-1">
                        <Swatch color={r.hex} />
                        <span className="truncate text-slate-100" title={r.name}>
                          {r.name}
                        </span>
                      </span>
                    </td>
                    <td className="px-1.5 text-right text-slate-300">{km(r.land)}</td>
                    <td className="px-1.5 text-right">{km(r.territorial)}</td>
                    {contiguousOn && <td className="px-1.5 text-right">{km(r.contiguous)}</td>}
                    <td className="px-1.5 text-right text-slate-100">{km(s.eezIncludesTerritorial ? r.eezIncl : r.eezExcl)}</td>
                    <td className="px-1.5 text-right">{km(r.total)}</td>
                    <td className="px-1.5 text-right">{fmtPct(r.share)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-[10px] leading-relaxed text-slate-500">
          面積は元解像度の水面画素ごとに厳密な A(y) で集計しています（領海 + 接続水域 + EEZ + 公海 =
          対象水塊の面積）。EEZ（領海除く）は接続水域を含みます。行をクリックすると国を選択します。
        </p>
      </div>
    </Section>
  );
}

function ExportSection() {
  const [s, set] = useSettings();
  const result = useMaritimeStore((st) => st.result);
  const target = useAppStore((st) => st.target)!;
  const out = useOutputProjection();
  const name = OUTPUT_PROJECTION_NAMES[out];
  const ready = result?.status === 'ready' || !!result?.layerId;
  return (
    <Section title="書き出し・設定">
      <div className="space-y-1.5">
        <ExportProjectionPicker name="maritime-export-proj" />
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            value={s.layerTarget}
            onChange={(e) => set({ layerTarget: e.target.value as 'native' | 'grid' })}
            className="rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-slate-200"
          >
            <option value="native">
              元画像と同じ大きさ（{target.width}×{target.height}）
            </option>
            <option value="grid">計算解像度（{result?.gridW ? `${result.gridW}×${result.gridH}` : '計算後に決まる'}）</option>
          </select>
          <SmallButton
            onClick={() => void exportMaritimePng()}
            title={
              out === 'equirect'
                ? '元の地図に重ねる用の透過 PNG（正距円筒）'
                : `いまの${name}の範囲を、選んだ大きさと同じ縮尺で描いた透過 PNG`
            }
          >
            {name}で透過レイヤー PNG
          </SmallButton>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <SmallButton
            onClick={() => {
              if (!s.visible) set({ visible: true });
              void exportMapPng();
            }}
            title="図法・書き出しタブのサイズと背景で、地図に領海・EEZ を合成して書き出します"
          >
            {name}で地図に合成して PNG
          </SmallButton>
        </div>
        {!ready && <p className="text-[10px] text-slate-500">書き出すと、必要なら先に計算します。</p>}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-800 pt-1.5">
          <SmallButton onClick={exportMaritimeSettings} title="距離・小島のしきい値・水塊ごとの ON/OFF とモードを JSON で保存">
            設定を JSON で保存
          </SmallButton>
          <SmallButton onClick={() => void importMaritimeSettings()}>JSON を読み込む</SmallButton>
        </div>
        <p className="text-[10px] text-slate-500">設定はブラウザにも自動で保存されます（waters.json の書き出しにも含まれます）。</p>
      </div>
    </Section>
  );
}
