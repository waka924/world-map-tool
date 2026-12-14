import { useMemo, useState } from 'react';
import { polylineLength } from '../../lib/geo/distance';
import { fmtKm } from '../../lib/format';
import { MEASURE_KIND_LABELS, type MeasureKind, type Measurement } from '../../lib/model';
import { exportMeasurements, pickAndImportMeasurements } from '../../store/actions';
import { useAppStore, type BoundaryRecord } from '../../store/appStore';
import { copyText } from '../../lib/browser';
import { BOUNDARY_CATEGORIES } from '../../lib/coast/boundary';
import { CATEGORY_COLORS, CATEGORY_LABELS } from '../../lib/coast/categories';
import { boundaryToCSV } from '../../lib/io/boundaryCsv';

const KINDS = Object.keys(MEASURE_KIND_LABELS) as MeasureKind[];

export function MeasurementPanel() {
  const measurements = useAppStore((s) => s.measurements);
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const selectedId = useAppStore((s) => s.selectedMeasurementId);
  const setMode = useAppStore((s) => s.setMode);
  const [kindFilter, setKindFilter] = useState<MeasureKind | 'all'>('all');

  const totals = useMemo(() => {
    const t: Record<MeasureKind, { n: number; km: number }> = {
      river: { n: 0, km: 0 },
      coast: { n: 0, km: 0 },
      route: { n: 0, km: 0 },
    };
    for (const m of measurements) {
      t[m.kind].n++;
      t[m.kind].km += polylineLength(m.points, radiusKm);
    }
    return t;
  }, [measurements, radiusKm]);

  const list = kindFilter === 'all' ? measurements : measurements.filter((m) => m.kind === kindFilter);
  const allVisible = measurements.every((m) => m.visible);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-2 border-b border-slate-800 px-3 py-2.5">
        <div className="flex gap-2">
          <button
            type="button"
            className="flex-1 rounded bg-slate-700 px-2 py-1.5 text-xs text-slate-100 hover:bg-slate-600"
            onClick={() => setMode('distance')}
          >
            ＋ 2点距離（D）
          </button>
          <button
            type="button"
            className="flex-1 rounded bg-slate-700 px-2 py-1.5 text-xs text-slate-100 hover:bg-slate-600"
            onClick={() => setMode('polyline')}
          >
            ＋ ポリライン（P）
          </button>
        </div>
        <div className="flex gap-2 text-xs">
          <button
            type="button"
            className="rounded px-2 py-1 text-slate-300 hover:bg-slate-800"
            onClick={() => void pickAndImportMeasurements()}
          >
            読み込み…
          </button>
          <button
            type="button"
            className="rounded px-2 py-1 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            disabled={measurements.length === 0}
            onClick={exportMeasurements}
          >
            measurements.json を書き出す
          </button>
        </div>
        <dl className="grid grid-cols-3 gap-2 text-center text-[11px]">
          {KINDS.map((k) => (
            <div key={k} className="rounded bg-slate-800/70 px-1 py-1">
              <dt className="text-slate-500">
                {MEASURE_KIND_LABELS[k]}（{totals[k].n}）
              </dt>
              <dd className="font-mono text-slate-200">{fmtKm(totals[k].km)} km</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="flex items-center gap-2 border-b border-slate-800 px-3 py-1.5 text-xs">
        <select
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value as MeasureKind | 'all')}
          className="rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-slate-200"
        >
          <option value="all">すべての種別</option>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {MEASURE_KIND_LABELS[k]}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="ml-auto rounded px-2 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
          disabled={measurements.length === 0}
          onClick={() => {
            const st = useAppStore.getState();
            for (const m of st.measurements) st.updateMeasurement(m.id, { visible: !allVisible });
          }}
        >
          {allVisible ? 'すべて非表示' : 'すべて表示'}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {list.length === 0 && measurements.length === 0 && (
          <p className="p-4 text-xs leading-relaxed text-slate-500">
            保存した計測はここに表示されます。ツールバーの「2点距離」「ポリライン」で地図をクリックして計測し、確定後に名前・種別・色を付けて保存してください。
          </p>
        )}
        {list.map((m) => (
          <MeasurementItem key={m.id} m={m} radiusKm={radiusKm} selected={m.id === selectedId} />
        ))}
        <BoundaryRecords radiusKm={radiusKm} />
      </div>
    </div>
  );
}

