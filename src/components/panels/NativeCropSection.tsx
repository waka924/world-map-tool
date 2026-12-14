import { useEffect, useMemo, useState } from 'react';
import { cropFileName, cropGuide, cropGuideJson, cropGuideText, type CropGuide, type CropRect } from '../../lib/raster/cropGuide';
import { exportNativeCrop, resolveNativeCropRect } from '../map/nativeExport';
import { useAppStore, useCursorStore, type ExportBackground, type NativeCropOptions, type NativeCropRange } from '../../store/appStore';
import { useLandStore } from '../../store/landStore';
import { useSelectionMaskStore } from '../../store/selectionActions';
import { Check, NumberField } from './ProjectionPanel';

const RANGES: { id: NativeCropRange; label: string }[] = [
  { id: 'selection', label: '選択中の国・管区／大陸・島／水域にフィット' },
  { id: 'view', label: '現在の 2D 表示範囲' },
  { id: 'manual', label: 'ピクセル座標を手動指定' },
];

const n = (v: number) => v.toLocaleString('ja-JP');
const fmtLat = (v: number) => `${Math.abs(v).toFixed(4)}°${v >= 0 ? 'N' : 'S'}`;
const fmtLon = (v: number) => `${Math.abs(v).toFixed(4)}°${v >= 0 ? 'E' : 'W'}`;

