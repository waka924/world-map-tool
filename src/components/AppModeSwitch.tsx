import { useAppModeStore, type AppMode } from '../store/appModeStore';

const MODES: { mode: AppMode; label: string; sub: string; title: string }[] = [
  { mode: 'sphere', label: '球面計測', sub: '（世界地図）', title: '正距円筒図法の世界地図で、面積・距離・海岸線などを測る' },
  {
    mode: 'coloring',
    label: '白地図塗り分け',
    sub: '（行政区画）',
    title: '1 国の白地図（線画）を、隣どうしが違う色になるように塗り分ける',
  },
];

/** 画面のモードの切り替え（両方のモードのツールバー左端に置く） */
export function AppModeSwitch({ compact = false }: { compact?: boolean }) {
  const mode = useAppModeStore((s) => s.mode);
  const setMode = useAppModeStore((s) => s.setMode);
  return (
    <nav className="flex shrink-0 items-center rounded-lg border border-slate-600 p-0.5" aria-label="アプリのモード">
      {MODES.map((m) => {
        const active = mode === m.mode;
        return (
          <button
            key={m.mode}
            type="button"
            title={m.title}
            aria-label={m.label + m.sub}
            aria-pressed={active}
            onClick={() => setMode(m.mode)}
            className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
              active ? 'bg-slate-200 text-slate-900' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
            }`}
          >
            {m.label}
            <span className={`font-normal ${compact ? 'hidden min-[1760px]:inline' : 'hidden lg:inline'}`}>{m.sub}</span>
          </button>
        );
      })}
    </nav>
  );
}
