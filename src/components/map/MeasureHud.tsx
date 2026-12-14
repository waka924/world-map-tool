import { useEffect, useState } from 'react';
import { greatCircleDistance, polylineLength } from '../../lib/geo/distance';
import { formatLatLon } from '../../lib/geo/format';
import { fmtKm } from '../../lib/format';
import { MEASURE_KIND_COLORS, MEASURE_KIND_LABELS, type MeasureKind } from '../../lib/model';
import { useAppStore, useCursorStore } from '../../store/appStore';

/** 地図左上の計測パネル：操作説明・リアルタイム距離・保存フォーム */
export function MeasureHud() {
  const mode = useAppStore((s) => s.mode);
  const draft = useAppStore((s) => s.draft);
  const radiusKm = useAppStore((s) => s.settings.radiusKm);
  const cursor = useCursorStore((s) => s.cursor);
  const popDraftPoint = useAppStore((s) => s.popDraftPoint);
  const finishDraft = useAppStore((s) => s.finishDraft);
  const cancelDraft = useAppStore((s) => s.cancelDraft);

  const pts = draft?.points ?? [];
  const total = polylineLength(pts, radiusKm);
  const lastSeg = pts.length >= 2 ? greatCircleDistance(pts[pts.length - 2], pts[pts.length - 1], radiusKm) : null;
  const live =
    draft && !draft.finished && pts.length > 0 && cursor
      ? greatCircleDistance(pts[pts.length - 1], { lat: cursor.lat, lon: cursor.lon }, radiusKm)
      : null;

  return (
    <div
      className="absolute left-3 top-3 w-72 rounded-lg border border-slate-700 bg-slate-900/92 p-3 text-xs text-slate-300 shadow-xl backdrop-blur"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-semibold text-slate-100">
          {mode === 'distance' ? '2点距離' : mode === 'area' ? '計測範囲の指定' : 'ポリライン計測'}
          {draft?.editingId && <span className="ml-1 text-amber-300">（編集中）</span>}
        </span>
        {draft && (
          <button type="button" className="text-slate-400 hover:text-slate-100" onClick={cancelDraft} title="取消 (Esc)">
            取消
          </button>
        )}
      </div>

      {mode === 'distance' && (
        <>
          {pts.length === 0 && <p>地図上で 1 点目をクリックしてください。</p>}
          {pts.length === 1 && !draft?.finished && (
            <>
              <p className="mb-1">2 点目をクリックしてください。</p>
              <p className="text-slate-400">始点: {formatLatLon(pts[0])}</p>
              {live !== null && <Stat label="カーソルまで" value={`${fmtKm(live)} km`} />}
            </>
          )}
          {draft?.finished && (
            <>
              <Stat label="大円距離" value={`${fmtKm(total)} km`} big />
              <p className="mt-1 text-slate-400">
                {formatLatLon(pts[0])} → {formatLatLon(pts[1])}
              </p>
              <p className="mt-1 text-slate-500">地図をクリックすると新しい計測を始めます。</p>
              <SaveForm defaultKind="route" />
            </>
          )}
        </>
      )}

      {mode === 'area' && (
        <>
          <p className="mb-1 text-slate-300">海岸線・湖岸線・国境を測る範囲を多角形で囲みます。</p>
          <ul className="mb-2 space-y-0.5 text-slate-400">
            <li>クリック: 頂点を追加 / ドラッグ: 頂点を移動</li>
            <li>BackSpace: 1 点戻る / Esc: 取消</li>
            <li>ダブルクリック・Enter・右クリック: 確定（3 点以上）</li>
          </ul>
          <Stat label="頂点数" value={`${pts.length}`} />
          <div className="mt-2 flex gap-2">
            <HudButton onClick={popDraftPoint} disabled={pts.length === 0}>
              1 点戻る
            </HudButton>
            <button
              type="button"
              className="flex-1 rounded bg-amber-600 px-2 py-1 font-medium text-white hover:bg-amber-500 disabled:opacity-40"
              disabled={pts.length < 3}
              onClick={finishDraft}
            >
              この範囲で計測
            </button>
          </div>
        </>
      )}

      {mode === 'polyline' && (
        <>
          {!draft?.finished && (
            <ul className="mb-2 space-y-0.5 text-slate-400">
              <li>クリック: 頂点を追加 / ドラッグ: 頂点を移動</li>
              <li>BackSpace: 1 点戻る / Esc: 取消</li>
              <li>ダブルクリック・Enter・右クリック: 確定</li>
            </ul>
          )}
          <div className="grid grid-cols-2 gap-x-3 gap-y-1">
            <Stat label="総距離" value={`${fmtKm(total)} km`} big />
            <Stat label="頂点数" value={`${pts.length}`} />
            <Stat label="直前区間" value={lastSeg === null ? '—' : `${fmtKm(lastSeg)} km`} />
            {live !== null && <Stat label="カーソルまで" value={`${fmtKm(live)} km`} />}
          </div>
          {draft && !draft.finished && (
            <div className="mt-2 flex gap-2">
              <HudButton onClick={popDraftPoint} disabled={pts.length === 0}>
                1点戻る
              </HudButton>
              <HudButton onClick={finishDraft} disabled={pts.length < 2} primary>
                確定
              </HudButton>
            </div>
          )}
          {draft?.finished && <SaveForm defaultKind="river" />}
        </>
      )}
    </div>
  );
}

