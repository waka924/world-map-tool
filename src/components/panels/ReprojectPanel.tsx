import { useRef, useState } from 'react';
import {
  editedImageFit,
  META_PROJECTION_NAMES,
  metaDegPerPx,
  parseProjectionExportMeta,
  projectionMetaLabel,
  PROJECTION_META_FORMAT,
  PROJECTION_META_VERSION,
  type MetaProjection,
  type ProjectionExportMeta,
} from '../../lib/geo/projectionMeta';
import { cropGuide, cropGuideJson, cropGuideText } from '../../lib/raster/cropGuide';
import { DEFAULT_MAX_ANGLE_DEG } from '../../lib/raster/reproject';
import { useAppStore } from '../../store/appStore';
import { useProjExportHistory } from '../../store/projectionExportHistory';
import {
  clearEditedPng,
  downloadMetaJson,
  exportReprojected,
  loadEditedPng,
  loadMetaFile,
  manualFromCurrentView,
  setPreviewOn,
} from '../../store/reprojectActions';
import { activeReprojMeta, reprojOutputSize, useReprojectStore, type ReprojRange, type ReprojResolution } from '../../store/reprojectStore';
import { GuidePanel } from './NativeCropSection';
import { Check, NumberField, Section } from './ProjectionPanel';

const n = (v: number) => v.toLocaleString('ja-JP');

const RANGES: { id: ReprojRange; label: string; hint: string }[] = [
  {
    id: 'patch',
    label: '該当範囲だけ切り出し（透過 PNG＋復元余白ガイド付き）',
    hint: '描かれた範囲を囲む最小の長方形だけを書き出します。余白を足せば元の正距円筒と同じ大きさ・位置に戻ります。',
  },
  { id: 'full', label: '全体サイズ（透過 PNG）', hint: '正距円筒の全体の大きさで、描かれていない所は透明のまま書き出します。' },
  {
    id: 'composite',
    label: '現在のベースマップに合成して書き出し',
    hint: '計測対象のレイヤー（元の地図）の上に重ねた 1 枚の PNG にします。',
  },
];

const METHOD_LABEL = { history: '書き出し履歴', file: '.proj.json', manual: '手動入力' } as const;

/** 図法・出力タブの「図法から戻す（逆投影）」 */
export function ReprojectPanel() {
  return (
    <>
      <EditedImageSection />
      <MetaSection />
      <OptionsSection />
      <PreviewSection />
      <ExportReprojSection />
    </>
  );
}

// ---------------------------------------------------------------------------
// 1. 編集済みの図法画像
// ---------------------------------------------------------------------------