function MeasurementItem({ m, radiusKm, selected }: { m: Measurement; radiusKm: number; selected: boolean }) {
  const updateMeasurement = useAppStore((s) => s.updateMeasurement);
  const removeMeasurement = useAppStore((s) => s.removeMeasurement);
  const selectMeasurement = useAppStore((s) => s.selectMeasurement);
  const editMeasurement = useAppStore((s) => s.editMeasurement);
  const requestView = useAppStore((s) => s.requestView);
  const editingId = useAppStore((s) => s.draft?.editingId ?? null);
  const length = polylineLength(m.points, radiusKm);

  return (
    <div
      className={`border-b border-slate-800 px-3 py-2 text-xs ${selected ? 'bg-sky-950/40' : 'hover:bg-slate-800/50'}`}
      onClick={() => selectMeasurement(selected ? null : m.id)}
    >
      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={m.visible}
          title="地図に表示"
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => updateMeasurement(m.id, { visible: e.target.checked })}
        />
        <input
          type="color"
          value={m.color}
          title="線の色"
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => updateMeasurement(m.id, { color: e.target.value.toUpperCase() })}
          className="h-5 w-6 cursor-pointer rounded border border-slate-600 bg-transparent"
        />
        <input
          value={m.name}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => updateMeasurement(m.id, { name: e.target.value })}
          className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 py-0.5 text-slate-100 outline-none hover:border-slate-700 focus:border-sky-500 focus:bg-slate-800"
        />
        <span className="shrink-0 font-mono text-slate-200">{fmtKm(length)} km</span>
      </div>
      <div className="mt-1 flex items-center gap-2 pl-6 text-slate-500">
        <select
          value={m.kind}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => updateMeasurement(m.id, { kind: e.target.value as MeasureKind })}
          className="rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-slate-300"
        >
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {MEASURE_KIND_LABELS[k]}
            </option>
          ))}
        </select>
        <span>{m.points.length} 頂点</span>
        {editingId === m.id && <span className="text-amber-300">編集中</span>}
        <span className="ml-auto flex gap-1">
          <ItemButton
            onClick={() => {
              selectMeasurement(m.id);
              requestView({ kind: 'fitLatLon', points: m.points });
            }}
          >
            地図で表示
          </ItemButton>
          <ItemButton onClick={() => editMeasurement(m.id)}>頂点を編集</ItemButton>
          <ItemButton
            danger
            onClick={() => {
              if (window.confirm(`「${m.name}」を削除しますか？`)) removeMeasurement(m.id);
            }}
          >
            削除
          </ItemButton>
        </span>
      </div>
    </div>
  );
}

function ItemButton({ children, onClick, danger }: { children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={`rounded px-1.5 py-0.5 ${danger ? 'text-slate-500 hover:bg-red-950 hover:text-red-300' : 'text-slate-400 hover:bg-slate-700 hover:text-slate-100'}`}
    >
      {children}
    </button>
  );
}

/** 海岸線・湖岸線タブから保存した境界の計測 */
function BoundaryRecords({ radiusKm }: { radiusKm: number }) {
  const records = useAppStore((s) => s.boundaryRecords);
  if (records.length === 0) return null;
  return (
    <div className="border-t-4 border-slate-800">
      <div className="px-3 pb-1 pt-2 text-[11px] font-semibold text-slate-300">海岸線・湖岸線・国境（{records.length}）</div>
      {records.map((r) => (
        <BoundaryRecordItem key={r.id} r={r} radiusKm={radiusKm} />
      ))}
    </div>
  );
}

