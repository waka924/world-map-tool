import { ClearSelectionButton, useSelectionInfo } from '../selectionInfo';

/**
 * 地図の上部中央に出す選択中の表示と「解除 ×」ボタン（選択中だけ。2D 地図・図法ビュー共通）。
 * どのタブを開いていても 1 クリックで解除できる。
 */
export function SelectionChip() {
  const info = useSelectionInfo();
  if (!info) return null;
  return (
    <div
      className="absolute left-1/2 top-3 z-10 flex max-w-[min(440px,calc(100%-24px))] -translate-x-1/2 items-center gap-2 rounded-full border border-slate-700 bg-slate-900/92 py-1 pl-2 pr-1 text-xs text-slate-300 shadow-xl backdrop-blur"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      data-testid="selection-chip"
    >
      <span className="shrink-0 text-[11px] text-slate-400" title="選択固定中：地図や一覧のクリックで選択は切り替わりません">
        🔒 選択中
      </span>
      <span className="h-3.5 w-3.5 shrink-0 rounded-sm border border-white/30" style={{ background: info.swatch }} />
      <span className={`min-w-0 truncate ${info.named ? 'font-medium text-slate-100' : 'italic text-slate-400'}`} title={info.name}>
        {info.name}
      </span>
      <span className="shrink-0 font-mono text-[11px] text-slate-400">{info.code}</span>
      <ClearSelectionButton strong />
    </div>
  );
}
