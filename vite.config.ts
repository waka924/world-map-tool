import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * 配信先のパス。
 * - 既定は相対パス './'：GitHub Pages のサブパス（https://<user>.github.io/<repo>/）・Cloudflare Pages・
 *   任意のフォルダのどこに置いても、JS・CSS・Web Worker・public/maps/ 配下が同じ相対位置で解決される。
 * - 絶対パスで固定したいときは環境変数で指定する（例: VITE_BASE_PATH="/my-repo/" npm run build、Cloudflare Pages なら "/"）。
 * アプリ内で静的ファイルを取得するときは、必ず import.meta.env.BASE_URL を基準に解決する（src/lib/preset/presetUrl.ts）。
 */
function basePath(): string {
  const raw = (process.env.VITE_BASE_PATH ?? '').trim();
  if (!raw || raw === '.' || raw === './') return './';
  // Git Bash（MSYS）は "/repo/" のような値を "C:/Program Files/Git/repo/" に書き換えてしまう
  if (/^[A-Za-z]:[\\/]/.test(raw)) {
    throw new Error(
      `VITE_BASE_PATH が Windows のパス（${raw}）になっています。Git Bash では MSYS_NO_PATHCONV=1 を付けるか、` +
        'PowerShell で $env:VITE_BASE_PATH="/repo/" のように指定してください。',
    );
  }
  // 先頭と末尾の "/" をそろえる（"my-repo" → "/my-repo/"）
  if (/^https?:\/\//.test(raw)) return raw.endsWith('/') ? raw : `${raw}/`;
  return `/${raw.replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/');
}

/**
 * OGP の og:url・og:image を絶対 URL で入れる（SNS のプレビューは相対 URL を解決しないため）。
 * 公開先の URL が分かるときだけ（例: VITE_SITE_URL="https://user.github.io/my-repo/"。GitHub Actions では自動で渡す）。
 */
function ogpAbsoluteUrls(): Plugin {
  return {
    name: 'ogp-absolute-urls',
    transformIndexHtml(html) {
      const raw = (process.env.VITE_SITE_URL ?? '').trim();
      if (!/^https?:\/\//.test(raw)) return html;
      const site = raw.endsWith('/') ? raw : `${raw}/`;
      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
      return {
        html,
        tags: [
          { tag: 'meta', attrs: { property: 'og:url', content: esc(site) }, injectTo: 'head' },
          { tag: 'meta', attrs: { property: 'og:image', content: esc(new URL('og-image.png', site).toString()) }, injectTo: 'head' },
          { tag: 'meta', attrs: { property: 'og:image:width', content: '1200' }, injectTo: 'head' },
          { tag: 'meta', attrs: { property: 'og:image:height', content: '630' }, injectTo: 'head' },
        ],
      };
    },
  };
}

export default defineConfig({
  base: basePath(),
  plugins: [react(), tailwindcss(), ogpAbsoluteUrls()],
  worker: { format: 'es' },
  build: {
    // 1 画面完結のツールで、本体は gzip 後 約 180 kB。分割すると Worker と UI の初回表示が遅くなるので 1 つのままにする
    chunkSizeWarningLimit: 1000,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
