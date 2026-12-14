import { pickImage } from '../../store/actions';
import { useAppStore } from '../../store/appStore';

export function LayerPanel() {
  const target = useAppStore((s) => s.target);
  const overlays = useAppStore((s) => s.overlays);
  const updateOverlay = useAppStore((s) => s.updateOverlay);
  const removeOverlay = useAppStore((s) => s.removeOverlay);

  return (
    <div className="w-96 p-2 text-sm text-slate-200">
      <div className="mb-1 text-[11px] font-semibold tracking-wide text-slate-500">計測対象レイヤー</div>
      {target ? (
        <div className="mb-3 rounded-md border border-slate-700 bg-slate-800/60 p-2">
          <div className="truncate font-medium" title={target.name}>
            {target.name}
          </div>
          <div className="mt-0.5 text-xs text-slate-400">
            {target.width.toLocaleString()}×{target.height.toLocaleString()}px ・ {target.stats.colors.length.toLocaleString()} 色 ・{' '}
            {target.info.colorType.toUpperCase()} {target.info.bitDepth}bit
            {target.info.hasIccProfile && ' ・ ICC 埋め込みあり（無視して生値を使用）'}
          </div>
          <button
            type="button"
            className="mt-2 rounded bg-slate-700 px-2 py-1 text-xs hover:bg-slate-600"
            onClick={() => void pickImage('target')}
          >
            差し替え…（パレット設定は維持）
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="mb-3 w-full rounded-md border border-dashed border-slate-600 px-2 py-2 text-xs text-slate-300 hover:border-sky-500"
          onClick={() => void pickImage('target')}
        >
          ベースマップ / 管区マップを開く…
        </button>
      )}

      <div className="mb-1 flex items-center justify-between">
        <span className="text-[11px] font-semibold tracking-wide text-slate-500">参照オーバーレイ（面積計算に影響しません）</span>
      </div>
      {overlays.length === 0 && <p className="mb-2 px-1 text-xs text-slate-500">河川マップ・地形図などを重ねて確認できます。</p>}
      <ul className="space-y-1.5">
        {overlays.map((o) => (
          <li key={o.id} className="rounded-md border border-slate-700 bg-slate-800/60 p-2">
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={o.visible}
                onChange={(e) => updateOverlay(o.id, { visible: e.target.checked })}
                title="表示"
              />
              <span className="min-w-0 flex-1 truncate" title={o.name}>
                {o.name}
              </span>
              <button type="button" className="text-xs text-slate-500 hover:text-red-300" onClick={() => removeOverlay(o.id)} title="削除">
                削除
              </button>
            </div>
            <div className="mt-1.5 flex items-center gap-2 text-xs text-slate-400">
              <span className="w-12">不透明度</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={o.opacity}
                onChange={(e) => updateOverlay(o.id, { opacity: Number(e.target.value) })}
                className="flex-1"
              />
              <span className="w-9 text-right font-mono">{Math.round(o.opacity * 100)}%</span>
              <select
                value={o.placement}
                onChange={(e) => updateOverlay(o.id, { placement: e.target.value as 'above' | 'below' })}
                className="rounded border border-slate-600 bg-slate-800 px-1 py-0.5"
                title="計測対象レイヤーに対する重ね順"
              >
                <option value="above">上に重ねる</option>
                <option value="below">下に敷く</option>
              </select>
            </div>
            {target && (o.width !== target.width || o.height !== target.height) && (
              <div className="mt-1 text-[11px] text-amber-300/80">
                サイズ {o.width}×{o.height}px（計測対象と異なるため全球に引き伸ばして表示）
              </div>
            )}
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="mt-2 w-full rounded-md bg-slate-700 px-2 py-1.5 text-xs hover:bg-slate-600"
        onClick={() => void pickImage('overlay')}
      >
        オーバーレイを追加…
      </button>
    </div>
  );
}
