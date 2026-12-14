import { Component, type ErrorInfo, type ReactNode } from 'react';

/** WebGL2 が使えるか（使えなければ理由） */
export function checkWebGL2(): { ok: true } | { ok: false; reason: string } {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return { ok: false, reason: 'このブラウザ（または端末の設定）では WebGL2 を使えません。' };
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: `WebGL2 の初期化に失敗しました: ${(e as Error).message}` };
  }
}

function GuideFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 p-6 text-slate-200">
      <div className="w-full max-w-xl rounded-xl border border-slate-700 bg-slate-900 p-6 shadow-2xl" role="alert">
        <div className="mb-3 flex items-center gap-2">
          <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" className="h-7 w-7" />
          <span className="text-sm text-slate-400">架空世界マップ 球面計測ツール</span>
        </div>
        <h1 className="mb-3 text-lg font-semibold text-slate-100">{title}</h1>
        {children}
      </div>
    </div>
  );
}

/** WebGL2 非対応の案内 */
export function UnsupportedScreen({ reason }: { reason: string }) {
  return (
    <GuideFrame title="このブラウザでは地図を表示できません">
      <p className="mb-3 text-sm leading-relaxed text-slate-300">
        このツールは地図の描画に <strong className="font-medium text-slate-100">WebGL2</strong> を使います。{reason}
      </p>
      <h2 className="mb-1.5 text-sm font-semibold text-slate-200">次の方法をお試しください</h2>
      <ul className="mb-4 list-disc space-y-1 pl-5 text-sm leading-relaxed text-slate-400">
        <li>最新の Chrome・Edge・Firefox・Safari（15 以降）で開く</li>
        <li>ブラウザの設定で「ハードウェア アクセラレーション（グラフィック アクセラレーション）」を有効にして再起動する</li>
        <li>グラフィックドライバーを更新する／リモートデスクトップや仮想マシンの外で開く</li>
        <li>
          WebGL2 が有効かは <code className="rounded bg-slate-800 px-1">chrome://gpu</code>（Chrome・Edge）や{' '}
          <code className="rounded bg-slate-800 px-1">about:support</code>（Firefox）で確認できます
        </li>
      </ul>
      <p className="text-xs leading-relaxed text-slate-500">
        高解像度の地図は PC のブラウザでのご利用をおすすめします。画像はサーバーへ送信されず、ブラウザ内のみで処理されます。
      </p>
    </GuideFrame>
  );
}

/** 予期しない描画エラーで真っ白にならないように、案内と再読み込みボタンを出す */
export class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[球面計測ツール] 画面の描画中にエラーが発生しました', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <GuideFrame title="問題が発生しました">
        <p className="mb-3 text-sm leading-relaxed text-slate-300">
          画面の表示中にエラーが発生しました。ページを再読み込みしてください。色の名前・計測などの保存データはブラウザに残っています。
        </p>
        <pre className="mb-4 max-h-40 overflow-auto rounded bg-slate-950 p-2 text-xs text-rose-300">{error.message}</pre>
        <button
          type="button"
          className="rounded-md bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500"
          onClick={() => location.reload()}
        >
          再読み込み
        </button>
      </GuideFrame>
    );
  }
}