function BoundaryRecordItem({ r, radiusKm }: { r: BoundaryRecord; radiusKm: number }) {
  const update = useAppStore((s) => s.updateBoundaryRecord);
  const remove = useAppStore((s) => s.removeBoundaryRecord);
  const [open, setOpen] = useState(false);
  const total = BOUNDARY_CATEGORIES.reduce((s, c) => s + r.totals[c], 0);
  const copyCsv = async () => {
    const csv = boundaryToCSV(
      { subject: r.subjectLabel, epsKm: r.epsKm, radiusKm, polygonPoints: r.polygon?.length ?? 0 },
      r.rows.map((x) => ({ cat: x.cat, partner: x.partner, region: x.region, lengthKm: x.lengthRad * radiusKm })),
    );
    await copyText(csv);
    useAppStore.getState().toast('success', `「${r.name}」を CSV でコピーしました`);
  };
  return (
    <div className="border-b border-slate-800 px-3 py-2 text-xs">
      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={r.visible}
          disabled={!r.lines}
          title={r.lines ? '地図に表示' : '頂点が多いため地図用の線は保存していません'}
          onChange={(e) => update(r.id, { visible: e.target.checked })}
        />
        {r.subjectHex && <span className="h-3 w-3 shrink-0 rounded-sm border border-white/25" style={{ background: r.subjectHex }} />}
        <input
          value={r.name}
          onChange={(e) => update(r.id, { name: e.target.value })}
          className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 py-0.5 text-slate-100 outline-none hover:border-slate-700 focus:border-sky-500"
          aria-label="名前"
        />
        <span className="shrink-0 font-mono text-slate-100">{fmtKm(total * radiusKm)} km</span>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 pl-6 text-[11px]">
        {BOUNDARY_CATEGORIES.filter((c) => r.totals[c] > 0).map((c) => (
          <span key={c} className="flex items-center gap-1">
            <span className="inline-block h-[3px] w-3 rounded" style={{ background: CATEGORY_COLORS[c] }} />
            <span className="text-slate-400">{CATEGORY_LABELS[c]}</span>
            <span className="font-mono text-slate-200">{fmtKm(r.totals[c] * radiusKm)}</span>
          </span>
        ))}
      </div>
      <div className="mt-1 flex items-center gap-2 pl-6 text-[10px] text-slate-500">
        <span className="min-w-0 flex-1 truncate">
          {r.subjectLabel}・ε {r.epsKm} km・{r.polygon ? `範囲（${r.polygon.length} 点）` : '全体'}・
          {new Date(r.createdAt).toLocaleString('ja-JP')}
        </span>
        <button type="button" className="text-sky-300 hover:underline" onClick={() => setOpen((o) => !o)}>
          {open ? '内訳を閉じる' : '内訳'}
        </button>
        <button type="button" className="text-sky-300 hover:underline" onClick={() => void copyCsv()}>
          CSV
        </button>
        <button
          type="button"
          className="text-red-300 hover:underline"
          onClick={() => {
            if (confirm(`「${r.name}」を削除しますか？`)) remove(r.id);
          }}
        >
          削除
        </button>
      </div>
      {open && (
        <table className="mt-1 w-full pl-6 text-[11px]">
          <tbody>
            {r.rows.map((x, i) => (
              <tr key={i} className="border-b border-slate-800/60">
                <td className="whitespace-nowrap py-0.5 pl-6 pr-1" style={{ color: CATEGORY_COLORS[x.cat] }}>
                  {CATEGORY_LABELS[x.cat]}
                </td>
                <td className="max-w-0 truncate py-0.5 pr-1 text-slate-300" title={`${x.partner}${x.region ? ` / ${x.region}` : ''}`}>
                  {x.partner}
                  {x.region && <span className="text-slate-500"> / {x.region}</span>}
                </td>
                <td className="whitespace-nowrap py-0.5 text-right font-mono text-slate-200">{fmtKm(x.lengthRad * radiusKm)} km</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
