import { openColoringSample, pickColoringPng } from '../../store/coloringActions';

/** 白地図を開く前の画面 */
export function ColoringWelcome() {
  return (
    <div className="absolute inset-0 overflow-y-auto" data-ui data-testid="coloring-welcome">
      <div className="flex min-h-full items-center justify-center p-4 sm:p-6">
        <section className="w-full max-w-2xl rounded-xl border-2 border-dashed border-slate-600 bg-slate-900/80 p-5 sm:p-6">
          <h2 className="mb-2 text-lg font-semibold text-slate-100">白地図を塗り分ける</h2>
          <p className="mb-4 text-sm leading-relaxed text-slate-300">
            線画だけの白地図 PNG をドロップすると、閉じた区画を自動で見つけ、隣どうしが違う色になるように 4〜6
            色で塗り分けます。結果は、線画レイヤーの真下に置ける透過 PNG で書き出せます。
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="rounded-md bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500"
              onClick={() => void pickColoringPng()}
            >
              白地図 PNG を選択…
            </button>
            <button
              type="button"
              className="rounded-md border border-slate-600 px-4 py-2 text-sm text-slate-200 hover:bg-slate-800"
              onClick={() => void openColoringSample()}
            >
              サンプルで試す
            </button>
          </div>
          <h3 className="mb-1.5 mt-5 text-sm font-semibold text-slate-200">対応している白地図</h3>
          <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-slate-400">
            <li>
              <span className="text-slate-200">透過背景＋線画</span>、または<span className="text-slate-200">白背景＋濃い色の線画</span>
              （自動で見分けます）
            </li>
            <li>縦横比は自由です（1 辺 16,384px・1 億画素まで）。アンチエイリアスのある線でも使えます</li>
            <li>文字や記号も線として扱われるので、地名などは非表示にして書き出した PNG をおすすめします</li>
          </ul>
          <p className="mt-5 rounded-lg bg-slate-800/70 p-3 text-sm leading-relaxed text-slate-300">
            画像はサーバーへ送信されず、お使いのブラウザ内のみで処理されます。
          </p>
        </section>
      </div>
    </div>
  );
}
