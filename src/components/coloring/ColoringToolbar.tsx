import { setColoringTool } from '../../store/coloringActions';
import { useColoringStore, type ColoringTool } from '../../store/coloringStore';
import { useUiStore } from '../../store/uiStore';
import { AppModeSwitch } from '../AppModeSwitch';
import { ThemeToggle } from '../Toolbar';
import { requestColoringFit } from './coloringViewStore';

const TOOLS: { tool: ColoringTool; label: string; sub?: string; key: string; title: string }[] = [
  { tool: 'inspect', label: '隣接確認', key: 'V', title: '区画の隣接数と、いまの色を調べる' },
  { tool: 'exclude', label: '除外トグル', sub: '（海・湖）', key: 'E', title: 'クリックした区画を、塗らない⇔塗るに切り替える' },
  { tool: 'group', label: 'グループ化', sub: '（飛び地・離島）', key: 'G', title: '複数の区画を、同じ色の 1 つの行政区画にまとめる' },
  { tool: 'pin', label: '色ピン留め', key: 'P', title: '区画の色を固定し、ほかを塗り直す' },
];

export function ColoringToolbar() {
  const tool = useColoringStore((s) => s.tool);
  const hasImage = useColoringStore((s) => s.image !== null);
  const prefs = useColoringStore((s) => s.prefs);
  const setPrefs = useColoringStore((s) => s.setPrefs);
  const setHelpOpen = useUiStore((s) => s.setHelpOpen);
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 border-b border-slate-800 bg-slate-900 px-3">
      <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className="h-6 w-6" />
      <AppModeSwitch />
      {hasImage && (
        <>
          <nav className="flex items-center rounded-lg bg-slate-800/80 p-0.5" aria-label="ツール">
            {TOOLS.map((t) => {
              const active = tool === t.tool;
              return (
                <button
                  key={t.tool}
                  type="button"
                  title={`${t.title}（${t.key}）`}
                  aria-label={t.label + (t.sub ?? '')}
                  aria-pressed={active}
                  onClick={() => setColoringTool(t.tool)}
                  className={`whitespace-nowrap rounded-md px-2.5 py-1 text-sm transition-colors ${
                    active ? 'bg-sky-600 text-white shadow' : 'text-slate-300 hover:bg-slate-700 hover:text-slate-50'
                  }`}
                >
                  {t.label}
                  {t.sub && <span className="hidden min-[1500px]:inline">{t.sub}</span>}
                  <kbd className="ml-1.5 hidden text-[10px] opacity-60 min-[1360px]:inline">{t.key}</kbd>
                </button>
              );
            })}
          </nav>
          <label className="flex items-center gap-1.5 whitespace-nowrap text-sm text-slate-300" title="線画の表示（L）">
            <input type="checkbox" checked={prefs.showLines} onChange={(e) => setPrefs({ showLines: e.target.checked })} />
            線画
          </label>
          <label
            className="flex items-center gap-1.5 whitespace-nowrap text-sm text-slate-300"
            title="画面の表示だけの設定です（書き出しは常に不透明）"
          >
            塗り
            <input
              type="range"
              aria-label="塗りの不透明度"
              min={0}
              max={100}
              value={Math.round(prefs.fillOpacity * 100)}
              onChange={(e) => setPrefs({ fillOpacity: e.target.valueAsNumber / 100 })}
              className="w-20"
            />
            <span className="w-9 text-right font-mono text-xs text-slate-400">{Math.round(prefs.fillOpacity * 100)}%</span>
          </label>
        </>
      )}
      <div className="ml-auto flex items-center gap-1">
        {hasImage && (
          <button
            type="button"
            onClick={requestColoringFit}
            title="全体を表示（F）"
            className="whitespace-nowrap rounded-md px-2 py-1 text-sm text-slate-300 hover:bg-slate-800 hover:text-slate-50"
          >
            全体表示
          </button>
        )}
        <ThemeToggle />
        <button
          type="button"
          onClick={() => setHelpOpen(true)}
          title="使い方（ヘルプ）"
          aria-label="使い方（ヘルプ）"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-slate-700 text-sm font-semibold text-slate-300 hover:bg-slate-800 hover:text-slate-50"
        >
          ？
        </button>
      </div>
    </header>
  );
}
