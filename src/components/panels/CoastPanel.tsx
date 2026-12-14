import { useMemo, useState } from 'react';
import { summarize } from '../../lib/analysis/summary';
import { copyText } from '../../lib/browser';
import { aggregateGroups, BOUNDARY_CATEGORIES, categoryTotals } from '../../lib/coast/boundary';
import { CATEGORY_COLORS, CATEGORY_HINTS, CATEGORY_LABELS } from '../../lib/coast/categories';
import { keyToHex } from '../../lib/color';
import { fmtKm, fmtKm2 } from '../../lib/format';
import { boundaryToCSV } from '../../lib/io/boundaryCsv';
import { ROLE_LABELS } from '../../lib/model';
import { useAppStore, type BoundaryResult } from '../../store/appStore';
import {
  partnerLabel,
  regionLabel,
  roleOfKey,
  runBoundaryForColor,
  saveBoundaryRecord,
  setCoastEpsilon,
  boundaryStatusText as statusText,
  subjectLabel,
} from '../../store/boundaryActions';
import { requestSelectColor } from '../../store/selectionActions';
import { BorderSummary, CountryBorderList } from './CoastBorderList';
import { Section, Swatch } from './coastUi';
import { RegionMapSection, WaterBodiesSection } from './CoastWaterSections';

const EPS_PRESETS = [1, 5, 10, 25, 50, 100];
const EPS_MIN = 0.1;
const EPS_MAX = 1000;

