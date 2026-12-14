import { GRID_STEP_CHOICES, isGridStepSetting, type GridStepSetting } from '../lib/geo/grid';

/** 経緯線グリッドの間隔（自動 / 30°〜0.1°） */
export function GridStepSelect({
  value,
  onChange,
  className,
}: {
  value: GridStepSetting;
  onChange: (v: GridStepSetting) => void;
  className?: string;
}) {
  return (
    <select
      value={String(value)}
      onChange={(e) => {
        const raw = e.target.value;
        const v = raw === 'auto' ? 'auto' : Number(raw);
        if (isGridStepSetting(v)) onChange(v);
      }}
      onClick={(e) => e.stopPropagation()}
      title="自動はズームに合わせて 30°〜0.1° を切り替えます。細かすぎて線が詰まるときは一時的に間引きます。"
      className={className ?? 'rounded border border-slate-600 bg-slate-800 px-1 py-0.5'}
    >
      {GRID_STEP_CHOICES.map((c) => (
        <option key={String(c)} value={String(c)}>
          {c === 'auto' ? '自動' : `${c}°`}
        </option>
      ))}
    </select>
  );
}
