import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { copyText, downloadText, timestamp } from '../../lib/browser';
import { keyToHex } from '../../lib/color';
import { fmtInt, fmtKm2, fmtPct } from '../../lib/format';
import type { TableFormat } from '../../lib/io/tableExport';
import type { LandMassStats } from '../../lib/land/landLabels';
import {
  buildLandView,
  DEFAULT_CONTINENT_MIN_KM2,
  filterLand,
  LAND_KIND_LABELS,
  LAND_MIN_AREA_OPTIONS,
  LAND_SORT_LABELS,
  landBreakdown,
  landName,
  landRankText,
  landRow,
  landTable,
  type LandKind,
  type LandKindFilter,
  type LandRow,
  type LandSort,
  type LandView,
} from '../../lib/land/landTable';
import { compareLandToRealWorld, formatRatio, type Comparison } from '../../lib/realWorld';
import { useAppStore } from '../../store/appStore';
import { roleOfKey, waterKindOf } from '../../store/boundaryActions';
import { ensureLand } from '../../store/landActions';
import { useLandStore } from '../../store/landStore';
import { fitPixelBox2d, fitSelectionInProjection } from '../../store/projectionActions';
import { clearSelectionNow, requestSelectLand, selectionPixelBox } from '../../store/selectionActions';
import { MenuLabel, Popover } from '../ui/Popover';

const PAGE = 100;
const ROW_GRID = 'grid grid-cols-[16px_minmax(0,1fr)_48px_88px_58px_30px] items-center gap-x-2 px-3';

const KIND_TEXT: Record<LandKind, string> = {
  continent: 'text-amber-300',
  island: 'text-lime-300',
  lakeIsland: 'text-emerald-300',
};

/** 色の表示名（名前があれば名前、なければ #RRGGBB） */
function colorNameOf(palette: Record<string, { name?: string }>, key: number): string {
  const hex = keyToHex(key);
  return palette[hex]?.name || hex;
}

/** いまの対象・役割・設定に合った陸塊の結果と、それに重ねた表示用の情報 */
function useLandData(): {
  stats: LandMassStats | null;
  view: LandView | null;
  status: 'none' | 'labeling' | 'ready' | 'error';
  error?: string;
} {
  const target = useAppStore((s) => s.target);
  const water = useAppStore((s) => s.water);
  const waterMeta = useAppStore((s) => s.waterMeta);
  const palette = useAppStore((s) => s.palette);
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const result = useLandStore((s) => s.result);
  const settings = useLandStore((s) => s.settings);
  const meta = useLandStore((s) => s.meta);
  const fresh =
    target &&
    result &&
    result.status === 'ready' &&
    result.stats &&
    result.targetId === target.id &&
    result.includeExcluded === settings.includeExcluded &&
    water?.status === 'ready' &&
    water.version === result.waterVersion
      ? result.stats
      : null;
  const view = useMemo(() => {
    if (!fresh || !target || !water || water.status !== 'ready') return null;
    return buildLandView(fresh, {
      width: target.width,
      height: target.height,
      meta,
      radiusKm,
      continentMinKm2: settings.continentMinKm2,
      // 湖・内水面以外（外洋）の水塊に接していれば湖中島ではない
      isSeaBody: (id) => {
        const b = water.bodies[id];
        return !b || waterKindOf(b, waterMeta) !== 'lake';
      },
      // 構成国の数には未所属地（除外）を数えない
      isCountryKey: (key) => roleOfKey(key) === 'land',
    });
    // palette：役割の変更で構成国の数が変わる
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh, target, water, waterMeta, meta, radiusKm, settings.continentMinKm2, palette]);
  if (!target) return { stats: null, view: null, status: 'none' };
  if (result?.status === 'error' && result.targetId === target.id) return { stats: null, view: null, status: 'error', error: result.error };
  if (!fresh || !view) return { stats: null, view: null, status: 'labeling' };
  return { stats: fresh, view, status: 'ready' };
}

/**
 * 面積タブの「大陸・島」：国境をまたいで連続した陸地（陸塊）ごとの面積ランキング。
 * 行や地図の陸地をクリックすると、その陸塊全体を選択（固定）して蛍光ハイライトする。
 */
