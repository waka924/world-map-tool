import { Fragment } from 'react';
import type { PresetAttribution as Attribution } from '../lib/preset/manifest';

/** プリセットの出典（「出典: A / B」。URL があればリンク）。出典がなければ何も出さない */
export function PresetAttribution({ items, className = '' }: { items: Attribution[] | undefined; className?: string }) {
  if (!items || items.length === 0) return null;
  return (
    <span className={className} title={`出典: ${items.map((a) => a.text).join(' / ')}`}>
      出典:{' '}
      {items.map((a, i) => (
        <Fragment key={`${a.text}-${i}`}>
          {i > 0 && ' / '}
          {a.url ? (
            <a
              href={a.url}
              target="_blank"
              rel="noopener noreferrer"
              className="underline decoration-dotted underline-offset-2 hover:text-slate-200"
            >
              {a.text}
            </a>
          ) : (
            a.text
          )}
        </Fragment>
      ))}
    </span>
  );
}
