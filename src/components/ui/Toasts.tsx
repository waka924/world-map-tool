import { useAppStore } from '../../store/appStore';

export function Toasts() {
  const toasts = useAppStore((s) => s.toasts);
  const dismiss = useAppStore((s) => s.dismissToast);
  return (
    <div className="pointer-events-none fixed bottom-10 left-1/2 z-50 flex w-[min(560px,90vw)] -translate-x-1/2 flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`pointer-events-auto flex items-start gap-3 rounded-lg border px-4 py-2.5 text-sm shadow-xl ${
            t.kind === 'error'
              ? 'border-red-500/60 bg-red-950/95 text-red-100'
              : t.kind === 'success'
                ? 'border-emerald-500/50 bg-slate-900/95 text-emerald-100'
                : 'border-sky-500/50 bg-slate-900/95 text-sky-100'
          }`}
        >
          <span className="flex-1 leading-relaxed">{t.text}</span>
          <button type="button" className="text-slate-400 hover:text-slate-50" onClick={() => dismiss(t.id)} aria-label="閉じる">
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