export function LandAreaPanel() {
  const target = useAppStore((s) => s.target);
  const palette = useAppStore((s) => s.palette);
  const selectedLandId = useAppStore((s) => s.selectedLandId);
  const settings = useLandStore((s) => s.settings);
  const { stats, view, status, error } = useLandData();
  const [query, setQuery] = useState('');
  const [minKm2, setMinKm2] = useState(0);
  const [kind, setKind] = useState<LandKindFilter>('all');
  const [sort, setSort] = useState<LandSort>('areaDesc');
  const [limit, setLimit] = useState(PAGE);
  const listRef = useRef<HTMLDivElement>(null);

  // 開いたとき・役割や設定が変わったときに陸塊を判定する（Worker が保持するラベリングを再利用）
  useEffect(() => {
    if (target) void ensureLand();
  }, [target, palette, settings.includeExcluded]);

  const colorName = useMemo(() => (key: number) => colorNameOf(palette, key), [palette]);
  const visible = useMemo(
    () => (view && stats ? filterLand(view, stats, { query, minKm2, kind, sort, keepId: selectedLandId, colorName }) : []),
    [view, stats, query, minKm2, kind, sort, selectedLandId, colorName],
  );
  // 条件を変えたら先頭のページに戻す
  useEffect(() => setLimit(PAGE), [query, minKm2, kind, sort]);

  // 地図で陸塊を選んだら、その行が見えるようにスクロールする
  useEffect(() => {
    if (selectedLandId === null) return;
    const idx = visible.indexOf(selectedLandId);
    if (idx >= limit) setLimit(idx + PAGE);
    const t = setTimeout(() => {
      listRef.current
        ?.querySelector<HTMLElement>(`[data-land-id="${selectedLandId}"]`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 30);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLandId]);

  if (!target) {
    return (
      <div className="p-6 text-sm leading-relaxed text-slate-400">
        計測対象レイヤーを読み込むと、国境をまたいで連続した陸地（大陸・島）ごとの面積をここに表示します。
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="land-area-panel">
      <LandSettingsBar />
      {status === 'error' && (
        <div className="space-y-2 p-4 text-xs text-red-300">
          <div>大陸・島を判定できませんでした: {error}</div>
          <button
            type="button"
            className="rounded bg-slate-700 px-2 py-1 text-slate-100 hover:bg-slate-600"
            onClick={() => {
              useLandStore.getState().setResult(null);
              void ensureLand();
            }}
          >
            もう一度判定する
          </button>
        </div>
      )}
      {status === 'labeling' && <div className="p-4 text-xs text-slate-400">大陸・島（連続した陸地）を判定中…</div>}
      {status === 'ready' && view && stats && view.count === 0 && (
        <div className="p-4 text-xs leading-relaxed text-slate-400">
          陸地がありません。「国・領土」の一覧で、国・管区の色の役割を「領土」にすると、連続した陸地ごとの面積を表示します。
        </div>
      )}
      {status === 'ready' && view && stats && view.count > 0 && (
        <>
          <LandSummary view={view} />
          <div className="space-y-2 border-b border-slate-800 px-3 py-2">
            <div className="flex gap-2">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="陸塊名・構成国名・#番号で検索"
                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 outline-none focus:border-sky-500"
                aria-label="大陸・島を検索"
                data-testid="land-search"
              />
              <LandExportMenu view={view} stats={stats} ids={visible} colorName={colorName} />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as LandKindFilter)}
                className="rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-slate-200"
                aria-label="種別"
                data-testid="land-kind-filter"
              >
                <option value="all">すべて</option>
                <option value="continent">大陸</option>
                <option value="island">島</option>
                <option value="lakeIsland">湖中島</option>
              </select>
              <select
                value={minKm2}
                onChange={(e) => setMinKm2(Number(e.target.value))}
                className="rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-slate-200"
                aria-label="面積の下限"
                data-testid="land-min-area"
              >
                {LAND_MIN_AREA_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as LandSort)}
                className="rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-slate-200"
                aria-label="並べ替え"
                data-testid="land-sort"
              >
                {(Object.keys(LAND_SORT_LABELS) as LandSort[]).map((k) => (
                  <option key={k} value={k}>
                    {LAND_SORT_LABELS[k]}
                  </option>
                ))}
              </select>
              <span className="ml-auto text-slate-500">
                {visible.length.toLocaleString()} / {view.count.toLocaleString()} 陸塊
              </span>
            </div>
          </div>

          <div className={`${ROW_GRID} shrink-0 border-b border-slate-800 bg-slate-900 py-1.5 text-[11px] leading-tight text-slate-500`}>
            <span />
            <span>名前・順位</span>
            <span className="text-center">種別</span>
            <span className="text-right">
              <span className="block">面積 km²</span>
              <span className="block">ピクセル</span>
            </span>
            <span className="text-right">
              <span className="block" title="すべての陸塊（有効な陸地）の合計に対する割合">
                全陸地%
              </span>
              <span className="block" title="世界全体（4πR²）に対する割合">
                世界%
              </span>
            </span>
            <span className="text-right" title="構成国・管区（領土の色）の数">
              国数
            </span>
          </div>

          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto" data-testid="land-list">
            {visible.slice(0, limit).map((i) => {
              const row = landRow(view, stats, i);
              return i === selectedLandId ? (
                <div key={i} className="border-y border-sky-500/50 bg-sky-950/40">
                  <LandRowView row={row} selected />
                  <LandDetail row={row} view={view} stats={stats} colorName={colorName} />
                </div>
              ) : (
                <LandRowView key={i} row={row} selected={false} />
              );
            })}
            {visible.length > limit && (
              <button
                type="button"
                className="w-full py-2 text-xs text-sky-300 hover:bg-slate-800"
                onClick={() => setLimit((l) => l + PAGE)}
                data-testid="land-more"
              >
                さらに表示（残り {(visible.length - limit).toLocaleString()} 陸塊）
              </button>
            )}
            {visible.length === 0 && <div className="p-4 text-center text-xs text-slate-500">該当する大陸・島がありません</div>}
          </div>
        </>
      )}
    </div>
  );
}