/** 元画像から等倍切り出し（2D ネイティブ）の設定・復元ガイド・書き出し */
export function NativeCropSection() {
  const ex = useAppStore((s) => s.exportOptions);
  const o = ex.native;
  const update = useAppStore((s) => s.updateExportOptions);
  const target = useAppStore((s) => s.target);
  const selectedKey = useAppStore((s) => s.selectedKey);
  // 大陸・島／水域の選択（外接矩形が届いたら範囲を計算し直す）
  const selectedLandId = useAppStore((s) => s.selectedLandId);
  const selectedWaterId = useAppStore((s) => s.selectedWaterId);
  const landReady = useLandStore((s) => s.result?.status === 'ready' && s.result.version);
  const waterMaskBox = useSelectionMaskStore((s) => (s.mask ? `${s.mask.kind}:${s.mask.bodyId}:${s.mask.x0}:${s.mask.w}` : ''));
  const busy = useAppStore((s) => s.busy);
  const transparentWater = useAppStore((s) => s.settings.transparentWater);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const isolate = useAppStore((s) => s.projOptions.isolate);
  const updateProjOptions = useAppStore((s) => s.updateProjOptions);
  // 2D の表示範囲を使うときだけ、表示の変化に追従する
  const view2d = useCursorStore((s) => (o.range === 'view' ? s.view2d : null));
  const setCropPreview = useCursorStore((s) => s.setCropPreview);

  const setNative = (patch: Partial<NativeCropOptions>) => update({ native: { ...o, ...patch } });

  const [res, setRes] = useState<{ rect: CropRect | null; reason?: string }>({
    rect: null,
    reason: '',
  });
  useEffect(() => {
    let alive = true;
    resolveNativeCropRect()
      .then((r) => {
        if (alive) setRes(r.rect ? { rect: r.rect } : { rect: null, reason: r.reason });
      })
      .catch((e: unknown) => alive && setRes({ rect: null, reason: (e as Error).message }));
    return () => {
      alive = false;
    };
  }, [target, selectedKey, selectedLandId, selectedWaterId, landReady, waterMaskBox, o.range, o.margin, o.manual, view2d]);

  // 2D 地図に切り出し範囲を破線で示す（このパネルが開いている間だけ）
  useEffect(() => {
    setCropPreview(res.rect);
  }, [res.rect, setCropPreview]);
  useEffect(() => () => setCropPreview(null), [setCropPreview]);

  const guide = useMemo(() => (res.rect && target ? cropGuide(target.width, target.height, res.rect) : null), [res.rect, target]);
  const filename = res.rect && target ? cropFileName(target.name, guide ?? res.rect, o.appendCoords) : '';

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      useAppStore.getState().toast('success', `${what}をコピーしました。`);
    } catch {
      useAppStore.getState().toast('error', 'クリップボードにコピーできませんでした。');
    }
  };

  const W = target?.width ?? 0;
  const setManual = (patch: Partial<NativeCropOptions['manual']>) => setNative({ manual: { ...o.manual, ...patch } });
  const useCurrentAsManual = () => {
    if (res.rect) setNative({ range: 'manual', manual: { ...res.rect } });
  };

  return (
    <div className="space-y-2">
      <p className="leading-relaxed text-slate-500">
        Worker が持つ元解像度のデータから、拡大・縮小・補間を一切せずに 1 元ピクセル = 1 出力ピクセルで PNG を作ります。
      </p>

      <div className="space-y-1">
        {RANGES.map((r) => (
          <label key={r.id} className="flex items-center gap-2">
            <input type="radio" name="native-range" checked={o.range === r.id} onChange={() => setNative({ range: r.id })} />
            <span className="text-slate-200">{r.label}</span>
          </label>
        ))}
      </div>

      {o.range === 'selection' && (
        <div className="ml-5 flex flex-wrap items-center gap-1.5">
          <span className="shrink-0 text-slate-400">余白</span>
          <NumberField
            value={o.margin}
            onCommit={(v) =>
              setNative({
                margin: Math.max(0, Math.min(100000, Math.round(v))),
              })
            }
            className="w-16"
          />
          <span className="text-slate-500">px（日付変更線をまたぐ国は回り込んで切り出します）</span>
        </div>
      )}
      {o.range === 'view' && <p className="ml-5 text-slate-500">2D 地図にいま見えている範囲を、整数ピクセルにそろえて使います。</p>}
      {o.range === 'manual' && (
        <div className="ml-5 grid grid-cols-[auto_1fr_auto_1fr] items-center gap-x-1.5 gap-y-1">
          <span className="text-slate-400">x</span>
          <NumberField value={o.manual.x} onCommit={(v) => setManual({ x: Math.round(v) })} className="w-full" />
          <span className="text-slate-400">y</span>
          <NumberField value={o.manual.y} onCommit={(v) => setManual({ y: Math.round(v) })} className="w-full" />
          <span className="text-slate-400">幅</span>
          <NumberField value={o.manual.w} onCommit={(v) => setManual({ w: Math.round(v) })} className="w-full" />
          <span className="text-slate-400">高さ</span>
          <NumberField value={o.manual.h} onCommit={(v) => setManual({ h: Math.round(v) })} className="w-full" />
          <p className="col-span-4 text-slate-500">
            画像の範囲に収めます（x + 幅 が {W > 0 ? n(W) : 'W'} を超えると右端から左端へ回り込みます）。
          </p>
        </div>
      )}
      {o.range !== 'manual' && res.rect && (
        <button type="button" onClick={useCurrentAsManual} className="ml-5 text-sky-400 underline-offset-2 hover:underline">
          この範囲を手動指定に写す
        </button>
      )}

      <div className="flex items-center gap-2">
        <span className="text-slate-400">背景</span>
        {(
          [
            ['transparent', '透明'],
            ['dark', '暗色'],
            ['white', '白'],
          ] as [ExportBackground, string][]
        ).map(([b, label]) => (
          <label key={b} className="flex items-center gap-1">
            <input type="radio" name="native-bg" checked={ex.background === b} onChange={() => update({ background: b })} />
            {label}
          </label>
        ))}
      </div>
      <Check label="海・湖を透過" checked={transparentWater} onChange={(v) => updateSettings({ transparentWater: v })} />
      <Check
        label="選択中の色だけ切り抜く"
        checked={isolate}
        onChange={(v) => updateProjOptions({ isolate: v })}
        hint={isolate && selectedKey === null ? '色が選択されていないため、いまは全体を切り出します。' : undefined}
      />
      <Check label="経緯線グリッドを合成" checked={o.overlayGrid} onChange={(v) => setNative({ overlayGrid: v })} />
      <Check label="海岸線・国境・計測線を合成" checked={o.overlayLines} onChange={(v) => setNative({ overlayLines: v })} />
      {(o.overlayGrid || o.overlayLines) && (
        <p className="ml-5 text-slate-500">合成するときは RGBA の PNG になります（線は 1 元ピクセル = 1px の太さで描きます）。</p>
      )}
      <Check label="ファイル名に座標を付ける" checked={o.appendCoords} onChange={(v) => setNative({ appendCoords: v })} />

      {guide ? (
        <GuidePanel
          g={guide}
          onCopyText={() => void copy(cropGuideText(guide), '復元ガイド（テキスト）')}
          onCopyJson={() => void copy(JSON.stringify(cropGuideJson(guide, target?.name), null, 2), '復元ガイド（JSON）')}
        />
      ) : (
        <p className="rounded border border-amber-700/50 bg-amber-950/40 px-2 py-1 text-amber-200">{res.reason || '範囲を計算中…'}</p>
      )}

      <button
        type="button"
        disabled={!guide || busy !== null}
        onClick={() => void exportNativeCrop()}
        className="w-full rounded bg-emerald-700 px-2 py-1.5 font-medium text-white hover:bg-emerald-600 disabled:bg-slate-700 disabled:text-slate-400"
      >
        等倍で切り出す{guide ? `（${n(guide.w)}×${n(guide.h)}）` : ''}
      </button>
      {filename && <p className="break-all font-mono text-[11px] text-slate-500">{filename}</p>}
      <p className="text-slate-500">使われている色（＋透明）が 256 以下ならインデックスカラー PNG で書き出します。</p>
    </div>
  );
}

