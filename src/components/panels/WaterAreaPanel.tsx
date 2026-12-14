import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { copyText, downloadText, timestamp } from '../../lib/browser';
import { keyToHex } from '../../lib/color';
import { fmtInt, fmtKm2, fmtPct } from '../../lib/format';
import { RAD2DEG } from '../../lib/geo/constants';
import { pixelCenterLatRad, pixelCenterLonRad } from '../../lib/geo/coords';
import { fitFovDeg } from '../../lib/geo/projection';
import type { TableFormat } from '../../lib/io/tableExport';
import { compareWaterToRealWorld, formatRatio, type Comparison } from '../../lib/realWorld';
import {
  buildWaterRows,
  filterWaterRows,
  WATER_KIND_LABELS,
  WATER_MIN_AREA_OPTIONS,
  waterTable,
  type WaterKind,
  type WaterKindFilter,
  type WaterRow,
} from '../../lib/water/waterTable';
import { useAppStore, type WaterBodyInfo } from '../../store/appStore';
import { ensureWater, setWaterKind } from '../../store/boundaryActions';
import { clearSelectionNow, requestSelectWater, useSelectionMaskStore } from '../../store/selectionActions';
import { MenuLabel, Popover } from '../ui/Popover';

const PAGE = 200;
const ROW_GRID = 'grid grid-cols-[16px_minmax(0,1fr)_64px_88px_58px] items-center gap-x-2 px-3';

/**
 * 面積タブの「水域（海・湖）」：水塊（連結した海・湖）ごとの面積。
 * 名前・種別は海岸線タブ・領海タブと同じデータ（waterMeta）。行をクリックするとその水塊だけを蛍光ハイライトする。
 */
