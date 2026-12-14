import { useMemo, useState } from 'react';
import { copyText } from '../../lib/browser';
import { aggregateGroups, categoryTotals } from '../../lib/coast/boundary';
import { CATEGORY_COLORS, CATEGORY_LABELS } from '../../lib/coast/categories';
import type { WaterKind } from '../../lib/coast/water';
import { keyToHex } from '../../lib/color';
import { fmtInt, fmtKm, fmtKm2 } from '../../lib/format';
import { boundaryToCSV } from '../../lib/io/boundaryCsv';
import { useAppStore, type WaterBodyInfo } from '../../store/appStore';
import {
  colorLabel,
  ensureWater,
  exportWatersJson,
  importWatersJson,
  pickRegionMap,
  removeRegionMap,
  roleOfKey,
  saveBoundaryRecord,
  boundaryStatusText as statusText,
  setWaterKind,
  waterKindOf,
  waterNameOf,
} from '../../store/boundaryActions';
import { clearSelectionNow, requestSelectWater } from '../../store/selectionActions';
import { Section, Swatch } from './coastUi';

const WATER_PAGE = 150;

function KindToggle({ body, kind }: { body: WaterBodyInfo; kind: WaterKind }) {
  const btn = (k: WaterKind, label: string, on: string) => (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        setWaterKind(body, k);
      }}
      className={`px-1.5 py-px ${kind === k ? on : 'text-slate-400 hover:bg-slate-700'}`}
      title={k === 'sea' ? '海として扱う（接する辺は海岸線）' : '湖として扱う（接する辺は湖岸線）'}
    >
      {label}
    </button>
  );
  return (
    <span className="inline-flex shrink-0 overflow-hidden rounded border border-slate-600 text-[10px]">
      {btn('sea', '海', 'bg-cyan-800 text-white')}
      {btn('lake', '湖', 'bg-emerald-800 text-white')}
    </span>
  );
}