export function GuidePanel({ g, onCopyText, onCopyJson }: { g: CropGuide; onCopyText: () => void; onCopyJson: () => void }) {
  const a = g.aspect;
  return (
    <div className="space-y-1.5 rounded border border-slate-700 bg-slate-950/60 p-2" data-testid="crop-guide">
      <div className="flex items-center gap-1">
        <span className="font-semibold text-slate-300">復元ガイド</span>
        <button
          type="button"
          onClick={onCopyText}
          className="ml-auto rounded border border-slate-600 px-1.5 py-0.5 text-slate-300 hover:bg-slate-800"
        >
          テキストでコピー
        </button>
        <button
          type="button"
          onClick={onCopyJson}
          className="rounded border border-slate-600 px-1.5 py-0.5 text-slate-300 hover:bg-slate-800"
        >
          JSON でコピー
        </button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 font-mono text-[11px]">
        <dt className="text-slate-500">元画像</dt>
        <dd className="text-slate-200">
          {n(g.W)} × {n(g.H)} px
        </dd>
        <dt className="text-slate-500">切り出し</dt>
        <dd className="text-slate-200">
          {n(g.w)} × {n(g.h)} px
        </dd>
        <dt className="text-slate-500">左上</dt>
        <dd className="text-slate-200">
          ({n(g.x)}, {n(g.y)})
        </dd>
        <dt className="text-slate-500">北端・南端</dt>
        <dd className="text-slate-200">
          {fmtLat(g.north)} / {fmtLat(g.south)}
        </dd>
        <dt className="text-slate-500">西端・東端</dt>
        <dd className="text-slate-200">
          {fmtLon(g.west)} / {fmtLon(g.east)}
        </dd>
      </dl>

      <div>
        <div className="text-slate-400">元のサイズ・位置に戻す余白</div>
        {!g.wraps ? (
          <div className="grid grid-cols-2 gap-x-2 font-mono text-[11px] text-slate-200">
            <span>上: +{n(g.restore.top)} px</span>
            <span>下: +{n(g.restore.bottom)} px</span>
            <span>左: +{n(g.restore.left)} px</span>
            <span>右: +{n(g.restore.right)} px</span>
          </div>
        ) : (
          <div className="space-y-0.5 text-[11px] text-slate-200">
            <p className="text-amber-300">
              日付変更線をまたいでいます（左 {n(g.W - g.x)} px が x = {n(g.x)}
              〜、右 {n(g.overflow)} px が x = 0〜）。
            </p>
            <p className="font-mono">
              1. 上: +{n(g.restore.top)} px / 下: +{n(g.restore.bottom)} px
            </p>
            <p className="font-mono">2. 左: +{n(g.restore.left)} px</p>
            <p>
              3. 右端の幅 {n(g.overflow)} px の帯を切り取り、左端（x = 0）へ移動 → 幅 {n(g.W)} px
            </p>
          </div>
        )}
      </div>

      <div>
        <div className="text-slate-400">
          元の縦横比（{n(g.W)}:{n(g.H)}）にする最小の余白
        </div>
        <div className="font-mono text-[11px] text-slate-200">
          {a.kind === 'none'
            ? '追加不要（同じ比率）'
            : `${a.kind === 'horizontal' ? '左右' : '上下'}に計 +${n(a.total)} px（${
                a.before === a.after
                  ? `片側 +${n(a.before)} px ずつ`
                  : `${a.kind === 'horizontal' ? '左' : '上'} +${n(a.before)}・${a.kind === 'horizontal' ? '右' : '下'} +${n(a.after)} px`
              }）`}
        </div>
        {a.kind !== 'none' && (
          <div className="font-mono text-[11px] text-slate-400">
            → {n(a.newW)} × {n(a.newH)} px
          </div>
        )}
      </div>
    </div>
  );
}
