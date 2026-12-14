import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { statCentroid, summarize, type AreaSummary, type ColorRow } from '../../lib/analysis/summary';
import { copyText, downloadText, timestamp } from '../../lib/browser';
import { keyToHex, keyToRgb } from '../../lib/color';
import { formatLatLon } from '../../lib/geo/format';
import { fmtInt, fmtKm2, fmtPct } from '../../lib/format';
import { formatTable, type TableFormat } from '../../lib/io/tableExport';
import { COLOR_ROLES, ROLE_HINTS, ROLE_LABELS, ROLE_SHORT, type ColorRole } from '../../lib/model';
import { useAppStore, type AreaView } from '../../store/appStore';
import { showInProjection } from '../../store/projectionActions';
import { clearSelectionNow, requestSelectColor } from '../../store/selectionActions';
import { MenuLabel, Popover } from '../ui/Popover';
import { RealWorldCompare } from './ShapeTools';
import { LandAreaPanel } from './LandAreaPanel';
import { WaterAreaPanel } from './WaterAreaPanel';

type FilterKind = 'all' | 'land' | 'nonland' | 'sea' | 'lake' | 'excludedRole' | 'tiny' | 'unnamed';
type SortKey = 'area' | 'count' | 'name' | 'category' | 'hex';

const PAGE = 400;
/** 色・名前 / 面積・px / 有効%・世界% / 役割 / 正しい形で見る */
const ROW_GRID = 'grid grid-cols-[16px_minmax(0,1fr)_88px_58px_46px_24px] items-center gap-x-2 px-3';

const ROLE_TEXT: Record<ColorRole, string> = {
  land: 'text-slate-200',
  sea: 'text-cyan-300',
  lake: 'text-emerald-300',
  excluded: 'text-slate-400',
};

function GlobeIcon() {
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
      <circle cx="8" cy="8" r="6.2" />
      <ellipse cx="8" cy="8" rx="2.6" ry="6.2" />
      <path d="M1.8 8h12.4M2.8 4.8h10.4M2.8 11.2h10.4" />
    </svg>
  );
}