function Stat({ label, value, big }: { label: string; value: string; big?: boolean }) {
  return (
    <div>
      <div className="text-[10px] text-slate-500">{label}</div>
      <div className={big ? 'font-mono text-base font-semibold text-cyan-300' : 'font-mono text-slate-100'}>{value}</div>
    </div>
  );
}

function HudButton({
  children,
  onClick,
  disabled,
  primary,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`flex-1 rounded px-2 py-1 font-medium disabled:opacity-40 ${
        primary ? 'bg-cyan-600 text-white hover:bg-cyan-500' : 'bg-slate-700 text-slate-100 hover:bg-slate-600'
      }`}
    >
      {children}
    </button>
  );
}

function SaveForm({ defaultKind }: { defaultKind: MeasureKind }) {
  const draft = useAppStore((s) => s.draft);
  const measurements = useAppStore((s) => s.measurements);
  const saveDraft = useAppStore((s) => s.saveDraft);
  const editing = draft?.editingId ? measurements.find((m) => m.id === draft.editingId) : undefined;

  const [kind, setKind] = useState<MeasureKind>(editing?.kind ?? defaultKind);
  const [name, setName] = useState(
    editing?.name ?? `${MEASURE_KIND_LABELS[defaultKind]} ${measurements.filter((m) => m.kind === defaultKind).length + 1}`,
  );
  const [color, setColor] = useState(editing?.color ?? MEASURE_KIND_COLORS[defaultKind]);
  const [colorTouched, setColorTouched] = useState(Boolean(editing));

  useEffect(() => {
    if (!colorTouched) setColor(MEASURE_KIND_COLORS[kind]);
  }, [kind, colorTouched]);

  const submit = () => {
    if (!name.trim()) return;
    saveDraft({ name: name.trim(), kind, color });
    useAppStore.getState().setTab('measure');
    useAppStore.getState().toast('success', `「${name.trim()}」を計測リストに${editing ? '更新' : '保存'}しました`);
  };

  return (
    <form
      className="mt-3 space-y-2 border-t border-slate-700 pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="block">
        <span className="text-[10px] text-slate-500">名前</span>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="mt-0.5 w-full rounded border border-slate-600 bg-slate-800 px-2 py-1 text-slate-100 outline-none focus:border-cyan-500"
        />
      </label>
      <div className="flex items-end gap-2">
        <label className="flex-1">
          <span className="text-[10px] text-slate-500">種別</span>
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as MeasureKind)}
            className="mt-0.5 w-full rounded border border-slate-600 bg-slate-800 px-1 py-1 text-slate-100"
          >
            {(Object.keys(MEASURE_KIND_LABELS) as MeasureKind[]).map((k) => (
              <option key={k} value={k}>
                {MEASURE_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="text-[10px] text-slate-500">色</span>
          <input
            type="color"
            value={color}
            onChange={(e) => {
              setColor(e.target.value.toUpperCase());
              setColorTouched(true);
            }}
            className="mt-0.5 block h-7 w-10 cursor-pointer rounded border border-slate-600 bg-slate-800"
          />
        </label>
      </div>
      <div className="flex gap-2">
        {draft?.tool === 'polyline' && (
          <HudButton onClick={() => useAppStore.setState((s) => (s.draft ? { draft: { ...s.draft, finished: false } } : {}))}>
            編集に戻る
          </HudButton>
        )}
        <button
          type="submit"
          className="flex-1 rounded bg-cyan-600 px-2 py-1 font-medium text-white hover:bg-cyan-500 disabled:opacity-40"
          disabled={!name.trim()}
        >
          {editing ? '更新' : '計測リストに保存'}
        </button>
      </div>
    </form>
  );
}
