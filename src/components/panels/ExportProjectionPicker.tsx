import { OUTPUT_PROJECTION_NAMES, type ExportProjectionTarget, type OutputProjection } from '../../lib/geo/outputProjection';
import { useAppStore } from '../../store/appStore';
import { outputProjectionOf } from '../map/exporter';

/** いまの設定で書き出す図法（表示中の図法・2D/図法ビューの切り替え・選択に追従） */
export function useOutputProjection(): OutputProjection {
  return useAppStore((s) => outputProjectionOf(s));
}

/** 書き出す図法の選択：現在の表示 / 正距円筒全体（すべての PNG 書き出しで共通） */
export function ExportProjectionPicker({ name = 'export-proj' }: { name?: string }) {
  const target = useAppStore((s) => s.exportOptions.projectionTarget);
  const viewMode = useAppStore((s) => s.viewMode);
  const kind = useAppStore((s) => s.projection.kind);
  const update = useAppStore((s) => s.updateExportOptions);
  const current = viewMode === 'projection' ? OUTPUT_PROJECTION_NAMES[kind] : '正距円筒・2D の表示';
  const opts: [ExportProjectionTarget, string][] = [
    ['current', `現在の図法（${current}）`],
    ['equirect', '正距円筒全体'],
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1" role="radiogroup" aria-label="書き出す図法">
      <span className="text-slate-400">書き出す図法</span>
      {opts.map(([v, label]) => (
        <label key={v} className="flex items-center gap-1">
          <input type="radio" name={name} checked={target === v} onChange={() => update({ projectionTarget: v })} />
          <span className="text-slate-200">{label}</span>
        </label>
      ))}
    </div>
  );
}