/** 面積タブ：サブ切替「国・領土」（色ごと）／「大陸・島」（国境をまたいで連続した陸塊ごと）／「水域（海・湖）」（連結した水塊ごと） */
export function AreaPanel() {
  const areaView = useAppStore((s) => s.areaView);
  const setAreaView = useAppStore((s) => s.setAreaView);
  const views: { v: AreaView; label: string; title: string }[] = [
    { v: 'colors', label: '国・領土', title: '色（国・管区・海・湖の色）ごとの面積とパレット' },
    {
      v: 'land',
      label: '大陸・島',
      title: '国境をまたいで連続した陸地（大陸・島）ごとの面積ランキング。行や地図の陸地をクリックすると、その陸塊全体をハイライト',
    },
    {
      v: 'water',
      label: '水域（海・湖）',
      title: '連結した海・湖（水塊）ごとの面積。行や地図の水域をクリックすると、その水塊だけをハイライト',
    },
  ];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-slate-800 px-3 py-1.5">
        <div className="grid grid-cols-3 gap-0.5 rounded-md bg-slate-800 p-0.5 text-xs" role="tablist" aria-label="面積の表示">
          {views.map(({ v, label, title }) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={areaView === v}
              title={title}
              onClick={() => setAreaView(v)}
              className={`rounded px-2 py-1 ${areaView === v ? 'bg-sky-600 font-medium text-white' : 'text-slate-300 hover:bg-slate-700'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {areaView === 'water' ? <WaterAreaPanel /> : areaView === 'land' ? <LandAreaPanel /> : <ColorAreaPanel />}
      </div>
    </div>
  );
}

function ColorAreaPanel() {
  const target = useAppStore((s) => s.target);
  const palette = useAppStore((s) => s.palette);
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const selectedKey = useAppStore((s) => s.selectedKey);
  const focusRequest = useAppStore((s) => s.focusRequest);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterKind>('all');
  const [tinyMax, setTinyMax] = useState(10);
  const [sortKey, setSortKey] = useState<SortKey>('area');
  const [sortDir, setSortDir] = useState<1 | -1>(-1);
  const [limit, setLimit] = useState(PAGE);
  const listRef = useRef<HTMLDivElement>(null);

  const summary = useMemo(() => (target ? summarize(target.stats, palette, radiusKm) : null), [target, palette, radiusKm]);

  const sorted = useMemo(() => {
    if (!summary) return [];
    const rows = summary.rows.slice();
    const cmpStr = (a: string, b: string) => {
      if (!a && b) return 1; // 未設定は常に後ろ
      if (a && !b) return -1;
      return a.localeCompare(b, 'ja') * sortDir;
    };
    rows.sort((a, b) => {
      switch (sortKey) {
        case 'area':
          return (a.areaKm2 - b.areaKm2) * sortDir || a.key - b.key;
        case 'count':
          return (a.count - b.count) * sortDir || a.key - b.key;
        case 'name':
          return cmpStr(a.name, b.name) || b.areaKm2 - a.areaKm2;
        case 'category':
          return cmpStr(a.category, b.category) || b.areaKm2 - a.areaKm2;
        case 'hex':
          return (a.key - b.key) * sortDir;
      }
    });
    return rows;
  }, [summary, sortKey, sortDir]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sorted.filter((r) => {
      if (filter === 'land' && r.role !== 'land') return false;
      if (filter === 'nonland' && r.role === 'land') return false;
      if (filter === 'sea' && r.role !== 'sea') return false;
      if (filter === 'lake' && r.role !== 'lake') return false;
      if (filter === 'excludedRole' && r.role !== 'excluded') return false;
      if (filter === 'tiny' && r.count > tinyMax) return false;
      if (filter === 'unnamed' && r.name) return false;
      if (
        q &&
        !(
          r.hex.toLowerCase().includes(q) ||
          r.name.toLowerCase().includes(q) ||
          r.category.toLowerCase().includes(q) ||
          r.note.toLowerCase().includes(q)
        )
      )
        return false;
      return true;
    });
  }, [sorted, query, filter, tinyMax]);

  const tinyCount = useMemo(() => (summary ? summary.rows.filter((r) => r.count <= tinyMax).length : 0), [summary, tinyMax]);

  // 地図クリックで選択されたら：その行が見えるようフィルタを解除してスクロール＆フォーカス
  useEffect(() => {
    if (focusRequest === 0 || selectedKey === null) return;
    const idx = visible.findIndex((r) => r.key === selectedKey);
    if (idx < 0) {
      setQuery('');
      setFilter('all');
    } else if (idx >= limit) {
      setLimit(idx + PAGE);
    }
    // 描画後にスクロール＆フォーカス
    const t = setTimeout(() => {
      const el = listRef.current?.querySelector<HTMLElement>(`[data-key="${selectedKey}"]`);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      const input = listRef.current?.querySelector<HTMLInputElement>('[data-role="name-input"]');
      input?.focus({ preventScroll: true });
      input?.select();
    }, 30);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest]);

  if (!target || !summary) {
    return (
      <div className="p-6 text-sm leading-relaxed text-slate-400">
        計測対象レイヤー（ベースマップまたは透過管区マップ）を読み込むと、全出現色のピクセル数・球面面積・比率をここに表示します。
      </div>
    );
  }

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === 1 ? -1 : 1));
    else {
      setSortKey(key);
      setSortDir(key === 'area' || key === 'count' ? -1 : 1);
    }
  };
  const arrow = (key: SortKey) => (sortKey === key ? (sortDir === 1 ? ' ▲' : ' ▼') : '');

  return (
    <div className="flex h-full min-h-0 flex-col">
      <SummaryHeader summary={summary} tinyCount={tinyCount} tinyMax={tinyMax} onShowTiny={() => setFilter('tiny')} />

      {/* フィルタ・並び替え・書き出し */}
      <div className="space-y-2 border-b border-slate-800 px-3 py-2">
        <div className="flex gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="名前・色コード・グループで検索"
            className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 outline-none focus:border-sky-500"
          />
          <ExportMenu rows={sorted} />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as FilterKind)}
            className="rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-slate-200"
          >
            <option value="all">すべての色</option>
            <option value="land">領土（面積に数える色）</option>
            <option value="nonland">領土以外（海・湖・その他除外）</option>
            <option value="sea">海</option>
            <option value="lake">湖・内水面</option>
            <option value="excludedRole">その他除外</option>
            <option value="unnamed">名前未設定</option>
            <option value="tiny">微小色（{tinyMax} px 以下）</option>
          </select>
          {filter === 'tiny' && (
            <label className="flex items-center gap-1 text-slate-400">
              しきい値
              <input
                type="number"
                min={1}
                value={tinyMax}
                onChange={(e) => setTinyMax(Math.max(1, Number(e.target.value) || 1))}
                className="w-16 rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-right text-slate-100"
              />
              px
            </label>
          )}
          <span className="ml-auto text-slate-500">
            {visible.length.toLocaleString()} / {summary.rows.length.toLocaleString()} 色
          </span>
        </div>
      </div>

      {/* テーブル */}
      <div className={`${ROW_GRID} shrink-0 border-b border-slate-800 bg-slate-900 py-1.5 text-[11px] leading-tight text-slate-500`}>
        <span />
        <span className="whitespace-nowrap">
          <button type="button" className="block hover:text-slate-200" onClick={() => toggleSort('name')}>
            名前{arrow('name')}
          </button>
          <button type="button" className="block hover:text-slate-200" onClick={() => toggleSort('hex')}>
            色コード{arrow('hex')}
          </button>
        </span>
        <span className="whitespace-nowrap text-right">
          <button type="button" className="block w-full text-right hover:text-slate-200" onClick={() => toggleSort('area')}>
            面積 km²{arrow('area')}
          </button>
          <button type="button" className="block w-full text-right hover:text-slate-200" onClick={() => toggleSort('count')}>
            ピクセル{arrow('count')}
          </button>
        </span>
        <span className="whitespace-nowrap text-right">
          <span className="block" title="除外色を除いた有効領土合計に対する割合">
            有効領土%
          </span>
          <span className="block" title="世界全体（4πR²）に対する割合">
            世界%
          </span>
        </span>
        <span className="text-center" title="色の役割：領土（面積に数える）／海／湖・内水面／その他除外">
          役割
        </span>
        <span className="text-center" title="球面重心を中心にした図法ビューで、正しい形を見る">
          形
        </span>
      </div>

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto" onMouseLeave={() => useAppStore.getState().setHoverRow(null)}>
        {visible.slice(0, limit).map((r) =>
          r.key === selectedKey ? (
            <div key={r.key} className="border-y border-sky-500/50 bg-sky-950/40">
              <Row row={r} selected />
              <ColorEditor row={r} />
            </div>
          ) : (
            <Row key={r.key} row={r} selected={false} />
          ),
        )}
        {visible.length > limit && (
          <button type="button" className="w-full py-2 text-xs text-sky-300 hover:bg-slate-800" onClick={() => setLimit((l) => l + PAGE)}>
            さらに表示（残り {(visible.length - limit).toLocaleString()} 色）
          </button>
        )}
        {visible.length === 0 && <div className="p-4 text-center text-xs text-slate-500">該当する色がありません</div>}
        <UnusedPaletteEntries />
      </div>
    </div>
  );
}

function SummaryHeader({
  summary,
  tinyCount,
  tinyMax,
  onShowTiny,
}: {
  summary: AreaSummary;
  tinyCount: number;
  tinyMax: number;
  onShowTiny: () => void;
}) {
  const target = useAppStore((s) => s.target)!;
  return (
    <div className="border-b border-slate-800 px-3 py-2.5 text-xs">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="truncate font-medium text-slate-200" title={target.name}>
          {target.name}
        </span>
        <span className="shrink-0 text-slate-500">
          {target.width.toLocaleString()}×{target.height.toLocaleString()}px
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5">
        <dt className="text-slate-500">有効領土 合計</dt>
        <dd className="text-right font-mono text-sky-300">{fmtKm2(summary.effectiveAreaKm2)} km²</dd>
        <dt className="text-slate-500">海</dt>
        <dd className="text-right font-mono text-cyan-300">{fmtKm2(summary.seaAreaKm2)} km²</dd>
        <dt className="text-slate-500">湖・内水面</dt>
        <dd className="text-right font-mono text-emerald-300">{fmtKm2(summary.lakeAreaKm2)} km²</dd>
        <dt className="text-slate-500">その他除外（背景・未所属など）</dt>
        <dd className="text-right font-mono text-slate-300">{fmtKm2(summary.otherExcludedAreaKm2)} km²</dd>
        <dt className="text-slate-500">透過（α=0）</dt>
        <dd className="text-right font-mono text-slate-300">{fmtInt(summary.transparentCount)} px</dd>
        <dt className="text-slate-500">球の表面積 4πR²</dt>
        <dd className="text-right font-mono text-slate-400">{fmtKm2(summary.worldAreaKm2)} km²</dd>
      </dl>
      {(summary.semiTransparentCount > 0 || tinyCount > 0 || summary.rows.length > 2000) && (
        <div className="mt-2 space-y-1">
          {tinyCount > 0 && (
            <button
              type="button"
              onClick={onShowTiny}
              className="block w-full rounded border border-amber-600/40 bg-amber-950/30 px-2 py-1 text-left text-amber-200 hover:bg-amber-900/40"
            >
              ⚠ {tinyMax} px 以下の微小色が {tinyCount.toLocaleString()} 件あります（ゴミ色の可能性）→ 一覧を表示
            </button>
          )}
          {summary.semiTransparentCount > 0 && (
            <div className="rounded border border-amber-600/40 bg-amber-950/30 px-2 py-1 text-amber-200">
              ⚠ 半透明（α 1〜254）のピクセルが {fmtInt(summary.semiTransparentCount)}{' '}
              個あります。アンチエイリアスが残っている可能性があります（RGB ごとに集計しています）。
            </div>
          )}
          {summary.rows.length > 2000 && (
            <div className="rounded border border-amber-600/40 bg-amber-950/30 px-2 py-1 text-amber-200">
              ⚠ 色数が {summary.rows.length.toLocaleString()} と非常に多いです。アンチエイリアスありで書き出されていないか確認してください。
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const Row = memo(
  function Row({ row, selected }: { row: ColorRow; selected: boolean }) {
    return (
      <div
        data-key={row.key}
        onClick={() => {
          // 選択固定：選択中の行のクリックでは解除しない。ほかを選択中なら切り替えない（解除は「解除 ×」）
          if (!selected) requestSelectColor(row.key);
        }}
        onMouseEnter={() => useAppStore.getState().setHoverRow(row.key)}
        className={`${ROW_GRID} cursor-pointer py-1 text-xs ${
          selected ? '' : 'border-b border-slate-800/70 hover:bg-slate-800/70'
        } ${row.excluded ? 'opacity-55' : ''}`}
      >
        <span className="h-4 w-4 rounded-sm border border-white/20" style={{ background: row.hex }} />
        <span className="min-w-0">
          <span className={`block truncate ${row.name ? 'text-slate-100' : 'italic text-slate-500'}`}>
            {row.name || '（名前未設定）'}
            {row.category && (
              <span className="ml-1.5 rounded bg-slate-700/80 px-1 py-px text-[10px] not-italic text-slate-300">{row.category}</span>
            )}
          </span>
          <span className="block font-mono text-[10px] text-slate-500">{row.hex}</span>
        </span>
        <span className="text-right">
          <span className="block font-mono text-slate-100">{fmtKm2(row.areaKm2)}</span>
          <span className="block font-mono text-[10px] text-slate-500">{fmtInt(row.count)} px</span>
        </span>
        <span className="text-right">
          <span className="block font-mono text-slate-200">{row.effectivePct === null ? '—' : fmtPct(row.effectivePct)}</span>
          <span className="block font-mono text-[10px] text-slate-500">{fmtPct(row.worldPct)}</span>
        </span>
        <span className="flex justify-center" onClick={(e) => e.stopPropagation()}>
          <select
            value={row.role}
            title={`役割：${ROLE_LABELS[row.role]}（${ROLE_HINTS[row.role]}）`}
            aria-label="役割"
            onChange={(e) => useAppStore.getState().updatePaletteEntry(row.hex, { role: e.target.value as ColorRole })}
            className={`w-full rounded border border-slate-700 bg-slate-800 px-0 py-0.5 text-center text-[11px] ${ROLE_TEXT[row.role]}`}
          >
            {COLOR_ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_SHORT[r]}
              </option>
            ))}
          </select>
        </span>
        <button
          type="button"
          className="flex justify-center rounded py-0.5 text-slate-400 hover:bg-sky-800 hover:text-slate-50"
          title="正しい形で見る（球面重心を中心に図法ビューで表示）"
          aria-label="正しい形で見る"
          onClick={(e) => {
            e.stopPropagation();
            void showInProjection(row.key);
          }}
        >
          <GlobeIcon />
        </button>
      </div>
    );
  },
  (a, b) =>
    a.selected === b.selected &&
    a.row.key === b.row.key &&
    a.row.name === b.row.name &&
    a.row.category === b.row.category &&
    a.row.role === b.row.role &&
    a.row.areaKm2 === b.row.areaKm2 &&
    a.row.count === b.row.count &&
    a.row.worldPct === b.row.worldPct &&
    a.row.effectivePct === b.row.effectivePct,
);

function ColorEditor({ row }: { row: ColorRow }) {
  const updatePaletteEntry = useAppStore((s) => s.updatePaletteEntry);
  const palette = useAppStore((s) => s.palette);
  const target = useAppStore((s) => s.target)!;
  const categories = useMemo(
    () =>
      [
        ...new Set(
          Object.values(palette)
            .map((e) => e.category)
            .filter(Boolean),
        ),
      ].sort((a, b) => a.localeCompare(b, 'ja')),
    [palette],
  );
  const centroid = statCentroid(row.stat);
  const [r, g, b] = keyToRgb(row.key);
  const st = row.stat;
  const north = 90 - (st.minY / target.height) * 180;
  const south = 90 - ((st.maxY + 1) / target.height) * 180;
  const west = -180 + (st.minX / target.width) * 360;
  const east = -180 + ((st.maxX + 1) / target.width) * 360;
  const spansAntimeridian = st.minX === 0 && st.maxX === target.width - 1;
  const datalistId = 'category-list';

  const input = 'w-full rounded border border-slate-600 bg-slate-800 px-2 py-1 text-xs text-slate-100 outline-none focus:border-sky-500';

  return (
    <div className="space-y-2 px-3 pb-3 pt-1 text-xs" onClick={(e) => e.stopPropagation()}>
      <div className="grid grid-cols-2 gap-2">
        <label className="col-span-2 block">
          <span className="text-[10px] text-slate-400">名前</span>
          <input
            data-role="name-input"
            value={row.name}
            placeholder="例：ガーディラーン王国"
            onChange={(e) => updatePaletteEntry(row.hex, { name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') (e.target as HTMLInputElement).blur();
            }}
            className={input}
          />
        </label>
        <label className="block">
          <span className="text-[10px] text-slate-400">グループ</span>
          <input
            value={row.category}
            list={datalistId}
            placeholder="例：ガーディラーン管区"
            onChange={(e) => updatePaletteEntry(row.hex, { category: e.target.value })}
            className={input}
          />
          <datalist id={datalistId}>
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>
        <span />
        <fieldset className="col-span-2">
          <legend className="text-[10px] text-slate-400">役割</legend>
          <div className="mt-0.5 grid grid-cols-2 gap-1">
            {COLOR_ROLES.map((r) => (
              <label
                key={r}
                title={ROLE_HINTS[r]}
                className={`flex cursor-pointer items-start gap-1.5 rounded border px-1.5 py-1 ${
                  row.role === r ? 'border-sky-500/70 bg-sky-950/50' : 'border-slate-700 hover:bg-slate-800'
                }`}
              >
                <input
                  type="radio"
                  name={`role-${row.key}`}
                  className="mt-0.5"
                  checked={row.role === r}
                  onChange={() => updatePaletteEntry(row.hex, { role: r })}
                />
                <span className="min-w-0">
                  <span className={`block ${ROLE_TEXT[r]}`}>{ROLE_LABELS[r]}</span>
                  <span className="block text-[10px] leading-tight text-slate-500">{ROLE_HINTS[r]}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <label className="col-span-2 block">
          <span className="text-[10px] text-slate-400">メモ</span>
          <textarea
            value={row.note}
            rows={2}
            onChange={(e) => updatePaletteEntry(row.hex, { note: e.target.value })}
            className={`${input} resize-y`}
          />
        </label>
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded bg-slate-900/70 p-2 text-[11px]">
        <dt className="text-slate-500">色</dt>
        <dd className="font-mono text-slate-200">
          {keyToHex(row.key)}（R{r} G{g} B{b}）
        </dd>
        <dt className="text-slate-500">面積</dt>
        <dd className="font-mono text-slate-200">{fmtKm2(row.areaKm2)} km²</dd>
        <dt className="text-slate-500">ピクセル数</dt>
        <dd className="font-mono text-slate-200">{fmtInt(row.count)} px</dd>
        <dt className="text-slate-500">世界比 / 有効比</dt>
        <dd className="font-mono text-slate-200">
          {row.worldPct.toFixed(4)}% / {row.effectivePct === null ? `—（${ROLE_LABELS[row.role]}）` : `${row.effectivePct.toFixed(4)}%`}
        </dd>
        <dt className="text-slate-500">球面重心</dt>
        <dd className="font-mono text-slate-200">{centroid ? formatLatLon(centroid, 3) : '定まらない（全球に対称）'}</dd>
        <dt className="text-slate-500">範囲</dt>
        <dd className="font-mono text-slate-200">
          {north.toFixed(2)}°〜{south.toFixed(2)}°（緯度）
          <br />
          {spansAntimeridian
            ? '経度は地図の両端に達しています（日付変更線またぎの可能性）'
            : `${west.toFixed(2)}°〜${east.toFixed(2)}°（経度）`}
        </dd>
        {st.semiTransparent > 0 && (
          <>
            <dt className="text-amber-400">半透明</dt>
            <dd className="font-mono text-amber-300">{fmtInt(st.semiTransparent)} px</dd>
          </>
        )}
      </dl>

      <RealWorldCompare areaKm2={row.areaKm2} />

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded bg-sky-700 px-2 py-1 font-medium text-white hover:bg-sky-600"
          onClick={() => void showInProjection(row.key)}
          title="球面重心を中心に、全体が収まるよう図法ビューで表示"
        >
          正しい形で見る
        </button>
        {row.role === 'land' && (
          <button
            type="button"
            className="rounded bg-cyan-800 px-2 py-1 font-medium text-white hover:bg-cyan-700"
            onClick={() => useAppStore.getState().setTab('coast')}
            title="海岸線・湖岸線タブで、この国の海岸線・湖岸線・国境を測る"
          >
            海岸線・国境を測る
          </button>
        )}
        <button
          type="button"
          className="rounded bg-slate-700 px-2 py-1 text-slate-100 hover:bg-slate-600"
          onClick={() => {
            useAppStore.getState().setViewMode('map');
            useAppStore.getState().requestView({
              kind: 'fitBox',
              minU: st.minX,
              maxU: st.maxX + 1,
              minV: st.minY,
              maxV: st.maxY + 1,
            });
          }}
        >
          2D 地図でズーム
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

function ExportMenu({ rows }: { rows: ColorRow[] }) {
  const [includeExcluded, setIncludeExcluded] = useState(true);
  const toast = useAppStore((s) => s.toast);
  const formats: { f: TableFormat; label: string; ext: string; mime: string }[] = [
    { f: 'csv', label: 'CSV', ext: 'csv', mime: 'text/csv' },
    { f: 'tsv', label: 'TSV（スプレッドシート貼付用）', ext: 'tsv', mime: 'text/tab-separated-values' },
    { f: 'markdown', label: 'Markdown テーブル', ext: 'md', mime: 'text/markdown' },
  ];
  return (
    <Popover
      label="書き出し"
      align="right"
      buttonClassName="flex items-center gap-1 rounded bg-slate-700 px-2 py-1 text-xs text-slate-100 hover:bg-slate-600"
    >
      {(close) => (
        <div className="w-72 p-1 text-sm">
          <MenuLabel>現在の並び順で全色を書き出します</MenuLabel>
          <label className="flex items-center gap-2 px-3 py-1 text-xs text-slate-300">
            <input type="checkbox" checked={includeExcluded} onChange={(e) => setIncludeExcluded(e.target.checked)} />
            除外した色（海・背景）も含める
          </label>
          {formats.map(({ f, label, ext, mime }) => (
            <div key={f} className="flex items-center justify-between gap-2 rounded px-3 py-1.5 hover:bg-slate-800">
              <span className="text-slate-200">{label}</span>
              <span className="flex gap-1">
                <button
                  type="button"
                  className="rounded bg-slate-700 px-2 py-0.5 text-xs hover:bg-sky-700"
                  onClick={async () => {
                    try {
                      await copyText(formatTable(f, rows, { includeExcluded }));
                      toast('success', `${label} をクリップボードにコピーしました`);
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
                    downloadText(`area-table-${timestamp()}.${ext}`, formatTable(f, rows, { includeExcluded }), mime, f === 'csv');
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

/** パレットにあるが現在の地図に存在しない色（版上げで色が変わった・消えた等） */
function UnusedPaletteEntries() {
  const target = useAppStore((s) => s.target);
  const palette = useAppStore((s) => s.palette);
  const removePaletteEntry = useAppStore((s) => s.removePaletteEntry);
  const [open, setOpen] = useState(false);
  const unused = useMemo(() => {
    if (!target) return [];
    const present = new Set(target.stats.colors.map((c) => keyToHex(c.key)));
    return Object.entries(palette)
      .filter(([hex]) => !present.has(hex))
      .sort((a, b) => a[0].localeCompare(b[0]));
  }, [target, palette]);
  if (unused.length === 0) return null;
  return (
    <div className="border-t border-slate-800 px-3 py-2 text-xs">
      <button type="button" className="text-slate-400 hover:text-slate-200" onClick={() => setOpen((o) => !o)}>
        {open ? '▼' : '▶'} 現在の地図にないパレット項目（{unused.length}）
      </button>
      {open && (
        <ul className="mt-1.5 space-y-1">
          {unused.map(([hex, e]) => (
            <li key={hex} className="flex items-center gap-2">
              <span className="h-3.5 w-3.5 rounded-sm border border-white/20" style={{ background: hex }} />
              <span className="font-mono text-slate-500">{hex}</span>
              <span className="min-w-0 flex-1 truncate text-slate-300">{e.name || '（名前なし）'}</span>
              <button
                type="button"
                className="text-slate-500 hover:text-red-300"
                onClick={() => removePaletteEntry(hex)}
                title="パレットから削除"
              >
                削除
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
