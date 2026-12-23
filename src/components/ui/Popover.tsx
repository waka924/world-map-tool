import { useEffect, useRef, useState, type ReactNode } from 'react';

/** クリックで開閉する簡易ポップオーバー（外側クリック・Esc で閉じる） */
export function Popover({
  label,
  children,
  align = 'left',
  buttonClassName,
  title,
}: {
  label: ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  buttonClassName?: string;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        title={title}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={
          buttonClassName ??
          `flex items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm ${
            open ? 'bg-slate-700 text-white' : 'text-slate-300 hover:bg-slate-800 hover:text-slate-50'
          }`
        }
      >
        {label}
        <span className="text-[10px] text-slate-500">▼</span>
      </button>
      {open && (
        <div
          className={`absolute top-full z-40 mt-1 min-w-56 rounded-lg border border-slate-700 bg-slate-900 p-1 shadow-2xl ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({
  children,
  onClick,
  hint,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center justify-between gap-4 rounded px-3 py-1.5 text-left text-sm text-slate-200 hover:bg-slate-700 disabled:opacity-40 disabled:hover:bg-transparent"
    >
      <span>{children}</span>
      {hint && <span className="text-xs text-slate-500">{hint}</span>}
    </button>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="px-3 pb-1 pt-2 text-[11px] font-semibold tracking-wide text-slate-500">{children}</div>;
}
