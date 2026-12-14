/**
 * 海岸線・湖岸線タブ：選択国のサマリーと国別国境長リスト。
 */

import { Fragment, useEffect, useMemo, useState } from 'react';
import { copyText } from '../../lib/browser';
import { categoryTotals, type GroupMeasure } from '../../lib/coast/boundary';
import { CATEGORY_COLORS } from '../../lib/coast/categories';
import { keyToHex } from '../../lib/color';
import { fmtKm } from '../../lib/format';
import { borderListToCSV, borderListToMarkdown, type BorderListRow } from '../../lib/io/borderTables';
import { useAppStore, type BoundaryResult } from '../../store/appStore';
import { colorLabel, exportWorldBordersCsv, roleOfKey, saveBorderRecord, subjectLabel, zoomToLines } from '../../store/boundaryActions';
import { Section, Swatch } from './coastUi';

type SortKey = 'length' | 'name';

interface Row {
  g: GroupMeasure;
  nb: number;
  hex: string;
  name: string;
  lengthKm: number;
  rawKm: number;
  sharePct: number;
}

function Tile({ label, value, sub, color, strong }: { label: string; value: string; sub?: string; color?: string; strong?: boolean }) {
  return (
    <div className="rounded border border-slate-800 bg-slate-900/60 px-2 py-1.5">
      <div className="flex items-center gap-1 text-[10px] text-slate-400">
        {color && <Swatch color={color} line />}
        {label}
      </div>
      <div className={`font-mono text-sm ${strong ? 'font-semibold text-sky-300' : 'text-slate-100'}`}>{value}</div>
      {sub && <div className="text-[10px] text-slate-500">{sub}</div>}
    </div>
  );
}

/** 選択国の上部サマリー（総外周・海岸線・湖岸線・陸境合計と隣接国数） */
export function BorderSummary({ boundary }: { boundary: BoundaryResult }) {
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const totals = useMemo(() => categoryTotals(boundary.groups), [boundary.groups]);
  const neighbours = boundary.groups.filter((g) => g.cat === 'border').length;
  const allRad = totals.coast.lengthRad + totals.lake.lengthRad + totals.border.lengthRad + totals.other.lengthRad;
  const ready = boundary.status === 'ready' || boundary.groups.length > 0;
  const km = (rad: number) => (ready ? `${fmtKm(rad * radiusKm)} km` : '…');
  return (
    <Section title={`${subjectLabel(boundary.subject)} のサマリー${boundary.polygon ? '（範囲内）' : ''}`}>
      <div className="grid grid-cols-2 gap-1.5">
        <Tile label="総外周" value={km(allRad)} strong sub={boundary.epsKm !== null ? `ε = ${boundary.epsKm} km` : undefined} />
        <Tile label="陸境（国境）合計" value={km(totals.border.lengthRad)} color={CATEGORY_COLORS.border} sub={`隣接 ${neighbours} か国`} />
        <Tile label="海岸線" value={km(totals.coast.lengthRad)} color={CATEGORY_COLORS.coast} />
        <Tile label="湖岸線" value={km(totals.lake.lengthRad)} color={CATEGORY_COLORS.lake} />
      </div>
      {totals.other.lengthRad > 0 && (
        <p className="mt-1 text-[10px] text-slate-500">
          総外周には、その他除外領域・透過部分との境界 {fmtKm(totals.other.lengthRad * radiusKm)} km を含みます（陸境合計には含みません）。
        </p>
      )}
    </Section>
  );
}