/** 「未所属地も陸塊に含める」と大陸の面積閾値 */
function LandSettingsBar() {
  const settings = useLandStore((s) => s.settings);
  const update = useLandStore((s) => s.updateSettings);
  const ms = useLandStore((s) => (s.result?.status === 'ready' ? s.result.ms : undefined));
  const [thr, setThr] = useState(String(settings.continentMinKm2));
  useEffect(() => setThr(String(settings.continentMinKm2)), [settings.continentMinKm2]);
  const commit = () => {
    const v = Number(thr.replace(/[,\s]/g, ''));
    if (Number.isFinite(v) && v > 0) update({ continentMinKm2: v });
    else setThr(String(settings.continentMinKm2));
  };
  return (
    <div className="space-y-1 border-b border-slate-800 px-3 py-2 text-xs">
      <label
        className="flex items-center gap-2 text-slate-300"
        title="役割が「除外（未所属地）」の色も陸地としてつなげます。領海・EEZ の小島（岩）判定にも同じ設定が使われます。"
      >
        <input
          type="checkbox"
          checked={settings.includeExcluded}
          onChange={(e) => update({ includeExcluded: e.target.checked })}
          data-testid="land-include-excluded"
        />
        excluded（未所属地）も陸塊に含める
      </label>
      <div className="flex flex-wrap items-center gap-1.5 text-slate-400">
        <span>大陸とみなす面積</span>
        <input
          value={thr}
          onChange={(e) => setThr(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
          inputMode="numeric"
          className="w-28 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-right font-mono text-slate-100 outline-none focus:border-sky-500"
          aria-label="大陸とみなす面積（km²）"
          data-testid="land-continent-threshold"
        />
        <span>km² 以上</span>
        {settings.continentMinKm2 !== DEFAULT_CONTINENT_MIN_KM2 && (
          <button
            type="button"
            className="rounded px-1 text-[11px] text-sky-300 hover:bg-slate-800"
            onClick={() => update({ continentMinKm2: DEFAULT_CONTINENT_MIN_KM2 })}
          >
            既定に戻す
          </button>
        )}
        {ms !== undefined && <span className="ml-auto text-[10px] text-slate-600">判定 {Math.round(ms)} ms</span>}
      </div>
    </div>
  );
}

function LandSummary({ view }: { view: LandView }) {
  const t = view.totals;
  return (
    <div className="border-b border-slate-800 px-3 py-2 text-xs" data-testid="land-summary">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt className="text-slate-500">陸塊の数</dt>
        <dd className="text-right font-mono text-slate-200">
          {fmtInt(t.count)}
          <span className="ml-1 text-[11px] text-slate-400">
            （大陸 {fmtInt(t.continents)} / 島 {fmtInt(t.islands)} / 湖中島 {fmtInt(t.lakeIslands)}）
          </span>
        </dd>
        <dt className="text-slate-500">最大の陸塊</dt>
        <dd className="truncate text-right text-slate-200">
          {t.largestId >= 0 && (
            <>
              {landName(view, t.largestId)} <span className="font-mono text-amber-300">{fmtKm2(view.areaKm2[t.largestId])} km²</span>
            </>
          )}
        </dd>
        <dt className="text-slate-500">島の合計面積</dt>
        <dd className="text-right font-mono text-lime-300">
          {fmtKm2(t.islandKm2)} km²
          <span className="ml-1 text-[11px] text-slate-500">（湖中島を含む）</span>
        </dd>
        <dt className="text-slate-500">全陸地 合計</dt>
        <dd className="text-right font-mono text-slate-200">
          {fmtKm2(t.landKm2)} km²（世界の {fmtPct((t.landKm2 / t.worldKm2) * 100)}%）
        </dd>
      </dl>
    </div>
  );
}

const LandRowView = memo(function LandRowView({ row, selected }: { row: LandRow; selected: boolean }) {
  return (
    <div
      data-land-id={row.id}
      // 選択固定：選択中の行のクリックでは解除しない。ほかを選択中なら切り替えない（解除は「解除 ×」）。ホバーでは何もしない
      onClick={() => !selected && requestSelectLand(row.id)}
      className={`${ROW_GRID} cursor-pointer py-1 text-xs ${selected ? '' : 'border-b border-slate-800/70 hover:bg-slate-800/70'}`}
    >
      <span
        className="h-4 w-4 rounded-sm border border-white/20"
        style={{ background: row.mainKey >= 0 ? keyToHex(row.mainKey) : '#64748b' }}
      />
      <span className="min-w-0">
        <span className={`block truncate ${row.named ? 'text-slate-100' : 'text-slate-400'}`}>{row.name}</span>
        <span className="block font-mono text-[10px] text-slate-500">
          {row.id + 1} 位 · {LAND_KIND_LABELS[row.kind]} {row.rankInKind} 位
        </span>
      </span>
      <span className={`text-center text-[11px] ${KIND_TEXT[row.kind]}`}>{LAND_KIND_LABELS[row.kind]}</span>
      <span className="text-right">
        <span className="block font-mono text-slate-100">{fmtKm2(row.areaKm2)}</span>
        <span className="block font-mono text-[10px] text-slate-500">{fmtInt(row.pixelCount)} px</span>
      </span>
      <span className="text-right font-mono">
        <span className="block text-slate-300">{fmtPct(row.landPct)}</span>
        <span className="block text-[10px] text-slate-500">{fmtPct(row.worldPct)}</span>
      </span>
      <span className="text-right font-mono text-slate-300">{row.countryCount}</span>
    </div>
  );
});

const BREAKDOWN_MAX = 30;

function LandDetail({
  row,
  view,
  stats,
  colorName,
}: {
  row: LandRow;
  view: LandView;
  stats: LandMassStats;
  colorName: (key: number) => string;
}) {
  const meta = useLandStore((s) => s.meta[row.seedKey]);
  const updateMeta = useLandStore((s) => s.updateMeta);
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const cmp = useMemo(() => compareLandToRealWorld(row.areaKm2, 3), [row.areaKm2]);
  const parts = useMemo(() => landBreakdown(stats, row.id, radiusKm), [stats, row.id, radiusKm]);
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? parts : parts.slice(0, BREAKDOWN_MAX);
  return (
    <div className="space-y-2 px-3 pb-3 pt-1 text-xs" data-testid="land-detail">
      <div className="flex items-center gap-2">
        <input
          value={meta?.name ?? ''}
          placeholder={row.named ? '' : row.name}
          onChange={(e) => updateMeta(row.seedKey, { name: e.target.value })}
          className="min-w-0 flex-1 rounded border border-slate-600 bg-slate-800 px-2 py-1 text-slate-100 outline-none focus:border-sky-500"
          aria-label="大陸・島の名前"
          data-testid="land-name-input"
        />
        <select
          value={meta?.kind ?? ''}
          onChange={(e) => updateMeta(row.seedKey, { kind: (e.target.value || undefined) as LandKind | undefined })}
          className="rounded border border-slate-600 bg-slate-800 px-1 py-1 text-slate-100"
          aria-label="大陸・島の種別"
          title="自動：湖・内水面にだけ接していれば湖中島、それ以外は面積の閾値で大陸／島"
          data-testid="land-kind-select"
        >
          <option value="">自動（{LAND_KIND_LABELS[row.autoKind]}）</option>
          <option value="continent">大陸</option>
          <option value="island">島</option>
          <option value="lakeIsland">湖中島</option>
        </select>
      </div>
      <textarea
        value={meta?.note ?? ''}
        onChange={(e) => updateMeta(row.seedKey, { note: e.target.value })}
        placeholder="メモ"
        rows={2}
        className="w-full resize-y rounded border border-slate-600 bg-slate-800 px-2 py-1 text-slate-100 outline-none focus:border-sky-500"
        aria-label="大陸・島のメモ"
        data-testid="land-note-input"
      />
      <div className="font-semibold text-amber-200" data-testid="land-rank">
        {landRankText(view, row.id)}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt className="text-slate-500">面積</dt>
        <dd className="font-mono text-slate-100">{fmtKm2(row.areaKm2)} km²</dd>
        <dt className="text-slate-500">ピクセル数</dt>
        <dd className="font-mono text-slate-200">{fmtInt(row.pixelCount)} px</dd>
        <dt className="text-slate-500">全陸地比</dt>
        <dd className="font-mono text-slate-200">{fmtPct(row.landPct)}%</dd>
        <dt className="text-slate-500">世界全体比</dt>
        <dd className="font-mono text-slate-200">{fmtPct(row.worldPct)}%</dd>
        <dt className="text-slate-500">構成国数</dt>
        <dd className="font-mono text-slate-200">{row.countryCount}</dd>
      </dl>

      <div className="rounded bg-slate-900/70 p-2 text-[11px]" data-testid="land-compare">
        <div className="mb-1 text-[10px] text-slate-500">実在の大陸・島とのサイズ比較（面積の近い順）</div>
        <CompareList items={cmp.lands} />
        <div className="mt-1.5 space-y-0.5">
          <div className="font-semibold text-emerald-300">{formatRatio(cmp.honshu)}</div>
          <div className="text-slate-300">{formatRatio(cmp.australia)}</div>
        </div>
        <p className="mt-1 text-[10px] text-slate-500">実在の面積は概数です（目安）。惑星半径の設定が面積に反映されます。</p>
      </div>

      <div data-testid="land-breakdown">
        <div className="mb-1 text-[10px] text-slate-500">構成（国・管区の色ごとの面積とシェア）</div>
        <ul className="space-y-0.5">
          {shown.map((p) => (
            <li key={p.key} className="grid grid-cols-[14px_minmax(0,1fr)_auto_48px] items-center gap-x-2">
              <span className="h-3 w-3 rounded-sm border border-white/20" style={{ background: keyToHex(p.key) }} />
              <span className="truncate text-slate-200" title={keyToHex(p.key)}>
                {colorName(p.key)}
                {roleOfKey(p.key) === 'excluded' && <span className="ml-1 text-[10px] text-slate-500">（未所属地）</span>}
              </span>
              <span className="font-mono text-slate-400">{fmtKm2(p.areaKm2)} km²</span>
              <span className="text-right font-mono text-slate-200">{fmtPct(p.sharePct)}%</span>
            </li>
          ))}
        </ul>
        {parts.length > BREAKDOWN_MAX && (
          <button type="button" className="mt-1 text-[11px] text-sky-300 hover:underline" onClick={() => setShowAll((v) => !v)}>
            {showAll ? '上位だけ表示' : `すべて表示（ほか ${parts.length - BREAKDOWN_MAX} 件）`}
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded bg-sky-700 px-2 py-1 font-medium text-white hover:bg-sky-600"
          onClick={() => fitSelectionInProjection({ switchView: true })}
          data-testid="land-show-projection"
        >
          図法ビューで見る
        </button>
        <button
          type="button"
          className="rounded bg-slate-700 px-2 py-1 text-slate-100 hover:bg-slate-600"
          onClick={() => {
            const box = selectionPixelBox();
            if (box) fitPixelBox2d(box);
          }}
        >
          2D 地図でズーム
        </button>
        <button
          type="button"
          className="rounded bg-violet-700 px-2 py-1 font-medium text-white hover:bg-violet-600"
          title="図法タブの「等倍切り出し」を開き、この陸塊の外接矩形（＋余白）を範囲にする"
          onClick={() => {
            const st = useAppStore.getState();
            st.updateExportOptions({ mode: 'native', native: { ...st.exportOptions.native, range: 'selection' } });
            st.setTab('projection');
          }}
        >
          等倍切り出し
        </button>
        <button
          type="button"
          className="rounded px-2 py-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          onClick={() => clearSelectionNow()}
        >
          解除 ×
        </button>
      </div>
    </div>
  );
}

function CompareList({ items }: { items: Comparison[] }) {
  return (
    <ul className="space-y-0.5 text-slate-300">
      {items.map((c) => (
        <li key={c.name} className="flex justify-between gap-2">
          <span>{formatRatio(c)}</span>
          <span className="shrink-0 font-mono text-slate-500">{fmtKm2(c.areaKm2)} km²</span>
        </li>
      ))}
    </ul>
  );
}

function LandExportMenu({
  view,
  stats,
  ids,
  colorName,
}: {
  view: LandView;
  stats: LandMassStats;
  ids: number[];
  colorName: (key: number) => string;
}) {
  const toast = useAppStore((s) => s.toast);
  const formats: { f: TableFormat; label: string; ext: string; mime: string }[] = [
    { f: 'csv', label: 'CSV', ext: 'csv', mime: 'text/csv' },
    { f: 'tsv', label: 'TSV（スプレッドシート貼付用）', ext: 'tsv', mime: 'text/tab-separated-values' },
    { f: 'markdown', label: 'Markdown テーブル', ext: 'md', mime: 'text/markdown' },
  ];
  const text = (f: TableFormat) =>
    landTable(
      ids.map((i) => landRow(view, stats, i)),
      f,
      colorName,
    );
  return (
    <Popover
      label="書き出し"
      align="right"
      buttonClassName="flex items-center gap-1 rounded bg-slate-700 px-2 py-1 text-xs text-slate-100 hover:bg-slate-600"
    >
      {(close) => (
        <div className="w-72 p-1 text-sm" data-testid="land-export-menu">
          <MenuLabel>いま表示している大陸・島（{ids.length.toLocaleString()} 件）を、いまの並び順で</MenuLabel>
          {formats.map(({ f, label, ext, mime }) => (
            <div key={f} className="flex items-center justify-between gap-2 rounded px-3 py-1.5 hover:bg-slate-800">
              <span className="text-slate-200">{label}</span>
              <span className="flex gap-1">
                <button
                  type="button"
                  className="rounded bg-slate-700 px-2 py-0.5 text-xs hover:bg-sky-700"
                  data-testid={`land-copy-${f}`}
                  onClick={async () => {
                    try {
                      await copyText(text(f));
                      toast('success', `大陸・島の ${label} をクリップボードにコピーしました`);
                    } catch (e) {
                      toast('error', (e as Error).message);
                    }
                    close();
                  }}
                >
                  コピー
                </button>
                <button
                  type="button"
                  className="rounded bg-slate-700 px-2 py-0.5 text-xs hover:bg-sky-700"
                  onClick={() => {
                    downloadText(`land-masses-${timestamp()}.${ext}`, text(f), mime, f === 'csv');
                    close();
                  }}
                >
                  保存
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
    </Popover>
  );
}