function EditedImageSection() {
  const edited = useReprojectStore((s) => s.edited);
  const loading = useReprojectStore((s) => s.loading);
  const busy = useAppStore((s) => s.busy);
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  const pick = (files: FileList | null) => {
    const f = files?.[0];
    if (f) void loadEditedPng(f);
  };

  return (
    <Section title="1. 描き込んだ図法画像（PNG）">
      <p className="leading-relaxed text-slate-500">
        3D地球儀・LAEA・AEQD で書き出した PNG を外部ソフト（CLIP STUDIO PAINT
        など）で編集したものを読み込みます。透過レイヤーだけでも、地図ごとの 1 枚絵でもかまいません。
      </p>
      <div
        role="button"
        tabIndex={0}
        data-testid="reproj-drop"
        onClick={() => input.current?.click()}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOver(false);
          pick(e.dataTransfer.files);
        }}
        className={`cursor-pointer rounded border border-dashed px-2 py-3 text-center ${
          over ? 'border-sky-400 bg-sky-950/40 text-sky-200' : 'border-slate-600 text-slate-400 hover:bg-slate-800/60'
        }`}
      >
        {loading || (busy && !edited) ? '読み込み中…' : 'ここに PNG をドロップ、またはクリックして選ぶ'}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png"
        className="hidden"
        data-testid="reproj-file"
        onChange={(e) => {
          pick(e.target.files);
          e.target.value = '';
        }}
      />
      {edited && (
        <div className="flex items-start gap-2 rounded border border-slate-700 bg-slate-950/60 px-2 py-1.5" data-testid="reproj-edited">
          <div className="min-w-0 flex-1">
            <div className="break-all text-slate-200">{edited.name}</div>
            <div className="font-mono text-[11px] text-slate-400">
              {n(edited.width)} × {n(edited.height)} px・{edited.info.colorType} {edited.info.bitDepth}bit
              {edited.transparentPixels + edited.partialPixels > 0
                ? `・透過 ${((100 * (edited.transparentPixels + edited.partialPixels)) / (edited.width * edited.height)).toFixed(1)}%`
                : '・不透明'}
            </div>
          </div>
          <button
            type="button"
            onClick={clearEditedPng}
            className="rounded border border-slate-600 px-1.5 py-0.5 text-slate-300 hover:bg-slate-800"
          >
            外す
          </button>
        </div>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// 2. 復元用メタデータ
// ---------------------------------------------------------------------------

function MetaSection() {
  const metaSource = useReprojectStore((s) => s.metaSource);
  const historyId = useReprojectStore((s) => s.historyId);
  const fileMeta = useReprojectStore((s) => s.fileMeta);
  const manual = useReprojectStore((s) => s.manual);
  const edited = useReprojectStore((s) => s.edited);
  const patch = useReprojectStore((s) => s.patch);
  const items = useProjExportHistory((s) => s.items);
  const removeHistory = useProjExportHistory((s) => s.remove);
  const saveProjMeta = useAppStore((s) => s.exportOptions.saveProjMeta);
  const updateExport = useAppStore((s) => s.updateExportOptions);
  const jsonInput = useRef<HTMLInputElement>(null);
  const meta = activeReprojMeta({ metaSource, historyId, fileMeta, manual }, items);
  const selectedHistory = items.find((h) => h.id === historyId) ?? items[0] ?? null;

  return (
    <Section title="2. 復元用メタデータ（どの図法・範囲で書き出したか）">
      <div className="flex rounded-md bg-slate-800 p-0.5" role="tablist" aria-label="復元用メタデータの入手先">
        {(['history', 'file', 'manual'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={metaSource === m}
            onClick={() => {
              if (m === 'manual' && !manual) patch({ manual: defaultManual(meta, edited) });
              patch({ metaSource: m });
            }}
            className={`flex-1 rounded px-2 py-1 transition-colors ${metaSource === m ? 'bg-sky-600 text-white shadow' : 'text-slate-300 hover:bg-slate-700'}`}
          >
            {METHOD_LABEL[m]}
          </button>
        ))}
      </div>

      {metaSource === 'history' &&
        (items.length === 0 ? (
          <p className="leading-relaxed text-slate-500">
            まだ履歴がありません。図法ビューで「PNG 書き出し」「原寸書き出し」をすると、このブラウザに直近 20 件が自動で残ります。
          </p>
        ) : (
          <div className="space-y-1">
            <select
              className="w-full rounded bg-slate-800 px-1.5 py-1 text-slate-100"
              value={selectedHistory?.id ?? ''}
              onChange={(e) => patch({ historyId: e.target.value })}
              data-testid="reproj-history"
            >
              {items.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.meta.label}（{n(h.meta.imageWidth)}×{n(h.meta.imageHeight)}・{formatDate(h.meta.createdAt)}）
                </option>
              ))}
            </select>
            {selectedHistory && (
              <div className="flex items-center gap-1">
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-500" title={selectedHistory.meta.fileName}>
                  {selectedHistory.meta.fileName ?? ''}
                </span>
                <button
                  type="button"
                  onClick={() => downloadMetaJson(selectedHistory.meta)}
                  className="rounded border border-slate-600 px-1.5 py-0.5 text-slate-300 hover:bg-slate-800"
                >
                  .proj.json に保存
                </button>
                <button
                  type="button"
                  onClick={() => removeHistory(selectedHistory.id)}
                  className="rounded border border-slate-600 px-1.5 py-0.5 text-slate-300 hover:bg-slate-800"
                >
                  削除
                </button>
              </div>
            )}
          </div>
        ))}

      {metaSource === 'file' && (
        <div className="space-y-1">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => jsonInput.current?.click()}
              className="rounded bg-slate-700 px-2 py-0.5 text-slate-100 hover:bg-slate-600"
            >
              .proj.json を読み込む
            </button>
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-400">{fileMeta?.name ?? '未読み込み'}</span>
          </div>
          <input
            ref={jsonInput}
            type="file"
            accept=".json,application/json"
            className="hidden"
            data-testid="reproj-json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void loadMetaFile(f);
              e.target.value = '';
            }}
          />
        </div>
      )}

      {metaSource === 'manual' && <ManualMetaEditor />}

      <Check
        label="図法で書き出すとき .proj.json も一緒に保存する"
        checked={saveProjMeta}
        onChange={(v) => updateExport({ saveProjMeta: v })}
        hint="履歴はこのブラウザだけに残ります。別の PC やブラウザで戻すときは .proj.json を PNG と一緒に保管してください。"
      />

      {meta ? <MetaSummary meta={meta} /> : metaSource !== 'manual' && <p className="text-amber-300">復元用メタデータを選んでください。</p>}
    </Section>
  );
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (v: number) => String(v).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function defaultManual(base: ProjectionExportMeta | null, edited: { width: number; height: number } | null): ProjectionExportMeta {
  if (base) return { ...base, createdAt: new Date().toISOString(), exportKind: undefined };
  const world = useAppStore.getState().target ?? useAppStore.getState().overlays[0] ?? null;
  const m: ProjectionExportMeta = {
    format: PROJECTION_META_FORMAT,
    version: PROJECTION_META_VERSION,
    createdAt: new Date().toISOString(),
    label: '',
    projection: 'orthographic',
    centerLatDeg: 90,
    centerLonDeg: 0,
    rotationDeg: 0,
    planeBounds: { minX: -1, maxX: 1, minY: -1, maxY: 1 },
    imageWidth: edited?.width ?? 2000,
    imageHeight: edited?.height ?? 2000,
    sourceWidth: world?.width ?? 20000,
    sourceHeight: world?.height ?? 10000,
  };
  return { ...m, label: projectionMetaLabel(m) };
}

