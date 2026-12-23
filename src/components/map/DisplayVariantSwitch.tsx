import { selectDisplayVariant } from '../../store/displayVariantActions';
import { useDisplayVariantStore, variantsActive } from '../../store/displayVariantStore';
import { useAppStore } from '../../store/appStore';

/**
 * 地図の右下に出す表示の切替（二値／衛星／衛星+国境など）。表示の候補を 2 つ以上持つプリセットを開いているときだけ出す。
 * 切り替わるのは画面と図法書き出しに描く画像だけで、面積・陸塊・領海/EEZ・クリック判定は常に測定用の画像で行う。
 * 画像の候補を初めて選んだときは、読み込みが終わるまで前の表示のまま、横に進捗を出す。
 */
export function DisplayVariantSwitch() {
  const targetId = useAppStore((s) => s.target?.id ?? null);
  const dvTarget = useDisplayVariantStore((s) => s.targetId);
  const variants = useDisplayVariantStore((s) => s.variants);
  const selected = useDisplayVariantStore((s) => s.selected);
  const status = useDisplayVariantStore((s) => s.status);
  if (!variantsActive({ targetId: dvTarget, variants }, targetId) || variants.length < 2) return null;
  const loading = variants.find((v) => status[v.id]?.state === 'loading');
  const ratio = loading ? status[loading.id]?.ratio : null;
  return (
    <div
      className="absolute bottom-3 right-3 z-10 flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900/92 py-1 pl-3 pr-1 text-xs text-slate-300 shadow-xl backdrop-blur"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      data-testid="display-variant-switch"
    >
      {loading && (
        <span className="flex items-center gap-1.5 text-[11px] text-slate-400" role="status" aria-live="polite">
          <span aria-hidden="true" className="h-3 w-3 animate-spin rounded-full border-2 border-slate-600 border-t-sky-400" />
          <span>
            {ratio !== null && ratio !== undefined && ratio >= 1
              ? `${loading.label}を準備中…` // ダウンロードが終わり、デコードと GPU への転送をしている
              : `${loading.label}を読み込み中${ratio !== null && ratio !== undefined ? ` ${Math.floor(ratio * 100)}%` : '…'}`}
          </span>
        </span>
      )}
      <span
        className="text-[11px] text-slate-400"
        title="表示する画像を切り替えます。面積・陸塊・領海/EEZ・クリック判定は常に二値画像（測定用データ）で行います。"
      >
        表示
      </span>
      <div role="radiogroup" aria-label="地図の表示" className="flex gap-0.5 rounded-full bg-slate-800/80 p-0.5">
        {variants.map((v) => {
          const active = selected === v.id;
          const st = status[v.id]?.state;
          const note =
            st === 'idle' ? '（選ぶと読み込みます）' : st === 'error' ? '（読み込みに失敗しました。もう一度選ぶと再試行します）' : '';
          return (
            <button
              key={v.id}
              type="button"
              role="radio"
              aria-checked={active}
              title={`${v.title}${note}`}
              onClick={() => void selectDisplayVariant(v.id)}
              className={`rounded-full px-2.5 py-1 leading-none transition-colors ${
                active ? 'bg-sky-600 font-medium text-white' : 'text-slate-300 hover:bg-slate-700 hover:text-slate-100'
              }`}
            >
              {v.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