export function WaterAreaPanel() {
  const target = useAppStore((s) => s.target);
  const water = useAppStore((s) => s.water);
  const waterMeta = useAppStore((s) => s.waterMeta);
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const selectedWaterId = useAppStore((s) => s.selectedWaterId);
  const palette = useAppStore((s) => s.palette);
  const [query, setQuery] = useState('');
  const [minKm2, setMinKm2] = useState(0);
  const [kind, setKind] = useState<WaterKindFilter>('all');
  const [limit, setLimit] = useState(PAGE);
  const listRef = useRef<HTMLDivElement>(null);

  // 開いたとき・役割が変わったときに水塊を判定する（Worker の既存のラベリングを再利用）
  useEffect(() => {
    if (target) void ensureWater();
  }, [target, palette]);

  const fresh = water && target && water.targetId === target.id && water.status === 'ready' ? water : null;
  const { rows, totals } = useMemo(() => buildWaterRows(fresh?.bodies ?? [], waterMeta, radiusKm), [fresh, waterMeta, radiusKm]);
  const visible = useMemo(
    () => filterWaterRows(rows, { query, minKm2, kind, keepId: selectedWaterId }),
    [rows, query, minKm2, kind, selectedWaterId],
  );

  // 地図で水塊を選んだら、その行が見えるようにスクロールする
  useEffect(() => {
    if (selectedWaterId === null) return;
    const idx = visible.findIndex((r) => r.id === selectedWaterId);
    if (idx >= limit) setLimit(idx + PAGE);
    const t = setTimeout(() => {
      listRef.current
        ?.querySelector<HTMLElement>(`[data-water-id="${selectedWaterId}"]`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 30);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedWaterId]);

  if (!target) {
    return (
      <div className="p-6 text-sm leading-relaxed text-slate-400">
        計測対象レイヤーを読み込むと、海・湖（水塊）ごとの面積をここに表示します。
      </div>
    );
  }
  if (water?.status === 'error') {
    return <div className="p-4 text-xs text-red-300">水塊を判定できませんでした: {water.error}</div>;
  }
  if (!fresh) {
    return <div className="p-4 text-xs text-slate-400">水塊（連結した海・湖）を判定中…</div>;
  }
  if (rows.length === 0) {
    return (
      <div className="p-4 text-xs leading-relaxed text-slate-400">
        水域がありません。「国・領土」の一覧で、海・湖の色の役割を「海」「湖・内水面」にすると、連結した水域ごとの面積を表示します。
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="water-area-panel">
      <div className="border-b border-slate-800 px-3 py-2 text-xs">
        <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5">
          <dt className="text-slate-500">水塊の数</dt>
          <dd className="text-right font-mono text-slate-200">{fmtInt(totals.count)}</dd>
          <dt className="text-slate-500">全水域 合計</dt>
          <dd className="text-right font-mono text-cyan-300">
            {fmtKm2(totals.areaKm2)} km²（世界の {fmtPct((totals.areaKm2 / totals.worldAreaKm2) * 100)}%）
          </dd>
          <dt className="text-slate-500">外洋</dt>
          <dd className="text-right font-mono text-cyan-300">{fmtKm2(totals.seaKm2)} km²</dd>
          <dt className="text-slate-500">湖・内水面</dt>
          <dd className="text-right font-mono text-emerald-300">{fmtKm2(totals.lakeKm2)} km²</dd>
        </dl>
      </div>

      <div className="space-y-2 border-b border-slate-800 px-3 py-2">
        <div className="flex gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="水域名・番号で検索"
            className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs text-slate-100 outline-none focus:border-sky-500"
            aria-label="水域を検索"
          />
          <WaterExportMenu rows={visible} />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={minKm2}
            onChange={(e) => setMinKm2(Number(e.target.value))}
            className="rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-slate-200"
            aria-label="面積の下限"
            data-testid="water-min-area"
          >
            {WATER_MIN_AREA_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as WaterKindFilter)}
            className="rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-slate-200"
            aria-label="種別"
          >
            <option value="all">すべての種別</option>
            <option value="sea">外洋</option>
            <option value="lake">湖・内水面</option>
          </select>
          <span className="ml-auto text-slate-500">
            {visible.length.toLocaleString()} / {rows.length.toLocaleString()} 水塊
          </span>
        </div>
      </div>

      <div className={`${ROW_GRID} shrink-0 border-b border-slate-800 bg-slate-900 py-1.5 text-[11px] leading-tight text-slate-500`}>
        <span />
        <span>名前・番号</span>
        <span className="text-center">種別</span>
        <span className="text-right">
          <span className="block">面積 km² ▼</span>
          <span className="block">ピクセル</span>
        </span>
        <span className="text-right">
          <span className="block" title="世界全体（4πR²）に対する割合">
            世界%
          </span>
          <span className="block" title="すべての水塊の合計に対する割合">
            全水域%
          </span>
        </span>
      </div>

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto" data-testid="water-list">
        {visible.slice(0, limit).map((r) => {
          const body = fresh.bodies[r.id];
          return r.id === selectedWaterId ? (
            <div key={r.id} className="border-y border-sky-500/50 bg-sky-950/40">
              <WaterRowView row={r} body={body} selected />
              <WaterDetail row={r} body={body} />
            </div>
          ) : (
            <WaterRowView key={r.id} row={r} body={body} selected={false} />
          );
        })}
        {visible.length > limit && (
          <button type="button" className="w-full py-2 text-xs text-sky-300 hover:bg-slate-800" onClick={() => setLimit((l) => l + PAGE)}>
            さらに表示（残り {(visible.length - limit).toLocaleString()} 水塊）
          </button>
        )}
        {visible.length === 0 && <div className="p-4 text-center text-xs text-slate-500">該当する水域がありません</div>}
      </div>
    </div>
  );
}

const WaterRowView = memo(function WaterRowView({ row, body, selected }: { row: WaterRow; body: WaterBodyInfo; selected: boolean }) {
  return (
    <div
      data-water-id={row.id}
      // 選択固定：選択中の行のクリックでは解除しない。ほかを選択中なら切り替えない（解除は「解除 ×」）。
      // ホバーでは地図をハイライトしない
      onClick={() => !selected && requestSelectWater(row.id)}
      className={`${ROW_GRID} cursor-pointer py-1 text-xs ${selected ? '' : 'border-b border-slate-800/70 hover:bg-slate-800/70'}`}
    >
      <span className="h-4 w-4 rounded-sm border border-white/20" style={{ background: keyToHex(body?.colors[0] ?? 0) }} />
      <span className="min-w-0">
        <span className={`block truncate ${row.named ? 'text-slate-100' : 'text-slate-400'}`}>{row.name}</span>
        <span className="block font-mono text-[10px] text-slate-500">#{row.id + 1}</span>
      </span>
      <span className={`text-center text-[11px] ${row.kind === 'sea' ? 'text-cyan-300' : 'text-emerald-300'}`}>
        {WATER_KIND_LABELS[row.kind]}
      </span>
      <span className="text-right">
        <span className="block font-mono text-slate-100">{fmtKm2(row.areaKm2)}</span>
        <span className="block font-mono text-[10px] text-slate-500">{fmtInt(row.pixelCount)} px</span>
      </span>
      <span className="text-right font-mono">
        <span className="block text-slate-300">{fmtPct(row.worldPct)}</span>
        <span className="block text-[10px] text-slate-500">{fmtPct(row.waterPct)}</span>
      </span>
    </div>
  );
});

function WaterDetail({ row, body }: { row: WaterRow; body: WaterBodyInfo }) {
  const meta = useAppStore((s) => s.waterMeta[body.seedKey]);
  const updateWaterMeta = useAppStore((s) => s.updateWaterMeta);
  const cmp = useMemo(() => compareWaterToRealWorld(row.areaKm2, 3), [row.areaKm2]);
  return (
    <div className="space-y-2 px-3 pb-3 pt-1 text-xs" data-testid="water-detail">
      <div className="flex items-center gap-2">
        <input
          value={meta?.name ?? ''}
          placeholder={row.named ? '' : row.name}
          onChange={(e) => updateWaterMeta(body.seedKey, { name: e.target.value })}
          className="min-w-0 flex-1 rounded border border-slate-600 bg-slate-800 px-2 py-1 text-slate-100 outline-none focus:border-sky-500"
          aria-label="水域の名前"
          data-testid="water-name-input"
        />
        <select
          value={row.kind}
          onChange={(e) => setWaterKind(body, e.target.value as WaterKind)}
          className="rounded border border-slate-600 bg-slate-800 px-1 py-1 text-slate-100"
          aria-label="水域の種別"
          title="外洋：接する辺は海岸線／湖・内水面：接する辺は湖岸線（海岸線タブ・領海タブと共通）"
        >
          <option value="sea">外洋</option>
          <option value="lake">湖・内水面</option>
        </select>
      </div>
      <p className="text-[10px] text-slate-500">名前と種別は「海岸線」「領海・EEZ」タブの水域と共通です。</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt className="text-slate-500">面積</dt>
        <dd className="font-mono text-slate-100">{fmtKm2(row.areaKm2)} km²</dd>
        <dt className="text-slate-500">ピクセル数</dt>
        <dd className="font-mono text-slate-200">{fmtInt(row.pixelCount)} px</dd>
        <dt className="text-slate-500">世界全体比</dt>
        <dd className="font-mono text-slate-200">{fmtPct(row.worldPct)}%</dd>
        <dt className="text-slate-500">全水域比</dt>
        <dd className="font-mono text-slate-200">{fmtPct(row.waterPct)}%</dd>
      </dl>

      <div className="rounded bg-slate-900/70 p-2 text-[11px]" data-testid="water-compare">
        <div className="mb-1 text-[10px] text-slate-500">実在の海・湖とのサイズ比較（面積）</div>
        <CompareList items={cmp.waters} />
        {cmp.biwa && <div className="mt-0.5 text-slate-400">{formatRatio(cmp.biwa)}</div>}
        <div className="mb-1 mt-2 text-[10px] text-slate-500">実在国との比較</div>
        <div className="font-semibold text-emerald-300">{formatRatio(cmp.japan)}</div>
        <CompareList items={cmp.countries} />
        <p className="mt-1 text-[10px] text-slate-500">実在の面積は概数です（目安）。惑星半径の設定が面積に反映されます。</p>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded bg-sky-700 px-2 py-1 font-medium text-white hover:bg-sky-600"
          onClick={() => showWaterInProjection(body)}
        >
          図法ビューで見る
        </button>
        <button
          type="button"
          className="rounded bg-slate-700 px-2 py-1 text-slate-100 hover:bg-slate-600"
          onClick={() => zoomWater2d(body)}
        >
          2D 地図でズーム
        </button>
        <button
          type="button"
          className="rounded bg-cyan-800 px-2 py-1 font-medium text-white hover:bg-cyan-700"
          onClick={() => useAppStore.getState().setTab('coast')}
          title="海岸線・湖岸線タブで、この水域の岸線の長さと沿岸国の内訳を測る"
        >
          岸線を測る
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

/** 水塊の外接矩形（マスクができていればそれ、なければ緯度範囲 × 全経度） */
function waterBox(body: WaterBodyInfo): { x0: number; w: number; y0: number; h: number } | null {
  const st = useAppStore.getState();
  const t = st.target;
  if (!t) return null;
  const m = useSelectionMaskStore.getState().mask;
  if (m && m.bodyId === body.id && m.w > 0) return { x0: m.x0, w: m.w, y0: m.y0, h: m.h };
  return { x0: 0, w: t.width, y0: body.minY, h: body.maxY - body.minY + 1 };
}

function zoomWater2d(body: WaterBodyInfo): void {
  const st = useAppStore.getState();
  const t = st.target;
  const b = waterBox(body);
  if (!t || !b) return;
  // 2D 地図は左右に折り返して表示しないので、日付変更線をまたぐ水域はその緯度帯の全幅で表示する
  const wraps = b.x0 + b.w > t.width;
  st.setViewMode('map');
  st.requestView({ kind: 'fitBox', minU: wraps ? 0 : b.x0, maxU: wraps ? t.width : b.x0 + b.w, minV: b.y0, maxV: b.y0 + b.h });
}

function showWaterInProjection(body: WaterBodyInfo): void {
  const st = useAppStore.getState();
  const t = st.target;
  const b = waterBox(body);
  if (!t || !b) return;
  const len = Math.hypot(body.sx, body.sy, body.sz);
  if (len < 1e-12) return;
  const cx = body.sx / len;
  const cy = body.sy / len;
  const cz = body.sz / len;
  // 外接矩形の周を見て、中心から最も遠い点が収まる範囲にする
  let maxAng = 0;
  const N = 24;
  for (let i = 0; i <= N; i++) {
    const xs = [b.x0 + (b.w - 1) * (i / N)];
    const ys = [b.y0 + (b.h - 1) * (i / N)];
    const pts: [number, number][] = [
      [xs[0], b.y0],
      [xs[0], b.y0 + b.h - 1],
      [b.x0, ys[0]],
      [b.x0 + b.w - 1, ys[0]],
    ];
    for (const [x, y] of pts) {
      const lat = pixelCenterLatRad(Math.round(y), t.height);
      const lon = pixelCenterLonRad(Math.round(x) % t.width, t.width);
      const d = Math.cos(lat) * Math.cos(lon) * cx + Math.cos(lat) * Math.sin(lon) * cy + Math.sin(lat) * cz;
      maxAng = Math.max(maxAng, Math.acos(Math.max(-1, Math.min(1, d))));
    }
  }
  st.setViewMode('projection');
  st.setProjection(
    {
      lat0: Math.asin(cz) * RAD2DEG,
      lon0: Math.atan2(cy, cx) * RAD2DEG,
      rot: 0,
      fov: fitFovDeg(st.projection.kind, Math.max(maxAng * 1.1, 0.2 / RAD2DEG)),
    },
    { animate: true },
  );
}

function WaterExportMenu({ rows }: { rows: WaterRow[] }) {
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
        <div className="w-72 p-1 text-sm" data-testid="water-export-menu">
          <MenuLabel>いま表示している水域（{rows.length.toLocaleString()} 件）を面積順で</MenuLabel>
          {formats.map(({ f, label, ext, mime }) => (
            <div key={f} className="flex items-center justify-between gap-2 rounded px-3 py-1.5 hover:bg-slate-800">
              <span className="text-slate-200">{label}</span>
              <span className="flex gap-1">
                <button
                  type="button"
                  className="rounded bg-slate-700 px-2 py-0.5 text-xs hover:bg-sky-700"
                  data-testid={`water-copy-${f}`}
                  onClick={async () => {
                    try {
                      await copyText(waterTable(rows, f));
                      toast('success', `水域の ${label} をクリップボードにコピーしました`);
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
                    downloadText(`water-areas-${timestamp()}.${ext}`, waterTable(rows, f), mime, f === 'csv');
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