export function WaterBodiesSection() {
  const target = useAppStore((s) => s.target)!;
  const water = useAppStore((s) => s.water);
  const waterMeta = useAppStore((s) => s.waterMeta);
  const selectedWaterId = useAppStore((s) => s.selectedWaterId);
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const minPx = useAppStore((s) => s.coastView.minWaterPx);
  const updateView = useAppStore((s) => s.updateCoastView);
  const [limit, setLimit] = useState(WATER_PAGE);
  const [kindFilter, setKindFilter] = useState<'all' | WaterKind>('all');

  const fresh = water && water.targetId === target.id ? water : null;
  const bodies = useMemo(() => {
    if (!fresh || fresh.status !== 'ready') return [];
    return fresh.bodies.filter(
      (b) => (b.pixelCount >= minPx || b.id === selectedWaterId) && (kindFilter === 'all' || waterKindOf(b, waterMeta) === kindFilter),
    );
  }, [fresh, minPx, selectedWaterId, kindFilter, waterMeta]);
  const counts = useMemo(() => {
    const c = { sea: 0, lake: 0 };
    if (fresh?.status === 'ready') for (const b of fresh.bodies) c[waterKindOf(b, waterMeta)]++;
    return c;
  }, [fresh, waterMeta]);
  const R2 = radiusKm * radiusKm;
  const selected = fresh?.status === 'ready' && selectedWaterId !== null ? fresh.bodies[selectedWaterId] : undefined;

  return (
    <Section
      title="水域（海・湖）"
      right={
        fresh?.status === 'ready' ? (
          <span className="text-[11px] text-slate-500">
            海 {counts.sea}・湖 {counts.lake}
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
        <p className="text-slate-500">「海」「湖」の役割の色がないため、水域はありません。</p>
      )}
      {fresh?.status === 'ready' && fresh.bodies.length > 0 && (
        <>
          <p className="mb-1.5 text-[10px] leading-relaxed text-slate-500">
            「海」「湖」の色を上下左右のつながり（左右の端は日付変更線でつながる）でまとめた水域です。最大の海を外洋、ほかの海色の水域を内水面（湖候補）としています。地図で水域をクリックしても選べます。
          </p>
          <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[11px]">
            <select
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value as 'all' | WaterKind)}
              className="rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-slate-200"
            >
              <option value="all">すべて</option>
              <option value="sea">海として扱う水域</option>
              <option value="lake">湖として扱う水域</option>
            </select>
            <label className="flex items-center gap-1 text-slate-400" title="これより小さい水域を一覧から隠します（計算には含めます）">
              最小
              <input
                type="number"
                min={1}
                value={minPx}
                onChange={(e) => updateView({ minWaterPx: Math.max(1, Number(e.target.value) || 1) })}
                className="w-14 rounded border border-slate-700 bg-slate-800 px-1 py-0.5 text-right text-slate-100"
              />
              px
            </label>
            <span className="ml-auto text-slate-500">
              {bodies.length.toLocaleString()} / {fresh.bodies.length.toLocaleString()}
            </span>
          </div>
          <div className="max-h-64 overflow-y-auto rounded border border-slate-800">
            {bodies.slice(0, limit).map((b) => {
              const kind = waterKindOf(b, waterMeta);
              const sel = b.id === selectedWaterId;
              return (
                <div
                  key={b.id}
                  onClick={() => !sel && requestSelectWater(b.id)}
                  className={`flex cursor-pointer items-center gap-2 border-b border-slate-800/70 px-2 py-1 ${
                    sel ? 'bg-sky-950/60' : 'hover:bg-slate-800/60'
                  }`}
                >
                  <Swatch color={keyToHex(b.colors[0] ?? 0)} />
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate ${waterMeta[b.seedKey]?.name ? 'text-slate-100' : 'text-slate-400'}`}>
                      {waterNameOf(b, waterMeta)}
                      {kind !== b.defaultKind && <span className="ml-1 text-[10px] text-amber-300">手動</span>}
                    </span>
                    <span className="block font-mono text-[10px] text-slate-500">
                      {fmtKm2(b.areaUnit * R2)} km²・{fmtInt(b.pixelCount)} px
                    </span>
                  </span>
                  <KindToggle body={b} kind={kind} />
                </div>
              );
            })}
            {bodies.length > limit && (
              <button
                type="button"
                className="w-full py-1.5 text-[11px] text-sky-300 hover:bg-slate-800"
                onClick={() => setLimit((l) => l + WATER_PAGE)}
              >
                さらに表示（残り {(bodies.length - limit).toLocaleString()}）
              </button>
            )}
          </div>
          {selected && <WaterDetails body={selected} />}
        </>
      )}
    </Section>
  );
}

function WaterDetails({ body }: { body: WaterBodyInfo }) {
  const waterMeta = useAppStore((s) => s.waterMeta);
  const updateWaterMeta = useAppStore((s) => s.updateWaterMeta);
  const wb = useAppStore((s) => s.waterBoundary);
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const selectedKey = useAppStore((s) => s.selectedKey);
  useAppStore((s) => s.palette);
  const [saveName, setSaveName] = useState('');
  const kind = waterKindOf(body, waterMeta);
  const mine = wb && wb.subject.kind === 'water' && wb.subject.seedKey === body.seedKey ? wb : null;
  const groups = mine?.groups ?? [];
  const totals = categoryTotals(groups);
  const shoreCat = kind === 'sea' ? 'coast' : 'lake';
  const shoreKm = totals[shoreCat].lengthRad * radiusKm;
  const otherKm = totals.other.lengthRad * radiusKm;
  const byCountry = aggregateGroups(groups, 'nb', (c) => c === shoreCat);
  const countryKey = selectedKey !== null && roleOfKey(selectedKey) === 'land' ? selectedKey : null;
  const touch = countryKey !== null ? byCountry.find((r) => r.value === countryKey) : undefined;
  const busy = statusText(mine);
  const shoreLabel = kind === 'sea' ? '総海岸線' : '総湖岸線';
  const meta = waterMeta[body.seedKey];

  const copyCsv = async () => {
    const csv = boundaryToCSV(
      { subject: waterNameOf(body, waterMeta), epsKm: mine?.epsKm ?? 0, radiusKm, polygonPoints: 0 },
      byCountry.map((r) => ({
        cat: r.cat,
        partner: r.value >= 0 ? colorLabel(r.value) : '透過（未塗り）',
        region: '',
        lengthKm: r.lengthRad * radiusKm,
        rawKm: r.rawLengthRad * radiusKm,
      })),
    );
    await copyText(csv);
    useAppStore.getState().toast('success', `国ごとの内訳 ${byCountry.length} 行を CSV でコピーしました`);
  };

  return (
    <div className="mt-2 space-y-2 rounded border border-sky-800/60 bg-sky-950/30 p-2">
      <div className="flex items-center gap-2">
        <input
          value={meta?.name ?? ''}
          placeholder={waterNameOf(body, {})}
          onChange={(e) => updateWaterMeta(body.seedKey, { name: e.target.value })}
          className="min-w-0 flex-1 rounded border border-slate-600 bg-slate-800 px-2 py-1 text-slate-100 outline-none focus:border-sky-500"
          aria-label="水域の名前"
        />
        <KindToggle body={body} kind={kind} />
        <button type="button" className="text-slate-400 hover:text-slate-100" onClick={() => clearSelectionNow()} title="選択を解除">
          解除 ×
        </button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[11px]">
        <dt className="text-slate-500">面積</dt>
        <dd className="font-mono text-slate-200">
          {fmtKm2(body.areaUnit * radiusKm * radiusKm)} km²（{fmtInt(body.pixelCount)} px）
        </dd>
        <dt className="text-slate-500">分類</dt>
        <dd className="text-slate-200">
          {kind === 'sea' ? '海' : '湖'}（既定: {body.defaultKind === 'sea' ? '外洋' : body.role === 'lake' ? '湖の色' : '内水面（湖候補）'}
          ）
        </dd>
        <dt className="text-slate-500">{shoreLabel}</dt>
        <dd className="font-mono text-sm font-semibold" style={{ color: CATEGORY_COLORS[shoreCat] }}>
          {mine?.status === 'ready' || groups.length ? `${fmtKm(shoreKm)} km` : '—'}
          {busy && <span className="ml-1 text-[11px] font-normal text-slate-400">{busy}</span>}
        </dd>
        {otherKm > 0 && (
          <>
            <dt className="text-slate-500">その他との境界</dt>
            <dd className="font-mono text-slate-300">{fmtKm(otherKm)} km（その他除外・透過・別の水域の色）</dd>
          </>
        )}
        {countryKey !== null && (
          <>
            <dt className="text-slate-500">選択国が接する長さ</dt>
            <dd className="font-mono text-slate-100">
              {touch ? `${fmtKm(touch.lengthRad * radiusKm)} km` : '0 km（接していません）'}
              <span className="ml-1 font-sans text-[10px] text-slate-400">{colorLabel(countryKey)}</span>
            </dd>
          </>
        )}
      </dl>
      {mine?.status === 'error' && <p className="text-red-300">失敗しました: {mine.error}</p>}
      {byCountry.length > 0 && (
        <div>
          <div className="mb-0.5 flex items-center justify-between">
            <span className="text-[10px] text-slate-500">国ごとの{CATEGORY_LABELS[shoreCat]}</span>
            <button
              type="button"
              className="rounded bg-slate-700 px-1.5 py-0.5 text-[11px] text-slate-100 hover:bg-slate-600"
              onClick={() => void copyCsv()}
            >
              CSV をコピー
            </button>
          </div>
          <div className="max-h-48 overflow-y-auto">
            <table className="w-full">
              <tbody>
                {byCountry.map((r) => (
                  <tr key={r.value} className={`border-b border-slate-800/60 ${r.value === countryKey ? 'bg-sky-900/40' : ''}`}>
                    <td className="max-w-0 truncate py-0.5 pr-1">
                      <span className="flex items-center gap-1">
                        {r.value >= 0 && <Swatch color={keyToHex(r.value)} />}
                        <span className="truncate">{r.value >= 0 ? colorLabel(r.value) : '透過（未塗り）'}</span>
                      </span>
                    </td>
                    <td className="whitespace-nowrap py-0.5 text-right font-mono text-slate-100">{fmtKm(r.lengthRad * radiusKm)} km</td>
                    <td className="whitespace-nowrap py-0.5 pl-1 text-right font-mono text-slate-400">
                      {shoreKm > 0 ? ((r.lengthRad * radiusKm * 100) / shoreKm).toFixed(1) : '—'}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (saveBoundaryRecord('waterBoundary', saveName || `${waterNameOf(body, waterMeta)} の${shoreLabel}`)) setSaveName('');
        }}
      >
        <input
          value={saveName}
          onChange={(e) => setSaveName(e.target.value)}
          placeholder={`${waterNameOf(body, waterMeta)} の${shoreLabel}`}
          className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-slate-100 outline-none focus:border-sky-500"
        />
        <button
          type="submit"
          disabled={mine?.status !== 'ready'}
          className="shrink-0 rounded bg-cyan-700 px-2 py-1 font-medium text-white hover:bg-cyan-600 disabled:opacity-40"
        >
          計測リストに保存
        </button>
      </form>
    </div>
  );
}

export function RegionMapSection() {
  const regionMap = useAppStore((s) => s.regionMap);
  const regionPalette = useAppStore((s) => s.regionPalette);
  const updateRegionEntry = useAppStore((s) => s.updateRegionEntry);
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const R2 = radiusKm * radiusKm;
  return (
    <Section
      title="海域区分マップ（任意）"
      right={
        <div className="flex gap-1">
          <button
            type="button"
            className="rounded bg-slate-700 px-1.5 py-0.5 text-[11px] text-slate-100 hover:bg-slate-600"
            onClick={exportWatersJson}
          >
            JSON 書き出し
          </button>
          <button
            type="button"
            className="rounded bg-slate-700 px-1.5 py-0.5 text-[11px] text-slate-100 hover:bg-slate-600"
            onClick={() => void importWatersJson()}
          >
            JSON 読み込み
          </button>
        </div>
      }
    >
      <p className="mb-1.5 text-[10px] leading-relaxed text-slate-500">
        海を海域ごとに塗り分けた PNG（計測対象と同じ
        2:1）を読み込むと、海岸線・湖岸線を「接している海域の色」ごとに集計します（内訳の「海域別」）。陸の部分は透過でも構いません。海域名・水域名と分類は
        JSON で書き出せます。
      </p>
      {regionMap ? (
        <>
          <div className="mb-1.5 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-slate-200" title={regionMap.name}>
              {regionMap.name}
              <span className="ml-1 text-slate-500">
                {regionMap.width}×{regionMap.height}px・{regionMap.colors.length} 色
              </span>
            </span>
            <button
              type="button"
              className="rounded bg-slate-700 px-2 py-0.5 text-slate-100 hover:bg-slate-600"
              onClick={() => void pickRegionMap()}
            >
              差し替え
            </button>
            <button
              type="button"
              className="rounded bg-slate-700 px-2 py-0.5 text-slate-100 hover:bg-slate-600"
              onClick={() => void removeRegionMap()}
            >
              外す
            </button>
          </div>
          <div className="max-h-56 space-y-1 overflow-y-auto">
            {regionMap.colors.slice(0, 300).map((c) => {
              const hex = keyToHex(c.key);
              return (
                <div key={c.key} className="flex items-center gap-2">
                  <Swatch color={hex} />
                  <input
                    value={regionPalette[hex]?.name ?? ''}
                    placeholder={hex}
                    onChange={(e) => updateRegionEntry(hex, { name: e.target.value })}
                    className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-slate-100 outline-none focus:border-sky-500"
                    aria-label={`${hex} の海域名`}
                  />
                  <span className="w-24 shrink-0 text-right font-mono text-[10px] text-slate-500">{fmtKm2(c.areaUnit * R2)} km²</span>
                </div>
              );
            })}
            {regionMap.colors.length > 300 && (
              <p className="text-amber-300">
                色が {regionMap.colors.length} 色あります（先頭 300 色のみ表示）。アンチエイリアスが残っていないか確認してください。
              </p>
            )}
          </div>
        </>
      ) : (
        <button
          type="button"
          className="rounded bg-indigo-700 px-2 py-1 font-medium text-white hover:bg-indigo-600"
          onClick={() => void pickRegionMap()}
        >
          海域区分マップ（PNG）を読み込む
        </button>
      )}
    </Section>
  );
}
