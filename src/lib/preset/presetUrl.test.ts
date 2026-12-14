import { describe, expect, it } from 'vitest';
import type { PresetEntry } from './manifest';
import { choosePreset, fileNameOfUrl, manifestUrl, parseMapParam, presetShareUrl, resolvePresetAsset, withMapParam } from './presetUrl';

const maps: PresetEntry[] = [
  { id: 'sample', title: 'サンプル', mapUrl: 'sample/sample-world.png' },
  { id: 'my-world_2', title: '二つ目', mapUrl: 'https://cdn.example.com/w.png' },
];

describe('?map= の解析', () => {
  it('ID を取り出す（前後の空白は無視）', () => {
    expect(parseMapParam('?map=sample')).toEqual({ id: 'sample' });
    expect(parseMapParam('?x=1&map=my-world_2&y=2')).toEqual({ id: 'my-world_2' });
    expect(parseMapParam('?map=%20sample%20')).toEqual({ id: 'sample' });
  });

  it('?map がない・空なら null', () => {
    expect(parseMapParam('')).toEqual({ id: null });
    expect(parseMapParam('?foo=bar')).toEqual({ id: null });
    expect(parseMapParam('?map=')).toEqual({ id: null });
  });

  it('ID として使えない値は invalid として返す（パス区切り・記号・長すぎ）', () => {
    expect(parseMapParam('?map=../etc')).toEqual({ id: null, invalid: '../etc' });
    expect(parseMapParam('?map=%3Cscript%3E')).toEqual({ id: null, invalid: '<script>' });
    expect(parseMapParam(`?map=${'a'.repeat(65)}`).id).toBeNull();
    expect(parseMapParam('?map=-lead').id).toBeNull();
  });
});

describe('起動時に開くマップの決定（不明な ID のフォールバック）', () => {
  it('登録済みの ID なら開く', () => {
    const c = choosePreset('?map=sample', { maps });
    expect(c.kind).toBe('open');
    if (c.kind === 'open') expect(c.entry.title).toBe('サンプル');
  });

  it('?map がなければ何もしない', () => {
    expect(choosePreset('', { maps })).toEqual({ kind: 'none' });
    expect(choosePreset('?map=', null)).toEqual({ kind: 'none' });
  });

  it('未登録の ID・不正な ID・一覧が読めないときは通知文つきで通常画面へ', () => {
    const unknown = choosePreset('?map=nope', { maps });
    expect(unknown.kind).toBe('fallback');
    if (unknown.kind === 'fallback') expect(unknown.message).toContain('「nope」');
    const invalid = choosePreset('?map=a/b', { maps });
    expect(invalid.kind).toBe('fallback');
    const noManifest = choosePreset('?map=sample', null, 'HTTP 404');
    expect(noManifest.kind).toBe('fallback');
    if (noManifest.kind === 'fallback') expect(noManifest.message).toContain('HTTP 404');
    // 大文字小文字は区別する
    expect(choosePreset('?map=Sample', { maps }).kind).toBe('fallback');
  });
});

describe('URL の更新', () => {
  it('?map を付ける・差し替える・外す（ほかのパラメータとハッシュは残す）', () => {
    const href = 'https://user.github.io/test-repo/?lang=ja#top';
    expect(withMapParam(href, 'sample')).toBe('https://user.github.io/test-repo/?lang=ja&map=sample#top');
    expect(withMapParam('https://user.github.io/test-repo/?map=old&lang=ja', 'sample')).toBe(
      'https://user.github.io/test-repo/?map=sample&lang=ja',
    );
    expect(withMapParam('https://user.github.io/test-repo/?map=sample&lang=ja', null)).toBe('https://user.github.io/test-repo/?lang=ja');
    expect(withMapParam('https://user.github.io/test-repo/?map=sample', null)).toBe('https://user.github.io/test-repo/');
    expect(withMapParam('http://localhost:5173/', null)).toBe('http://localhost:5173/');
  });

  it('共有リンクは ?map=<id> だけ（ほかのパラメータ・ハッシュは落とす）', () => {
    expect(presetShareUrl('https://user.github.io/test-repo/?map=old&debug=1#x', 'sample')).toBe(
      'https://user.github.io/test-repo/?map=sample',
    );
    expect(presetShareUrl('https://user.github.io/test-repo/index.html', 'my-world_2')).toBe(
      'https://user.github.io/test-repo/index.html?map=my-world_2',
    );
  });
});

describe('BASE_URL を基準にしたプリセットのパス解決', () => {
  it('base が相対（./）でも、GitHub Pages のサブパスでも同じ場所を指す', () => {
    const page = 'https://user.github.io/test-repo/?map=sample';
    const viaRelative = manifestUrl('./', page);
    const viaAbsolute = manifestUrl('/test-repo/', page);
    expect(viaRelative).toBe('https://user.github.io/test-repo/maps/manifest.json');
    expect(viaAbsolute).toBe(viaRelative);
    // 末尾の / がない指定や index.html 直指定でも同じ
    expect(manifestUrl('/test-repo', page)).toBe(viaRelative);
    expect(manifestUrl('./', 'https://user.github.io/test-repo/index.html')).toBe(viaRelative);
    // ルート配信（Cloudflare Pages・ローカルの開発サーバー）
    expect(manifestUrl('/', 'http://localhost:5173/?map=sample')).toBe('http://localhost:5173/maps/manifest.json');
  });

  it('manifest.json からの相対パスで各ファイルを解決する（外部 URL はそのまま）', () => {
    const m = 'https://user.github.io/test-repo/maps/manifest.json';
    expect(resolvePresetAsset('sample/sample-world.png', m)).toBe('https://user.github.io/test-repo/maps/sample/sample-world.png');
    expect(resolvePresetAsset('./sample/palette.json', m)).toBe('https://user.github.io/test-repo/maps/sample/palette.json');
    expect(resolvePresetAsset('../shared/a.json', m)).toBe('https://user.github.io/test-repo/shared/a.json');
    expect(resolvePresetAsset('https://cdn.example.com/w.png', m)).toBe('https://cdn.example.com/w.png');
    // 日本語のファイル名もエンコードされる
    expect(resolvePresetAsset('世界/地図.png', m)).toBe('https://user.github.io/test-repo/maps/%E4%B8%96%E7%95%8C/%E5%9C%B0%E5%9B%B3.png');
  });

  it('URL からファイル名を取り出す', () => {
    expect(fileNameOfUrl('https://user.github.io/test-repo/maps/sample/sample-world.png', 'x.png')).toBe('sample-world.png');
    expect(fileNameOfUrl('https://a.example/maps/%E5%9C%B0%E5%9B%B3.png?v=1', 'x.png')).toBe('地図.png');
    expect(fileNameOfUrl('https://a.example/', 'x.png')).toBe('x.png');
    expect(fileNameOfUrl('not a url', 'x.png')).toBe('x.png');
  });
});