function ManualMetaEditor() {
  const manual = useReprojectStore((s) => s.manual);
  const patch = useReprojectStore((s) => s.patch);
  if (!manual) return null;
  const set = (p: Partial<ProjectionExportMeta>) => {
    const m = { ...manual, ...p };
    patch({ manual: { ...m, label: projectionMetaLabel(m) } });
  };
  const setB = (k: keyof ProjectionExportMeta['planeBounds'], v: number) => set({ planeBounds: { ...manual.planeBounds, [k]: v } });
  const check = parseProjectionExportMeta(manual);
  const row = (label: string, el: React.ReactNode) => (
    <label className="flex items-center gap-1">
      <span className="w-16 shrink-0 text-slate-400">{label}</span>
      {el}
    </label>
  );
  return (
    <div className="space-y-1 rounded border border-slate-700 p-2" data-testid="reproj-manual">
      <button
        type="button"
        onClick={() => manualFromCurrentView()}
        className="w-full rounded bg-slate-700 px-2 py-1 text-slate-100 hover:bg-slate-600"
        title="図法ビューのいまの中心・回転・範囲と、「指定サイズで描き直す」の書き出しサイズから値を入れます"
      >
        いまの図法ビューと書き出しサイズから作る
      </button>
      {row(
        '図法',
        <select
          className="flex-1 rounded bg-slate-800 px-1 py-0.5 text-slate-100"
          value={manual.projection}
          onChange={(e) => set({ projection: e.target.value as MetaProjection })}
        >
          {(['orthographic', 'laea', 'aeqd'] as const).map((p) => (
            <option key={p} value={p}>
              {META_PROJECTION_NAMES[p]}
            </option>
          ))}
        </select>,
      )}
      <div className="grid grid-cols-3 gap-1">
        {row(
          '中心緯度',
          <NumberField value={manual.centerLatDeg} digits={4} onCommit={(v) => set({ centerLatDeg: v })} className="w-full" />,
        )}
        {row(
          '中心経度',
          <NumberField value={manual.centerLonDeg} digits={4} onCommit={(v) => set({ centerLonDeg: v })} className="w-full" />,
        )}
        {row('回転', <NumberField value={manual.rotationDeg} digits={3} onCommit={(v) => set({ rotationDeg: v })} className="w-full" />)}
      </div>
      <div className="text-slate-400">平面の範囲（地球の半径 = 1）</div>
      <div className="grid grid-cols-2 gap-1">
        {row('minX', <NumberField value={manual.planeBounds.minX} digits={9} onCommit={(v) => setB('minX', v)} className="w-full" />)}
        {row('maxX', <NumberField value={manual.planeBounds.maxX} digits={9} onCommit={(v) => setB('maxX', v)} className="w-full" />)}
        {row('minY', <NumberField value={manual.planeBounds.minY} digits={9} onCommit={(v) => setB('minY', v)} className="w-full" />)}
        {row('maxY', <NumberField value={manual.planeBounds.maxY} digits={9} onCommit={(v) => setB('maxY', v)} className="w-full" />)}
      </div>
      <div className="grid grid-cols-2 gap-1">
        {row('画像の幅', <NumberField value={manual.imageWidth} onCommit={(v) => set({ imageWidth: Math.round(v) })} className="w-full" />)}
        {row(
          '画像の高さ',
          <NumberField value={manual.imageHeight} onCommit={(v) => set({ imageHeight: Math.round(v) })} className="w-full" />,
        )}
        {row('元の幅', <NumberField value={manual.sourceWidth} onCommit={(v) => set({ sourceWidth: Math.round(v) })} className="w-full" />)}
        {row(
          '元の高さ',
          <NumberField value={manual.sourceHeight} onCommit={(v) => set({ sourceHeight: Math.round(v) })} className="w-full" />,
        )}
      </div>
      {'error' in check && <p className="text-amber-300">{check.error}</p>}
    </div>
  );
}