/** 国別国境長リスト */
export function CountryBorderList({ boundary }: { boundary: BoundaryResult }) {
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const palette = useAppStore((s) => s.palette);
  const highlight = useAppStore((s) => s.coastView.highlight);
  const updateView = useAppStore((s) => s.updateCoastView);
  const setHover = useAppStore((s) => s.setBoundaryHover);
  const busy = useAppStore((s) => s.busy);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'length', desc: true });
  const [saveName, setSaveName] = useState('');

  // パネルを閉じたり国を替えたりしたら、マウスを乗せていたときの強調を消す
  useEffect(() => () => setHover(null), [setHover, boundary.subject]);

  const borderGroups = useMemo(() => boundary.groups.filter((g) => g.cat === 'border'), [boundary.groups]);
  const totalRad = borderGroups.reduce((s, g) => s + g.lengthRad, 0);
  const rows: Row[] = useMemo(() => {
    const list = borderGroups.map((g) => {
      const hex = keyToHex(g.nb);
      return {
        g,
        nb: g.nb,
        hex,
        name: palette[hex]?.name ?? '',
        lengthKm: g.lengthRad * radiusKm,
        rawKm: g.rawLengthRad * radiusKm,
        sharePct: totalRad > 0 ? (g.lengthRad / totalRad) * 100 : 0,
      };
    });
    const dir = sort.desc ? -1 : 1;
    list.sort((a, b) => {
      if (sort.key === 'length') return dir * (a.lengthKm - b.lengthKm) || a.hex.localeCompare(b.hex);
      // 名前のない国は名前のある国の後ろ（HEX 順）
      if (!a.name !== !b.name) return a.name ? -1 : 1;
      return dir * (a.name || a.hex).localeCompare(b.name || b.hex, 'ja');
    });
    return list;
  }, [borderGroups, palette, radiusKm, totalRad, sort]);

  // その他除外領域（役割「除外」の色）との境界。透過部分は除く
  const excluded = useMemo(
    () => boundary.groups.filter((g) => g.cat === 'other' && g.nb >= 0 && roleOfKey(g.nb) === 'excluded'),
    [boundary.groups],
  );
  const excludedRad = excluded.reduce((s, g) => s + g.lengthRad, 0);

  const pinned = highlight?.by === 'nb' && highlight.cat === 'border' ? highlight.value : null;
  const pinnedRow = rows.find((r) => r.nb === pinned) ?? null;
  const meta = () => ({
    subject: subjectLabel(boundary.subject),
    epsKm: boundary.epsKm ?? 0,
    radiusKm,
    polygonPoints: boundary.polygon?.length ?? 0,
  });
  const tableRows = (): BorderListRow[] =>
    rows.map((r) => ({
      hex: r.hex,
      name: r.name,
      lengthKm: r.lengthKm,
      sharePct: r.sharePct,
      segmentCount: r.g.segmentCount,
      rawKm: r.rawKm,
    }));

  const copy = async (kind: 'csv' | 'md') => {
    const text = kind === 'csv' ? borderListToCSV(meta(), tableRows()) : borderListToMarkdown(meta(), tableRows());
    await copyText(text);
    useAppStore.getState().toast('success', `国別国境長 ${rows.length} 行を${kind === 'csv' ? ' CSV' : ' Markdown 表'}でコピーしました`);
  };

  const sortButton = (key: SortKey, label: string, align: 'left' | 'right') => {
    const active = sort.key === key;
    return (
      <button
        type="button"
        className={`inline-flex items-center gap-0.5 hover:text-slate-200 ${active ? 'text-slate-200' : ''} ${align === 'right' ? 'flex-row-reverse' : ''}`}
        onClick={() => setSort(active ? { key, desc: !sort.desc } : { key, desc: key === 'length' })}
        title={`${label}で並べ替え`}
      >
        {label}
        <span className="w-2 text-[9px]">{active ? (sort.desc ? '▼' : '▲') : ''}</span>
      </button>
    );
  };

  const ready = boundary.status === 'ready';
  return (
    <Section
      title={`国別国境長リスト${boundary.polygon ? '（範囲内）' : ''}`}
      right={
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void copy('csv')}
            disabled={rows.length === 0}
            className="rounded bg-slate-700 px-1.5 py-0.5 text-[11px] text-slate-100 hover:bg-slate-600 disabled:opacity-40"
          >
            CSVコピー
          </button>
          <button
            type="button"
            onClick={() => void copy('md')}
            disabled={rows.length === 0}
            className="rounded bg-slate-700 px-1.5 py-0.5 text-[11px] text-slate-100 hover:bg-slate-600 disabled:opacity-40"
          >
            Markdown表コピー
          </button>
        </div>
      }
    >
      {rows.length === 0 ? (
        <p className="text-slate-500">{ready ? 'ほかの領土と接していません（島国・飛び地なし）。' : '計測中…'}</p>
      ) : (
        <div className="max-h-80 overflow-y-auto" onMouseLeave={() => setHover(null)}>
          <table className="w-full">
            <thead className="sticky top-0 bg-slate-900 text-[10px] text-slate-500">
              <tr>
                <th className="py-0.5 text-left font-normal">{sortButton('name', '隣接国', 'left')}</th>
                <th className="py-0.5 text-right font-normal">{sortButton('length', '国境長 km', 'right')}</th>
                <th className="py-0.5 text-right font-normal">陸境シェア</th>
                <th className="py-0.5 pl-1 text-right font-normal" title="接している区間の数（飛び地などで分かれていると 2 以上）">
                  区間
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const active = pinned === r.nb;
                const label = r.name || r.hex;
                return (
                  <Fragment key={r.nb}>
                    <tr
                      onMouseEnter={() => setHover({ by: 'nb', cat: 'border', value: r.nb })}
                      onClick={() => {
                        updateView({ highlight: active ? null : { by: 'nb', cat: 'border', value: r.nb } });
                        setSaveName('');
                      }}
                      className={`cursor-pointer border-b border-slate-800/60 ${active ? 'bg-orange-950/50' : 'hover:bg-slate-800/60'}`}
                      title="マウスを乗せると地図上で強調・クリックで固定"
                    >
                      <td className="max-w-0 py-0.5 pr-1 text-slate-200">
                        <span className="flex items-center gap-1.5" title={`${label}（${r.hex}）`}>
                          <Swatch color={r.hex} />
                          <span className={`truncate ${r.name ? '' : 'font-mono text-slate-400'}`}>{label}</span>
                        </span>
                      </td>
                      <td
                        className="whitespace-nowrap py-0.5 text-right font-mono text-slate-100"
                        title={`ピクセル辺のまま ${fmtKm(r.rawKm)} km`}
                      >
                        {fmtKm(r.lengthKm)}
                      </td>
                      <td className="whitespace-nowrap py-0.5 pl-1 text-right font-mono text-slate-400">{r.sharePct.toFixed(1)}%</td>
                      <td className="whitespace-nowrap py-0.5 pl-1 text-right font-mono text-slate-400">{r.g.segmentCount}</td>
                    </tr>
                    {active && pinnedRow && (
                      <tr className="bg-orange-950/30">
                        <td colSpan={4} className="px-1.5 py-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => zoomToLines(pinnedRow.g.latlon)}
                              className="rounded bg-slate-700 px-2 py-0.5 text-slate-100 hover:bg-slate-600"
                            >
                              この国境にズーム
                            </button>
                            <form
                              className="flex min-w-0 flex-1 gap-1"
                              onSubmit={(e) => {
                                e.preventDefault();
                                if (saveBorderRecord(r.nb, saveName)) setSaveName('');
                              }}
                            >
                              <input
                                value={saveName}
                                onChange={(e) => setSaveName(e.target.value)}
                                placeholder={`${subjectLabel(boundary.subject)} – ${colorLabel(r.nb)} 国境`}
                                className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-slate-100 outline-none focus:border-sky-500"
                              />
                              <button
                                type="submit"
                                disabled={!ready}
                                className="shrink-0 rounded bg-cyan-700 px-2 py-0.5 font-medium text-white hover:bg-cyan-600 disabled:opacity-40"
                              >
                                計測リストに保存
                              </button>
                            </form>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              <tr className="border-t border-slate-700 text-slate-300">
                <td className="py-1 font-medium">陸境合計（{rows.length} か国）</td>
                <td className="py-1 text-right font-mono font-semibold text-orange-300">{fmtKm(totalRad * radiusKm)}</td>
                <td className="py-1 pl-1 text-right font-mono text-slate-400">100%</td>
                <td className="py-1 pl-1 text-right font-mono text-slate-400">{rows.reduce((s, r) => s + r.g.segmentCount, 0)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      {excludedRad > 0 && (
        <div
          className="mt-1.5 flex items-center justify-between rounded border border-slate-800 bg-slate-900/60 px-2 py-1 text-slate-400"
          title={excluded.map((g) => `${colorLabel(g.nb)}: ${fmtKm(g.lengthRad * radiusKm)} km`).join('\n')}
        >
          <span className="flex items-center gap-1.5">
            <Swatch color={CATEGORY_COLORS.other} line />
            その他除外領域との境界（{excluded.length} 地域）
          </span>
          <span className="font-mono">{fmtKm(excludedRad * radiusKm)} km</span>
        </div>
      )}
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void exportWorldBordersCsv()}
          className="rounded bg-orange-700 px-2 py-1 font-medium text-white hover:bg-orange-600 disabled:opacity-40"
          title="地図上で隣り合うすべての国のペア（重複なし）の国境長を、いまの ε で書き出します"
        >
          世界全ペア国境長CSV書き出し
        </button>
        {pinned !== null && (
          <button type="button" className="text-[11px] text-sky-300 hover:underline" onClick={() => updateView({ highlight: null })}>
            強調を解除
          </button>
        )}
      </div>
      <p className="mt-1 text-[10px] leading-relaxed text-slate-500">
        国境は国のペアごとに、三国国境・海との接点などの結節点を固定して平滑化するため、どちらの国から測っても同じ長さになります。陸境シェアは陸境合計に対する割合。
      </p>
    </Section>
  );
}
