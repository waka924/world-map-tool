import type { ReactNode } from 'react';
import { loadImageFile, openImageFile } from '../../store/actions';
import { useAppStore } from '../../store/appStore';
import { usePresetStore } from '../../store/presetStore';

export function Modal({
  title,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  /** 幅の広いダイアログ（ヘルプなど。中身が長ければスクロール） */
  wide?: boolean;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl ${wide ? 'max-h-[90vh] max-w-2xl overflow-y-auto' : 'max-w-md'}`}
      >
        <h2 className="mb-3 text-base font-semibold text-slate-100">{title}</h2>
        {children}
      </div>
    </div>
  );
}

/** アスペクト比警告・ドロップ時の振り分け */
export function Dialogs() {
  const dialog = useAppStore((s) => s.dialog);
  const setDialog = useAppStore((s) => s.setDialog);
  const presetTitle = usePresetStore((s) => s.current?.title ?? null);
  if (!dialog) return null;
  const close = () => setDialog(null);

  if (dialog.kind === 'aspect') {
    const ratio = dialog.width / dialog.height;
    return (
      <Modal title="アスペクト比が 2:1 ではありません" onClose={close}>
        <p className="mb-2 text-sm leading-relaxed text-slate-300">
          「{dialog.file.name}」は {dialog.width.toLocaleString()} × {dialog.height.toLocaleString()} px（横:縦 = {ratio.toFixed(3)}
          :1）です。
        </p>
        <p className="mb-4 text-sm leading-relaxed text-slate-400">
          正距円筒図法の世界全図は横:縦 = 2:1 である必要があります。このまま続行すると、画像の左右端を経度 ±180°、上下端を緯度 ±90°
          とみなして計算するため、面積や距離が正しくならない可能性があります。
        </p>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            className="rounded-md bg-slate-700 px-3 py-1.5 text-sm text-slate-100 hover:bg-slate-600"
            onClick={close}
          >
            キャンセル
          </button>
          <button
            type="button"
            className="rounded-md bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-500"
            onClick={() => {
              close();
              void loadImageFile(dialog.file, dialog.as);
            }}
          >
            強制的に続行
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="画像の読み込み先" onClose={close}>
      <p className="mb-4 text-sm text-slate-300">「{dialog.file.name}」をどのレイヤーとして読み込みますか？</p>
      <div className="space-y-2">
        <button
          type="button"
          autoFocus
          className="block w-full rounded-md border border-slate-600 bg-slate-800 px-3 py-2 text-left hover:border-sky-500"
          onClick={() => {
            close();
            void openImageFile(dialog.file, 'target');
          }}
        >
          <div className="text-sm font-medium text-slate-100">計測対象レイヤーを差し替え</div>
          <div className="text-xs text-slate-400">
            {presetTitle
              ? `登録済みマップ「${presetTitle}」を閉じ、自分の地図（ローカル作業）として開きます。色の名前は自分の地図用の保存データを使います（「${presetTitle}」の保存データはそのまま残ります）。`
              : '面積を再集計します。色ごとの名前・除外設定はそのまま引き継がれます。'}
          </div>
        </button>
        <button
          type="button"
          className="block w-full rounded-md border border-slate-600 bg-slate-800 px-3 py-2 text-left hover:border-sky-500"
          onClick={() => {
            close();
            void openImageFile(dialog.file, 'overlay');
          }}
        >
          <div className="text-sm font-medium text-slate-100">参照オーバーレイとして追加</div>
          <div className="text-xs text-slate-400">河川・地形などの確認用。面積計算には影響しません。</div>
        </button>
      </div>
      <div className="mt-4 flex justify-end">
        <button type="button" className="rounded-md px-3 py-1.5 text-sm text-slate-400 hover:text-slate-100" onClick={close}>
          キャンセル
        </button>
      </div>
    </Modal>
  );
}
