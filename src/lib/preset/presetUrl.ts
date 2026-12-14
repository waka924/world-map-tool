/**
 * プリセットの URL（?map=<id>）と、静的ファイルのパス解決（純関数）。
 *
 * 静的ファイルは必ず import.meta.env.BASE_URL を基準にする：
 *   manifest = new URL(BASE_URL + 'maps/manifest.json', ページの URL)
 *   各ファイル = new URL(manifest.json からの相対パス, manifest の URL)
 * BASE_URL が './'（相対）でも '/<repo>/'（GitHub Pages のサブパス）でも同じ場所を指す。
 */

import { findPreset, PRESET_ID_RE, type PresetEntry, type PresetManifest } from './manifest';

export const MAP_PARAM = 'map';

export interface MapParam {
  /** 正しい形式の ID（なければ null） */
  id: string | null;
  /** ?map= があったが ID として使えない値 */
  invalid?: string;
}

/** location.search から ?map= を読む */
export function parseMapParam(search: string): MapParam {
  const raw = new URLSearchParams(search).get(MAP_PARAM);
  if (raw === null) return { id: null };
  const v = raw.trim();
  if (!v) return { id: null };
  return PRESET_ID_RE.test(v) ? { id: v } : { id: null, invalid: v.slice(0, 80) };
}

/** ?map= を付け替えた URL（id が null なら外す）。ほかのパラメータとハッシュはそのまま */
export function withMapParam(href: string, id: string | null): string {
  const u = new URL(href);
  if (id) u.searchParams.set(MAP_PARAM, id);
  else u.searchParams.delete(MAP_PARAM);
  return u.toString();
}

/** 共有用の直開き URL（ページの URL から余計なパラメータとハッシュを落とし、?map=<id> だけにする） */
export function presetShareUrl(href: string, id: string): string {
  const u = new URL(href);
  u.search = '';
  u.hash = '';
  u.searchParams.set(MAP_PARAM, id);
  return u.toString();
}

/** manifest.json の絶対 URL */
export function manifestUrl(baseUrl: string, pageHref: string): string {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return new URL(`${base}maps/manifest.json`, pageHref).toString();
}

/** manifest.json に書かれた相対パス（または http(s) URL）を絶対 URL にする */
export function resolvePresetAsset(path: string, manifestHref: string): string {
  return new URL(path, manifestHref).toString();
}

/** URL の末尾のファイル名（読み込み時の表示名に使う） */
export function fileNameOfUrl(url: string, fallback: string): string {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
    return name || fallback;
  } catch {
    return fallback;
  }
}

export type PresetChoice =
  | { kind: 'none' }
  | { kind: 'open'; entry: PresetEntry }
  /** 指定された ID が登録されていない・形式が違う・一覧を読めない → 通常の初期画面へ */
  | { kind: 'fallback'; message: string };

/** 起動時の ?map= から、開くプリセットを決める */
export function choosePreset(search: string, manifest: Pick<PresetManifest, 'maps'> | null, manifestError?: string): PresetChoice {
  const p = parseMapParam(search);
  if (p.invalid !== undefined)
    return { kind: 'fallback', message: `「${p.invalid}」はマップの ID として使えません。通常の画面を開きます。` };
  if (!p.id) return { kind: 'none' };
  if (!manifest) {
    return {
      kind: 'fallback',
      message: `登録済みマップの一覧を読み込めなかったため、「${p.id}」を開けませんでした${manifestError ? `（${manifestError}）` : ''}。`,
    };
  }
  const entry = findPreset(manifest, p.id);
  if (!entry) return { kind: 'fallback', message: `「${p.id}」というマップは登録されていません。通常の画面を開きます。` };
  return { kind: 'open', entry };
}