export function CoastPanel() {
  const target = useAppStore((s) => s.target);
  const palette = useAppStore((s) => s.palette);
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const selectedKey = useAppStore((s) => s.selectedKey);
  const boundary = useAppStore((s) => s.boundary);

  const landRows = useMemo(() => {
    if (!target) return [];
    return summarize(target.stats, palette, radiusKm)
      .rows.filter((r) => r.role === 'land')
      .sort((a, b) => b.areaKm2 - a.areaKm2);
  }, [target, palette, radiusKm]);

  if (!target) {
    return (
      <div className="p-6 text-sm leading-relaxed text-slate-400">
        計測対象レイヤーを読み込むと、国ごとの海岸線・湖岸線・国境の長さと、海・湖（水域）の一覧をここに表示します。
      </div>
    );
  }

  const hasNonLand = target.stats.colors.some((c) => roleOfKey(c.key) !== 'land');
  const subjectKey = boundary?.subject.kind === 'color' && boundary.targetId === target.id ? boundary.subject.key : null;
  const selectedRole = selectedKey !== null ? roleOfKey(selectedKey) : null;

  return (
    <div className="h-full overflow-y-auto">
      <Section title="対象の国（領土の色）">
        <div className="flex gap-2">
          <select
            value={subjectKey ?? ''}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) return;
              const key = Number(v);
              // 選択固定中にほかの国へは切り替えない（解除は「解除 ×」）
              if (requestSelectColor(key) === 'blocked') return;
              void runBoundaryForColor(key);
            }}
            className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-1 text-slate-100"
          >
            <option value="">— 地図で国をクリック、または一覧から選択 —</option>
            {landRows.map((r) => (
              <option key={r.key} value={r.key}>
                {r.name || '（名前未設定）'} {r.hex}・{fmtKm2(r.areaKm2)} km²
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={subjectKey === null || boundary?.status === 'extracting'}
            onClick={() => subjectKey !== null && void runBoundaryForColor(subjectKey)}
            className="shrink-0 rounded bg-slate-700 px-2 py-1 text-slate-100 hover:bg-slate-600 disabled:opacity-40"
            title="役割や水域の設定を変えた後に、抽出からやり直します"
          >
            再計算
          </button>
        </div>
        {!hasNonLand && (
          <p className="mt-1.5 rounded border border-amber-600/40 bg-amber-950/30 px-2 py-1 text-amber-200">
            「海」「湖」の役割の色がありません。面積・パレットタブで海の色の役割を「海」にすると海岸線を判定できます（いまは国境とその他だけになります）。
          </p>
        )}
        {selectedKey !== null && selectedRole !== 'land' && (
          <p className="mt-1.5 text-slate-400">
            選択中の色 {keyToHex(selectedKey)} は「{ROLE_LABELS[selectedRole!]}
            」です。地図で海・湖をクリックすると、下の「水域」でその水域の岸線を見られます。
          </p>
        )}
      </Section>

      {boundary && boundary.targetId === target.id && boundary.subject.kind === 'color' ? (
        <BoundaryDetails boundary={boundary} />
      ) : (
        <Section title="計測結果">
          <p className="text-slate-500">国を選ぶと、海岸線（海）・湖岸線（湖）・国境（ほかの領土）・その他に分けて長さを測ります。</p>
          <EpsilonControl />
        </Section>
      )}

      <WaterBodiesSection />
      <RegionMapSection />
    </div>
  );
}

function BoundaryDetails({ boundary }: { boundary: BoundaryResult }) {
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const view = useAppStore((s) => s.coastView);
  const updateView = useAppStore((s) => s.updateCoastView);
  const regionMap = useAppStore((s) => s.regionMap);
  // 名前の変更を内訳表に反映するため
  useAppStore((s) => s.palette);
  useAppStore((s) => s.waterMeta);
  useAppStore((s) => s.regionPalette);
  useAppStore((s) => s.water);
  const [by, setBy] = useState<'nb' | 'reg'>('nb');
  const [saveName, setSaveName] = useState('');

  const totals = useMemo(() => categoryTotals(boundary.groups), [boundary.groups]);
  const allShown = BOUNDARY_CATEGORIES.every((c) => view.show[c]);
  const sumKm = BOUNDARY_CATEGORIES.reduce((s, c) => s + totals[c].lengthRad, 0) * radiusKm;
  const sumRawKm = BOUNDARY_CATEGORIES.reduce((s, c) => s + totals[c].rawLengthRad, 0) * radiusKm;
  const groupBy = by === 'reg' && regionMap ? 'reg' : 'nb';
  const rows = useMemo(() => aggregateGroups(boundary.groups, groupBy, (c) => view.show[c]), [boundary.groups, groupBy, view.show]);
  const rowsTotal = rows.reduce((s, r) => s + r.lengthRad, 0);
  const busy = statusText(boundary);
  const filtered = boundary.polygon !== null;
  const h = view.highlight;

  const copyCsv = async () => {
    const csv = boundaryToCSV(
      { subject: subjectLabel(boundary.subject), epsKm: boundary.epsKm ?? 0, radiusKm, polygonPoints: boundary.polygon?.length ?? 0 },
      rows.map((r) => ({
        cat: r.cat,
        partner: groupBy === 'nb' ? partnerLabel({ cat: r.cat, nb: r.value }, 'color') : '',
        region: groupBy === 'reg' ? regionLabel(r.value) : '',
        lengthKm: r.lengthRad * radiusKm,
        rawKm: r.rawLengthRad * radiusKm,
      })),
    );
    await copyText(csv);
    useAppStore.getState().toast('success', `内訳 ${rows.length} 行を CSV でコピーしました`);
  };

  return (
    <>
      <BorderSummary boundary={boundary} />
      <Section
        title={`種別ごとの表示と長さ${filtered ? '（範囲内）' : ''}`}
        right={busy ? <span className="text-[11px] text-sky-300">{busy}</span> : null}
      >
        {boundary.status === 'error' && <p className="mb-1 text-red-300">失敗しました: {boundary.error}</p>}
        <table className="w-full">
          <tbody>
            {BOUNDARY_CATEGORIES.map((c) => {
              const t = totals[c];
              const active = h?.by === 'cat' && h.cat === c;
              return (
                <tr key={c} className={active ? 'bg-sky-950/50' : ''}>
                  <td className="w-5 py-0.5">
                    <input
                      type="checkbox"
                      checked={view.show[c]}
                      onChange={(e) => updateView({ show: { ...view.show, [c]: e.target.checked } })}
                      aria-label={`${CATEGORY_LABELS[c]}を表示`}
                    />
                  </td>
                  <td className="py-0.5">
                    <button
                      type="button"
                      className="flex items-center gap-1.5 text-left hover:text-slate-50"
                      title={`${CATEGORY_HINTS[c]}（クリックで地図上で強調）`}
                      onClick={() => updateView({ highlight: active ? null : { by: 'cat', cat: c, value: 0 } })}
                    >
                      <Swatch color={CATEGORY_COLORS[c]} line />
                      <span className={view.show[c] ? 'text-slate-100' : 'text-slate-500'}>{CATEGORY_LABELS[c]}</span>
                    </button>
                  </td>
                  <td className="py-0.5 text-right font-mono text-sm text-slate-100">{fmtKm(t.lengthRad * radiusKm)} km</td>
                  <td className="py-0.5 pl-2 text-right font-mono text-[10px] text-slate-500" title="ピクセル辺のままの長さ">
                    {fmtKm(t.rawLengthRad * radiusKm)}
                  </td>
                </tr>
              );
            })}
            <tr className="border-t border-slate-700">
              <td className="w-5 py-1">
                <input
                  type="checkbox"
                  checked={allShown}
                  onChange={(e) =>
                    updateView({
                      show: { coast: e.target.checked, lake: e.target.checked, border: e.target.checked, other: e.target.checked },
                    })
                  }
                  aria-label="外周すべてを表示"
                />
              </td>
              <td className="py-1 font-medium text-slate-200">外周すべて</td>
              <td className="py-1 text-right font-mono text-sm font-semibold text-sky-300">{fmtKm(sumKm)} km</td>
              <td className="py-1 pl-2 text-right font-mono text-[10px] text-slate-500">{fmtKm(sumRawKm)}</td>
            </tr>
          </tbody>
        </table>
        <p className="mt-1 text-[10px] text-slate-500">
          右端の小さな数字はピクセル辺のままの長さ（階段状の過大評価を含む）。チェックで地図の表示と内訳表の対象を切り替えます。
        </p>
        <EpsilonControl />
      </Section>

      <CountryBorderList boundary={boundary} />

      <AreaFilterSection />

      <Section
        title="内訳"
        right={
          <div className="flex items-center gap-1">
            <div className="flex overflow-hidden rounded border border-slate-700 text-[11px]">
              <button
                type="button"
                onClick={() => setBy('nb')}
                className={`px-1.5 py-0.5 ${groupBy === 'nb' ? 'bg-sky-800 text-white' : 'text-slate-300 hover:bg-slate-800'}`}
              >
                相手別
              </button>
              <button
                type="button"
                onClick={() => setBy('reg')}
                disabled={!regionMap}
                title={regionMap ? '海域区分マップの色ごと' : '海域区分マップを読み込むと使えます'}
                className={`px-1.5 py-0.5 ${groupBy === 'reg' ? 'bg-sky-800 text-white' : 'text-slate-300 hover:bg-slate-800'} disabled:opacity-40`}
              >
                海域別
              </button>
            </div>
            <button
              type="button"
              onClick={() => void copyCsv()}
              disabled={rows.length === 0}
              className="rounded bg-slate-700 px-1.5 py-0.5 text-[11px] text-slate-100 hover:bg-slate-600 disabled:opacity-40"
            >
              CSV をコピー
            </button>
          </div>
        }
      >
        {rows.length === 0 ? (
          <p className="text-slate-500">{boundary.status === 'ready' ? '表示中の種別に該当する境界がありません。' : '計測中…'}</p>
        ) : (
          <div className="max-h-72 overflow-y-auto">
            <table className="w-full">
              <thead className="sticky top-0 bg-slate-900 text-[10px] text-slate-500">
                <tr>
                  <th className="py-0.5 text-left font-normal">種別</th>
                  <th className="py-0.5 text-left font-normal">{groupBy === 'nb' ? '相手（隣国・水域）' : '海域区分'}</th>
                  <th className="py-0.5 text-right font-normal">km</th>
                  <th className="py-0.5 text-right font-normal">%</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const active = h !== null && h.by === groupBy && h.cat === r.cat && h.value === r.value;
                  const label = groupBy === 'nb' ? partnerLabel({ cat: r.cat, nb: r.value }, 'color') : regionLabel(r.value);
                  return (
                    <tr
                      key={`${r.cat}|${r.value}`}
                      onClick={() => updateView({ highlight: active ? null : { by: groupBy, cat: r.cat, value: r.value } })}
                      className={`cursor-pointer border-b border-slate-800/60 ${active ? 'bg-sky-950/60' : 'hover:bg-slate-800/60'}`}
                      title="クリックで地図上で強調"
                    >
                      <td className="whitespace-nowrap py-0.5 pr-1">
                        <span className="flex items-center gap-1">
                          <Swatch color={CATEGORY_COLORS[r.cat]} line />
                          {CATEGORY_LABELS[r.cat]}
                        </span>
                      </td>
                      <td className="max-w-0 truncate py-0.5 pr-1 text-slate-200" title={label}>
                        <span className="flex items-center gap-1">
                          {r.value >= 0 && (groupBy === 'reg' || r.cat === 'border' || r.cat === 'other') && (
                            <Swatch color={keyToHex(r.value)} />
                          )}
                          <span className="truncate">{label}</span>
                        </span>
                      </td>
                      <td className="whitespace-nowrap py-0.5 text-right font-mono text-slate-100">{fmtKm(r.lengthRad * radiusKm)}</td>
                      <td className="whitespace-nowrap py-0.5 pl-1 text-right font-mono text-slate-400">
                        {rowsTotal > 0 ? ((r.lengthRad / rowsTotal) * 100).toFixed(1) : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {h && (
          <button type="button" className="mt-1 text-[11px] text-sky-300 hover:underline" onClick={() => updateView({ highlight: null })}>
            強調を解除
          </button>
        )}
      </Section>

      <Section title="計測リストに保存">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (saveBoundaryRecord('boundary', saveName)) setSaveName('');
          }}
        >
          <input
            value={saveName}
            onChange={(e) => setSaveName(e.target.value)}
            placeholder={`${subjectLabel(boundary.subject)} の境界${filtered ? '（範囲）' : ''}`}
            className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-slate-100 outline-none focus:border-sky-500"
          />
          <button
            type="submit"
            disabled={boundary.status !== 'ready'}
            className="shrink-0 rounded bg-cyan-700 px-2 py-1 font-medium text-white hover:bg-cyan-600 disabled:opacity-40"
          >
            保存
          </button>
        </form>
        <p className="mt-1 text-[10px] text-slate-500">種別ごとの合計・内訳・計測スケール・範囲を、計測リストタブに残します。</p>
      </Section>
    </>
  );
}

function AreaFilterSection() {
  const areaFilter = useAppStore((s) => s.areaFilter);
  const mode = useAppStore((s) => s.mode);
  const setMode = useAppStore((s) => s.setMode);
  const setAreaFilter = useAppStore((s) => s.setAreaFilter);
  return (
    <Section title="範囲指定（多角形）">
      {mode === 'area' ? (
        <p className="text-amber-200">地図上で範囲の頂点をクリックしてください（ダブルクリック・Enter・右クリックで確定、Esc で取消）。</p>
      ) : areaFilter ? (
        <div className="flex items-center gap-2">
          <span className="flex-1 text-amber-200">範囲内（{areaFilter.length} 点の多角形）の境界だけを計測中</span>
          <button
            type="button"
            className="rounded bg-slate-700 px-2 py-1 text-slate-100 hover:bg-slate-600"
            onClick={() => setMode('area')}
          >
            描き直す
          </button>
          <button
            type="button"
            className="rounded bg-slate-700 px-2 py-1 text-slate-100 hover:bg-slate-600"
            onClick={() => setAreaFilter(null)}
          >
            解除
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <span className="flex-1 text-slate-400">地図上に多角形を描き、その内側の海岸線・湖岸線・国境だけを測ります。</span>
          <button
            type="button"
            className="shrink-0 rounded bg-amber-700 px-2 py-1 font-medium text-white hover:bg-amber-600"
            onClick={() => setMode('area')}
          >
            範囲を描く
          </button>
        </div>
      )}
      <p className="mt-1 text-[10px] text-slate-500">
        頂点は大円で結ばれます。辺の中点が範囲の内側にある境界だけを数えます（半球より小さい範囲）。
      </p>
    </Section>
  );
}

function EpsilonControl() {
  const epsKm = useAppStore((s) => s.coastEpsKm);
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const target = useAppStore((s) => s.target);
  const lo = Math.log(EPS_MIN);
  const hi = Math.log(EPS_MAX);
  const pos = Math.round(((Math.log(Math.min(EPS_MAX, Math.max(EPS_MIN, epsKm))) - lo) / (hi - lo)) * 1000);
  const pxKm = target ? (Math.PI * radiusKm) / target.height : 0;
  return (
    <div className="mt-2 space-y-1">
      <div className="flex items-center gap-2">
        <span className="w-20 shrink-0 text-slate-400" title="この長さより小さな凹凸をならしてから測ります（海岸線のパラドックス）">
          計測スケール ε
        </span>
        <input
          type="range"
          min={0}
          max={1000}
          value={pos}
          className="min-w-0 flex-1"
          onChange={(e) => setCoastEpsilon(Number(Math.exp(lo + (Number(e.target.value) / 1000) * (hi - lo)).toPrecision(3)))}
        />
        <span className="w-16 shrink-0 text-right font-mono text-slate-100">{epsKm < 10 ? epsKm.toFixed(1) : Math.round(epsKm)} km</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {EPS_PRESETS.map((e) => (
          <button
            key={e}
            type="button"
            onClick={() => setCoastEpsilon(e)}
            className={`rounded px-1.5 py-0.5 ${Math.abs(epsKm - e) < 1e-9 ? 'bg-sky-700 text-white' : 'bg-slate-700 text-slate-200 hover:bg-slate-600'}`}
          >
            {e} km
          </button>
        ))}
      </div>
      {target && epsKm < pxKm && (
        <p className="text-amber-300">ε が 1 ピクセル（約 {fmtKm(pxKm)} km）より小さいため、ピクセルの階段による過大評価がほぼ残ります。</p>
      )}
    </div>
  );
}