function MetaSummary({ meta }: { meta: ProjectionExportMeta }) {
  const edited = useReprojectStore((s) => s.edited);
  const fit = edited ? editedImageFit(meta, edited.width, edited.height) : null;
  const b = meta.planeBounds;
  const deg = metaDegPerPx(meta);
  return (
    <div className="space-y-1 rounded border border-slate-700 bg-slate-950/60 p-2" data-testid="reproj-meta-summary">
      <div className="text-slate-100">{meta.label}</div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 font-mono text-[11px]">
        <dt className="text-slate-500">書き出し</dt>
        <dd className="text-slate-200">
          {n(meta.imageWidth)} × {n(meta.imageHeight)} px（中心で 1 px ≒ {deg < 0.01 ? deg.toExponential(2) : deg.toFixed(4)}°）
        </dd>
        <dt className="text-slate-500">平面の範囲</dt>
        <dd className="text-slate-200">
          X {b.minX.toFixed(4)}〜{b.maxX.toFixed(4)} / Y {b.minY.toFixed(4)}〜{b.maxY.toFixed(4)}
        </dd>
        <dt className="text-slate-500">元の地図</dt>
        <dd className="text-slate-200">
          {n(meta.sourceWidth)} × {n(meta.sourceHeight)} px{meta.sourceName ? `（${meta.sourceName}）` : ''}
        </dd>
      </dl>
      {fit &&
        (fit.aspectMismatch ? (
          <p
            className="rounded border border-amber-700/60 bg-amber-950/40 px-2 py-1 leading-relaxed text-amber-200"
            data-testid="reproj-aspect-warning"
          >
            読み込んだ画像（{n(edited!.width)}×{n(edited!.height)}）と書き出したとき（{n(meta.imageWidth)}×{n(meta.imageHeight)}
            ）の縦横比が違います（{(fit.aspectError * 100).toFixed(1)}%
            のずれ）。トリミングやキャンバスサイズの変更をしていると位置がずれます。 縦横それぞれの倍率で引き伸ばして戻します。
          </p>
        ) : (
          Math.abs(fit.scaleX - 1) > 1e-9 && (
            <p className="text-slate-400">
              書き出したときの {fit.scaleX.toFixed(fit.scaleX >= 10 ? 1 : 3)} 倍の大きさです（縦横比は同じなので、そのまま戻せます）。
            </p>
          )
        ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. 戻し方
// ---------------------------------------------------------------------------

function OptionsSection() {
  const st = useReprojectStore((s) => s.settings);
  const update = useReprojectStore((s) => s.updateSettings);
  const meta = useActiveMeta();
  const hasTarget = useAppStore((s) => s.target !== null);
  const defaultAngle = meta ? DEFAULT_MAX_ANGLE_DEG[meta.projection] : 85;
  const angle = st.maxAngleDeg ?? defaultAngle;
  const out = meta ? reprojOutputSize(meta, st) : null;

  return (
    <Section title="3. 戻し方">
      <div className="space-y-1">
        <div className="text-slate-400">補間</div>
        {(
          [
            ['bilinear', 'バイリニア（なめらか。透過の縁も黒ずみません）'],
            ['nearest', '最近傍（RGB をそのまま。ドット絵・色分け地図向き）'],
          ] as const
        ).map(([v, label]) => (
          <label key={v} className="flex items-center gap-1.5">
            <input type="radio" name="reproj-interp" checked={st.interp === v} onChange={() => update({ interp: v })} />
            {label}
          </label>
        ))}
      </div>

      <div
        className="grid grid-cols-[96px_minmax(0,1fr)_auto] items-center gap-2"
        title="有効範囲の縁を、この幅で透明へなじませます（書き出しの px）"
      >
        <span className="text-slate-400">縁のなじませ</span>
        <input
          type="range"
          min={0}
          max={32}
          step={1}
          value={st.featherPx}
          onChange={(e) => update({ featherPx: Number(e.target.value) })}
        />
        <span className="font-mono text-slate-200">{st.featherPx} px</span>
      </div>

      <div className="grid grid-cols-[96px_minmax(0,1fr)_auto] items-center gap-2">
        <span className="text-slate-400">最大中心角</span>
        <input
          type="range"
          min={5}
          max={meta?.projection === 'orthographic' ? 90 : 180}
          step={1}
          value={angle}
          onChange={(e) => update({ maxAngleDeg: Number(e.target.value) })}
        />
        <span className="flex items-center gap-1">
          <span className="font-mono text-slate-200">{angle}°</span>
          {st.maxAngleDeg !== null && (
            <button type="button" className="text-sky-400 hover:underline" onClick={() => update({ maxAngleDeg: null })}>
              既定
            </button>
          )}
        </span>
      </div>
      <p className="leading-relaxed text-slate-500">
        中心からこの角度より遠い所は戻しません。3D地球儀の縁（{DEFAULT_MAX_ANGLE_DEG.orthographic}° より外）は横から見ていて 1 px
        が地上で大きく引き伸ばされるため、既定で除きます。裏側（90° より外）は常に除きます。
      </p>

      <div className="space-y-1">
        <div className="text-slate-400">出力解像度（正距円筒）</div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {(
            [
              ['source', meta ? `元の地図と同じ（${n(meta.sourceWidth)}×${n(meta.sourceHeight)}）` : '元の地図と同じ'],
              ['half', '1/2'],
              ['custom', 'カスタム 2:1'],
            ] as [ReprojResolution, string][]
          ).map(([v, label]) => (
            <label key={v} className="flex items-center gap-1">
              <input type="radio" name="reproj-res" checked={st.resolution === v} onChange={() => update({ resolution: v })} />
              {label}
            </label>
          ))}
        </div>
        {st.resolution === 'custom' && (
          <div className="flex items-center gap-1.5">
            <NumberField value={st.customWidth} onCommit={(v) => update({ customWidth: Math.max(2, Math.round(v)) })} />
            <span className="text-slate-500">× {n(Math.max(1, Math.round(st.customWidth / 2)))} px</span>
          </div>
        )}
        {out && st.range === 'composite' && meta && (out.w !== meta.sourceWidth || out.h !== meta.sourceHeight) && (
          <p className="text-slate-500">ベースマップは出力の大きさに合わせて最近傍で拡大・縮小します。</p>
        )}
      </div>

      <div className="space-y-1">
        <div className="text-slate-400">書き出す範囲</div>
        {RANGES.map((r) => (
          <label key={r.id} className="flex cursor-pointer items-start gap-1.5" title={r.hint}>
            <input
              type="radio"
              name="reproj-range"
              className="mt-0.5"
              checked={st.range === r.id}
              disabled={r.id === 'composite' && !hasTarget}
              onChange={() => update({ range: r.id })}
            />
            <span>
              <span className="block text-slate-100">{r.label}</span>
              {st.range === r.id && <span className="block leading-relaxed text-slate-500">{r.hint}</span>}
            </span>
          </label>
        ))}
      </div>
    </Section>
  );
}

function useActiveMeta(): ProjectionExportMeta | null {
  const metaSource = useReprojectStore((s) => s.metaSource);
  const historyId = useReprojectStore((s) => s.historyId);
  const fileMeta = useReprojectStore((s) => s.fileMeta);
  const manual = useReprojectStore((s) => s.manual);
  const items = useProjExportHistory((s) => s.items);
  return activeReprojMeta({ metaSource, historyId, fileMeta, manual }, items);
}

// ---------------------------------------------------------------------------
// プレビュー
// ---------------------------------------------------------------------------

function PreviewSection() {
  const preview = useReprojectStore((s) => s.preview);
  const opacity = useReprojectStore((s) => s.settings.previewOpacity);
  const update = useReprojectStore((s) => s.updateSettings);
  const edited = useReprojectStore((s) => s.edited);
  const meta = useActiveMeta();
  const ready = !!edited && !!meta;
  return (
    <Section title="プレビュー">
      <Check
        label="地図に重ねてプレビュー（2D 地図・図法ビューの両方）"
        checked={preview.on}
        onChange={(v) => setPreviewOn(v)}
        hint={ready ? undefined : '画像と復元用メタデータがそろうと表示されます。'}
      />
      <div className="grid grid-cols-[96px_minmax(0,1fr)_auto] items-center gap-2">
        <span className="text-slate-400">不透明度</span>
        <input
          type="range"
          min={0.05}
          max={1}
          step={0.05}
          value={opacity}
          onChange={(e) => update({ previewOpacity: Number(e.target.value) })}
          disabled={!preview.on}
        />
        <span className="font-mono text-slate-200">{Math.round(opacity * 100)}%</span>
      </div>
      {preview.on && (
        <p className={preview.status === 'error' ? 'text-amber-300' : 'text-slate-500'} data-testid="reproj-preview-status">
          {preview.status === 'busy'
            ? 'プレビューを作っています…'
            : preview.status === 'ready'
              ? `${n(preview.width)}×${n(preview.height)}px で表示中（描かれた画素 ${n(preview.drawn)}）。書き出しは指定の解像度で計算し直します。`
              : preview.status === 'error'
                ? preview.error
                : ready
                  ? ''
                  : '画像と復元用メタデータを選んでください。'}
        </p>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// 書き出し
// ---------------------------------------------------------------------------

function ExportReprojSection() {
  const edited = useReprojectStore((s) => s.edited);
  const st = useReprojectStore((s) => s.settings);
  const last = useReprojectStore((s) => s.last);
  const busy = useAppStore((s) => s.busy);
  const hasTarget = useAppStore((s) => s.target !== null);
  const toast = useAppStore((s) => s.toast);
  const meta = useActiveMeta();
  const out = meta ? reprojOutputSize(meta, st) : null;
  const disabled = !edited || !meta || busy !== null || (st.range === 'composite' && !hasTarget);
  const guide = last && last.mode === 'patch' ? cropGuide(last.outW, last.outH, last.rect) : null;
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('success', `${what}をコピーしました`);
    } catch {
      toast('error', 'クリップボードにコピーできませんでした');
    }
  };
  return (
    <Section title="正距円筒に戻して書き出し">
      <button
        type="button"
        disabled={disabled}
        onClick={() => void exportReprojected()}
        className="w-full rounded bg-emerald-700 px-2 py-1.5 font-medium text-white hover:bg-emerald-600 disabled:bg-slate-700 disabled:text-slate-400"
        data-testid="reproj-export"
      >
        正距円筒に戻して PNG 書き出し{out ? `（${n(out.w)}×${n(out.h)}${st.range === 'patch' ? ' の該当範囲' : ''}）` : ''}
      </button>
      <p className="leading-relaxed text-slate-500">Worker で帯ごとに計算・圧縮するので、20,000×10,000px でも全体を一度に持ちません。</p>
      {last && (
        <div className="space-y-1.5" data-testid="reproj-last">
          <p className="break-all font-mono text-[11px] text-slate-400">
            {last.filename}（{(last.ms / 1000).toFixed(1)} 秒・描かれた画素 {n(last.drawn)}）
          </p>
          {guide && (
            <GuidePanel
              g={guide}
              onCopyText={() => void copy(cropGuideText(guide), '復元ガイド（テキスト）')}
              onCopyJson={() => void copy(JSON.stringify(cropGuideJson(guide, last.filename), null, 2), '復元ガイド（JSON）')}
            />
          )}
        </div>
      )}
    </Section>
  );
}
