import { useEffect, useMemo, useState } from 'react';
import { searchShapes, type RealShape } from '../../lib/compare/shapes';
import { EARTH_MEAN_RADIUS_KM } from '../../lib/geo/constants';
import { useAppStore } from '../../store/appStore';
import { addShape, clearShapes, ensureShapes, removeShape, setEarthOverlay, updateShape } from '../../store/compareActions';
import { useCompareStore, type EarthOverlayMode } from '../../store/compareStore';
import { usePresetStore } from '../../store/presetStore';

const MODES: { mode: EarthOverlayMode; label: string; title: string }[] = [
  { mode: 'off', label: 'なし', title: '地球を重ねない' },
  { mode: 'land', label: '陸の形', title: '地球の陸地だけをオレンジ色で重ねる' },
  { mode: 'satellite', label: '衛星', title: '衛星写真を重ねる（初めて選んだときに読み込みます）' },
  { mode: 'satellite_labeled', label: '衛星+国境', title: '国境と国名つきの衛星写真を重ねる（初めて選んだときに読み込みます）' },
];

const km2 = (v: number) => `${v.toLocaleString('ja-JP')} km²`;

/**
 * 地図の右下の「地球と比べる」。開いている地図（架空世界）の上に、
 * 1. 地球全体を同じ緯度・経度で透かして重ねる  2. 実在の国・大陸を実際の面積のまま置いて動かす
 */
