import { useAppStore } from '../../store/appStore';
import { ClearSelectionButton, HighlightControls, LockBadge, useSelectionInfo } from '../selectionInfo';
import { Popover } from '../ui/Popover';

/**
 * 右サイドパネル上部の選択ヘッダー（どのタブでも表示。何も選択していないときは出さない）。
 * 選択中は選択固定（地図・一覧のクリックやホバーでは切り替わらない）。解除はここの「解除 ×」か地図上部のボタンだけ。
 */
export function SelectionBar() {
  const info = useSelectionInfo();
  const hlColor = useAppStore((s) => s.settings.highlightColor);
  if (!info) return null;
  return (
    <div
      className="flex shrink-0 items-center gap-2 border-b border-slate-800 bg-slate-800/40 px-3 py-1.5 text-xs"
      data-testid="selection-bar"
    >
      <span className="text-[11px] text-slate-500">{info.kind === 'water' ? '水域' : '選択'}</span>
      <span className="h-3.5 w-3.5 shrink-0 rounded-sm border border-white/25" style={{ background: info.swatch }} />
      <span className={`min-w-0 truncate ${info.named ? 'text-slate-100' : 'italic text-slate-500'}`} title={info.name}>
        {info.name}
      </span>
      <span className="shrink-0 font-mono text-[11px] text-slate-400">{info.code}</span>
      <span className="shrink-0 rounded bg-slate-700/70 px-1 text-[10px] text-slate-300">{info.badge}</span>
      <LockBadge />
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Popover
          align="right"
          title="選択ハイライトの色・濃さ"
          buttonClassName="flex items-center gap-1 rounded px-1 py-0.5 text-slate-400 hover:bg-slate-700"
          label={
            <span className="h-3 w-3 rounded-full border border-white/40" style={{ background: hlColor }} aria-label="ハイライトの色" />
          }
        >
          {() => (
            <div className="w-60">
              <div className="px-2 pt-1.5 text-[11px] font-medium text-slate-300">選択ハイライト（蛍光ペン）</div>
              <HighlightControls compact />
            </div>
          )}
        </Popover>
        <ClearSelectionButton />
      </div>
    </div>
  );
}
