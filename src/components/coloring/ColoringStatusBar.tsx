import { useColoringHover, useColoringStore } from '../../store/coloringStore';
import { regionInfoOf } from './coloringInfo';
import { useColoringView } from './coloringViewStore';

/** カーソルの下（なければ選択中）の区画の、隣接数と現在の色 */
export function ColoringStatusBar() {
  const s = useColoringStore();
  const hover = useColoringHover((h) => h.region);
  const scale = useColoringView((v) => v.view.scale);
  const info = regionInfoOf(s, hover || s.selected);
  return (
    <footer className="flex h-7 shrink-0 items-center gap-5 border-t border-slate-800 bg-slate-900 px-3 text-[11px] text-slate-400">
      <span className="flex min-w-0 flex-1 items-center gap-4" data-testid="coloring-status">
        {info ? (
          <>
            <span className="text-slate-200">
              区画 {info.region}
              {info.group !== null && `（グループ ${info.group}・${info.members} 区画）`}
            </span>
            {info.excluded ? (
              <span>除外中（塗りません）</span>
            ) : (
              <>
                <span>
                  隣接 <b className="text-slate-100">{info.neighbors}</b> 区画
                </span>
                {info.hex && (
                  <span className="flex items-center gap-1.5">
                    <span className="h-3 w-3 rounded-sm border border-black/20" style={{ background: info.hex }} />色 {info.slot + 1}
                    <span className="font-mono">{info.hex}</span>
                    {info.pinned && '・固定中'}
                  </span>
                )}
              </>
            )}
            <span>{info.area.toLocaleString()} px</span>
          </>
        ) : (
          <span className="text-slate-500">{s.image ? '区画にカーソルを合わせると、隣接数と色を表示します' : '—'}</span>
        )}
      </span>
      {s.result && <span>使用 {s.result.used} 色</span>}
      {s.image && (
        <span title="画面ピクセル / 画像ピクセル" className="font-mono">
          倍率 {(scale * 100).toFixed(scale < 1 ? 1 : 0)}%
        </span>
      )}
    </footer>
  );
}