export function ComparePanel() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const { placed, selectedUid, earthMode, earthLoading, earthOpacity, shapes, shapesError } = useCompareStore();
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const isEarth = usePresetStore((s) => s.current?.id === 'earth');
  // パネルを開いたとき・保存済みの輪郭があるときに、輪郭データを読み込む
  const needShapes = open || placed.length > 0;
  useEffect(() => {
    if (needShapes) void ensureShapes();
  }, [needShapes]);
  const found = useMemo(() => (shapes ? searchShapes([...shapes.values()], query) : []), [shapes, query]);
  const active = placed.length + (earthMode === 'off' ? 0 : 1);

  return (
    <>
      {open && (
        <section
          aria-label="地球と比べる"
          className="pointer-events-auto flex max-h-[min(34rem,calc(100vh-11rem))] w-72 flex-col gap-2.5 overflow-y-auto rounded-lg border border-slate-700 bg-slate-900 p-3 text-xs text-slate-300 shadow-2xl"
        >
          {!isEarth && (
            <div>
              <h3 className="mb-1.5 text-sm font-semibold text-slate-100">地球全体を重ねる</h3>
              <div role="radiogroup" aria-label="地球の重ね方" className="flex gap-0.5 rounded-md bg-slate-800/80 p-0.5">
                {MODES.map((m) => (
                  <button
                    key={m.mode}
                    type="button"
                    role="radio"
                    aria-checked={earthMode === m.mode}
                    title={m.title}
                    onClick={() => void setEarthOverlay(m.mode)}
                    className={`flex-auto whitespace-nowrap rounded px-1 py-1 ${earthMode === m.mode ? 'bg-sky-600 font-medium text-white' : 'hover:bg-slate-700'}`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              {earthMode !== 'off' && (
                <label className="mt-2 flex items-center gap-2">
                  <span className="shrink-0">濃さ</span>
                  <input
                    type="range"
                    min={5}
                    max={100}
                    value={Math.round(earthOpacity * 100)}
                    onChange={(e) => useCompareStore.setState({ earthOpacity: Number(e.target.value) / 100 })}
                    className="min-w-0 flex-1"
                  />
                  <span className="w-9 text-right font-mono">{Math.round(earthOpacity * 100)}%</span>
                </label>
              )}
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500" role="status">
                {earthLoading
                  ? '読み込み中…'
                  : radiusKm !== EARTH_MEAN_RADIUS_KM
                    ? '同じ緯度・経度に重ねます。惑星の半径が地球と違うので、大きさの比較には下の「国・大陸を置く」を使ってください。'
                    : '同じ緯度・経度に重ねます。'}
              </p>
            </div>
          )}

          <div>
            <h3 className="text-sm font-semibold text-slate-100">実在の国・大陸を置く</h3>
            <p className="mb-1.5 mt-0.5 text-[11px] leading-relaxed text-slate-500">
              選ぶと画面の中央に出ます。地図の上でドラッグすると動かせ、どこに置いても実際の面積のままです。
            </p>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="名前で検索（例: 日本、Africa）"
              aria-label="国・大陸を検索"
              className="w-full rounded border border-slate-700 bg-slate-800 px-2 py-1 text-slate-100 outline-none focus:border-sky-500"
            />
            <ul className="mt-1 h-28 overflow-y-auto rounded border border-slate-800">
              {shapesError && (
                <li className="p-2 text-red-400">
                  輪郭データを読み込めませんでした（{shapesError}）。{' '}
                  <button type="button" className="underline" onClick={() => void ensureShapes()}>
                    再試行
                  </button>
                </li>
              )}
              {!shapes && !shapesError && <li className="p-2 text-slate-500">読み込み中…</li>}
              {shapes && found.length === 0 && <li className="p-2 text-slate-500">見つかりません</li>}
              {found.map((s) => (
                <ShapeRow key={s.id} shape={s} />
              ))}
            </ul>
          </div>

          {placed.length > 0 && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100">置いたもの（{placed.length}）</h3>
                <button type="button" onClick={clearShapes} className="rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800">
                  すべて消す
                </button>
              </div>
              <ul className="space-y-1">
                {placed.map((p) => {
                  const s = shapes?.get(p.shapeId);
                  const name = s?.name ?? p.shapeId;
                  const sel = p.uid === selectedUid;
                  return (
                    <li key={p.uid} className={`rounded border px-2 py-1 ${sel ? 'border-sky-500 bg-slate-800' : 'border-slate-800'}`}>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={p.color}
                          aria-label={`${name}の色`}
                          onChange={(e) => updateShape(p.uid, { color: e.target.value })}
                          className="h-5 w-6 shrink-0 bg-transparent"
                        />
                        <button
                          type="button"
                          aria-pressed={sel}
                          onClick={() => useCompareStore.setState({ selectedUid: sel ? null : p.uid })}
                          className="min-w-0 flex-1 truncate text-left text-slate-100"
                        >
                          {name}
                        </button>
                        <button
                          type="button"
                          aria-label={`${name}を消す`}
                          onClick={() => removeShape(p.uid)}
                          className="rounded px-1.5 text-slate-400 hover:bg-slate-700"
                        >
                          ×
                        </button>
                      </div>
                      {sel && (
                        <label className="mt-1 flex items-center gap-2">
                          <span className="shrink-0">回転</span>
                          <input
                            type="range"
                            min={-180}
                            max={180}
                            value={Math.round(p.bearing)}
                            onChange={(e) => updateShape(p.uid, { bearing: Number(e.target.value) })}
                            className="min-w-0 flex-1"
                          />
                          <span className="w-9 text-right font-mono">{Math.round(p.bearing)}°</span>
                        </label>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <p className="text-[10px] text-slate-500">出典: Natural Earth{isEarth ? '' : ' / NASA Visible Earth (Blue Marble)'}</p>
        </section>
      )}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title="地球全体や、実在の国・大陸をこの地図に重ねて大きさを比べる"
        className={`pointer-events-auto rounded-full border border-slate-700 px-3.5 py-2 text-xs font-medium leading-none shadow-xl ${
          open ? 'bg-sky-600 text-white' : 'bg-slate-900 text-slate-200 hover:bg-slate-800'
        }`}
      >
        地球と比べる{active > 0 ? `（${active}）` : ''}
      </button>
    </>
  );
}

function ShapeRow({ shape }: { shape: RealShape }) {
  return (
    <li>
      <button
        type="button"
        onClick={() => addShape(shape.id)}
        className="flex w-full items-center justify-between gap-2 px-2 py-1 text-left hover:bg-slate-800"
      >
        <span className="min-w-0 truncate text-slate-200">{shape.name}</span>
        <span className="shrink-0 font-mono text-[11px] text-slate-500">{km2(shape.areaKm2)}</span>
      </button>
    </li>
  );
}
