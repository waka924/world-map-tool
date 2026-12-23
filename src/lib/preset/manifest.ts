/**
 * 登録済みマップ（プリセット）の一覧 public/maps/manifest.json の検証。
 *
 * { "version": 1, "maps": [ { id, title, mapUrl, ... } ] }（maps の配列だけを置いてもよい）
 * 不正な項目はその 1 件だけを読み飛ばし、理由を warnings に入れる（一覧全体は壊さない）。
 * 初期画面の一覧に出すのは "listed": true の項目だけ。それ以外は共有リンク（?map=<id>）専用。
 *
 * 測定用データ（裏）と表示用テクスチャ（表）を分けるプリセット（現実の地球など）は、任意で次を書く:
 *   "measureUrl": 面積・連結成分・領海/EEZ・クリック判定に使う PNG（mapUrl の別名。どちらか一方は必須）
 *   "displayVariants": 画面と図法書き出しに描く画像の候補 [{ id, label, title?, url }]（{ id: { label, url } } の形でもよい）
 *   "defaultVariant": 最初に表示する候補の id（省略時は先頭）
 *   "attribution": 出典 [{ text, url? }]（画面の下端に小さく出す）
 */

import { EARTH_MEAN_RADIUS_KM } from '../geo/constants';

export type PresetViewMode = '2d' | 'projection';
export type PresetProjection = 'laea' | 'aeqd' | 'ortho';

export interface PresetDefaultView {
  mode?: PresetViewMode;
  projection?: PresetProjection;
  /** 中心の緯度・経度（度） */
  lat?: number;
  lon?: number;
  /** 図法ビューの視野角（度） */
  fov?: number;
  /** 2D 地図の倍率（1 = 全体が収まる大きさ） */
  zoom?: number;
}

/** 表示用テクスチャの候補（url が測定用 PNG と同じなら、測定データをそのまま描く） */
export interface PresetDisplayVariant {
  /** 英数字・ハイフン・アンダースコア（32 文字まで） */
  id: string;
  /** 切替ボタンの短い名前（例: 衛星） */
  label: string;
  /** ツールチップなどに出す名前（例: 衛星写真） */
  title: string;
  /** manifest.json からの相対パス、または http(s) の URL（PNG・WebP・JPEG） */
  url: string;
}

/** 出典の 1 項目 */
export interface PresetAttribution {
  text: string;
  /** 出典のページ（http(s) のみ） */
  url?: string;
}

export interface PresetEntry {
  id: string;
  title: string;
  description?: string;
  author?: string;
  license?: string;
  planetRadiusKm?: number;
  /** 測定用 PNG（manifest に measureUrl だけが書かれていればその値） */
  mapUrl: string;
  /** 測定用 PNG を明示したとき（mapUrl と同じ値） */
  measureUrl?: string;
  /** 表示用テクスチャの候補（2 つ以上あると、地図の上に切替が出る） */
  displayVariants?: PresetDisplayVariant[];
  /** 最初に表示する候補の id（displayVariants のどれか） */
  defaultVariant?: string;
  attribution?: PresetAttribution[];
  thumbnailUrl?: string;
  paletteUrl?: string;
  measurementsUrl?: string;
  seaZonesUrl?: string;
  defaultView?: PresetDefaultView;
  /** 初期画面の一覧に出す（省略時は出さない＝共有リンク専用） */
  listed?: true;
}

export interface PresetManifest {
  maps: PresetEntry[];
  /** 読み飛ばした項目の理由 */
  warnings: string[];
}

/** URL の ?map= に使える ID（英数字・ハイフン・アンダースコア、64 文字まで） */
export const PRESET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const isPresetId = (v: unknown): v is string => typeof v === 'string' && PRESET_ID_RE.test(v);

/**
 * 取得してよいパスか。manifest.json からの相対パス、または http(s) の URL だけを許す
 * （javascript: や data: などは不可）。
 */
export function isSafeAssetPath(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const s = v.trim();
  if (!s || s.length > 2048 || /[\u0000-\u001f\\]/.test(s)) return false;
  if (s.startsWith('//')) return false; // プロトコル省略の外部 URL は曖昧なので不可
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(s);
  if (scheme) return scheme[1].toLowerCase() === 'https' || scheme[1].toLowerCase() === 'http';
  return true;
}

const optText = (v: unknown, max = 2000): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 表示用テクスチャの候補の id */
export const VARIANT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
/** 候補の数の上限 */
export const MAX_DISPLAY_VARIANTS = 8;

const isHttpUrl = (v: string) => /^https?:\/\//i.test(v);

function parseVariants(v: unknown, warn: (m: string) => void): PresetDisplayVariant[] | undefined {
  if (v === undefined) return undefined;
  // { binary: { label, url }, ... } の形も受け付ける（書いた順に並べる）
  const list: unknown[] | null = Array.isArray(v)
    ? v
    : isRecord(v)
      ? Object.entries(v).map(([id, x]) => (isRecord(x) ? { id, ...x } : x))
      : null;
  if (!list) {
    warn('displayVariants は配列（またはオブジェクト）で指定してください（無視しました）');
    return undefined;
  }
  const out: PresetDisplayVariant[] = [];
  const seen = new Set<string>();
  list.forEach((x, i) => {
    const at = `displayVariants[${i}]`;
    if (!isRecord(x)) return warn(`${at} がオブジェクトではありません（無視しました）`);
    if (typeof x.id !== 'string' || !VARIANT_ID_RE.test(x.id))
      return warn(`${at}: id は英数字・ハイフン・アンダースコア（32 文字まで）です（無視しました）`);
    if (seen.has(x.id)) return warn(`${at}: id「${x.id}」が重複しています（最初の 1 件だけを使います）`);
    if (!isSafeAssetPath(x.url)) return warn(`${at}: url（画像の相対パス）がないか、使えない形式です（無視しました）`);
    if (out.length >= MAX_DISPLAY_VARIANTS) return warn(`${at}: 表示の候補は ${MAX_DISPLAY_VARIANTS} 個までです（無視しました）`);
    const label = optText(x.label, 24) ?? x.id;
    seen.add(x.id);
    out.push({ id: x.id, label, title: optText(x.title, 80) ?? label, url: x.url.trim() });
  });
  return out.length > 0 ? out : undefined;
}

function parseAttribution(v: unknown, warn: (m: string) => void): PresetAttribution[] | undefined {
  if (v === undefined) return undefined;
  const list = typeof v === 'string' ? [{ text: v }] : Array.isArray(v) ? v : null;
  if (!list) {
    warn('attribution は配列で指定してください（無視しました）');
    return undefined;
  }
  const out: PresetAttribution[] = [];
  list.slice(0, 8).forEach((x, i) => {
    const r = typeof x === 'string' ? { text: x } : x;
    const text = isRecord(r) ? optText(r.text, 120) : undefined;
    if (!text || !isRecord(r)) return warn(`attribution[${i}]: text がありません（無視しました）`);
    const item: PresetAttribution = { text };
    if (r.url !== undefined) {
      if (typeof r.url === 'string' && isHttpUrl(r.url.trim()) && isSafeAssetPath(r.url)) item.url = r.url.trim();
      else warn(`attribution[${i}]: url は http(s) の URL です（リンクなしで表示します）`);
    }
    out.push(item);
  });
  return out.length > 0 ? out : undefined;
}

function parseView(v: unknown, warn: (m: string) => void): PresetDefaultView | undefined {
  if (v === undefined) return undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    warn('defaultView はオブジェクトで指定してください（無視しました）');
    return undefined;
  }
  const r = v as Record<string, unknown>;
  const out: PresetDefaultView = {};
  if (r.mode !== undefined) {
    if (r.mode === '2d' || r.mode === 'projection') out.mode = r.mode;
    else warn(`defaultView.mode は "2d" か "projection" です（"${String(r.mode)}" は無視しました）`);
  }
  if (r.projection !== undefined) {
    if (r.projection === 'laea' || r.projection === 'aeqd' || r.projection === 'ortho') out.projection = r.projection;
    else warn(`defaultView.projection は laea / aeqd / ortho です（"${String(r.projection)}" は無視しました）`);
  }
  if (r.lat !== undefined) {
    if (finite(r.lat) && r.lat >= -90 && r.lat <= 90) out.lat = r.lat;
    else warn('defaultView.lat は -90〜90 の数値です（無視しました）');
  }
  if (r.lon !== undefined) {
    if (finite(r.lon) && r.lon >= -180 && r.lon <= 360) out.lon = r.lon > 180 ? r.lon - 360 : r.lon;
    else warn('defaultView.lon は -180〜180 の数値です（無視しました）');
  }
  if (r.fov !== undefined) {
    if (finite(r.fov) && r.fov > 0 && r.fov <= 180) out.fov = r.fov;
    else warn('defaultView.fov は 0〜180 の角度（度）です（無視しました）');
  }
  if (r.zoom !== undefined) {
    if (finite(r.zoom) && r.zoom >= 1 && r.zoom <= 1000) out.zoom = r.zoom;
    else warn('defaultView.zoom は 1 以上の数値です（無視しました）');
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 1 件を検証する（使えなければ null と理由） */
export function parsePresetEntry(v: unknown, warn: (m: string) => void = () => undefined): PresetEntry | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    warn('項目がオブジェクトではありません');
    return null;
  }
  const r = v as Record<string, unknown>;
  const label = typeof r.id === 'string' ? `「${r.id}」` : '（id なし）';
  if (!isPresetId(r.id)) {
    warn(`${label}: id は英数字・ハイフン・アンダースコア（64 文字まで）で指定してください`);
    return null;
  }
  const title = optText(r.title, 200);
  if (!title) {
    warn(`${label}: title がありません`);
    return null;
  }
  const w = (m: string) => warn(`${label}: ${m}`);
  const measure = isSafeAssetPath(r.measureUrl) ? r.measureUrl.trim() : null;
  const map = isSafeAssetPath(r.mapUrl) ? r.mapUrl.trim() : null;
  if (r.measureUrl !== undefined && !measure) w('measureUrl が使えない形式です（無視しました）');
  if (!measure && !map) {
    warn(`${label}: mapUrl（ベースマップ PNG の相対パス）がないか、使えない形式です`);
    return null;
  }
  if (measure && map && measure !== map) w('measureUrl と mapUrl が違います（測定には measureUrl を使います）');
  const entry: PresetEntry = { id: r.id, title, mapUrl: (measure ?? map)! };
  if (measure) entry.measureUrl = measure;
  const description = optText(r.description);
  const author = optText(r.author, 200);
  const license = optText(r.license, 200);
  if (description) entry.description = description;
  if (author) entry.author = author;
  if (license) entry.license = license;
  if (r.planetRadiusKm !== undefined) {
    if (finite(r.planetRadiusKm) && r.planetRadiusKm > 0 && r.planetRadiusKm < 1e7) entry.planetRadiusKm = r.planetRadiusKm;
    else w('planetRadiusKm は正の数値（km）です（地球の半径を使います）');
  }
  for (const k of ['thumbnailUrl', 'paletteUrl', 'measurementsUrl', 'seaZonesUrl'] as const) {
    if (r[k] === undefined) continue;
    if (isSafeAssetPath(r[k])) entry[k] = (r[k] as string).trim();
    else w(`${k} が使えない形式です（無視しました）`);
  }
  const view = parseView(r.defaultView, w);
  if (view) entry.defaultView = view;
  const variants = parseVariants(r.displayVariants, w);
  if (variants) {
    entry.displayVariants = variants;
    if (r.defaultVariant !== undefined) {
      if (typeof r.defaultVariant === 'string' && variants.some((x) => x.id === r.defaultVariant)) entry.defaultVariant = r.defaultVariant;
      else w(`defaultVariant「${String(r.defaultVariant)}」は displayVariants にありません（先頭の候補を使います）`);
    }
  } else if (r.defaultVariant !== undefined) w('defaultVariant は displayVariants と一緒に指定してください（無視しました）');
  const attribution = parseAttribution(r.attribution, w);
  if (attribution) entry.attribution = attribution;
  if (r.listed === true) entry.listed = true;
  else if (r.listed !== undefined && r.listed !== false) w('listed は true / false で指定してください（一覧には出しません）');
  return entry;
}

/** manifest.json（JSON を解析したもの）を検証する。形そのものが違えば例外 */
export function parseManifest(data: unknown): PresetManifest {
  const list = Array.isArray(data) ? data : data && typeof data === 'object' ? (data as Record<string, unknown>).maps : undefined;
  if (!Array.isArray(list)) throw new Error('manifest.json の形式が正しくありません（maps の配列が必要です）。');
  const warnings: string[] = [];
  const maps: PresetEntry[] = [];
  const seen = new Set<string>();
  list.forEach((v, i) => {
    const e = parsePresetEntry(v, (m) => warnings.push(`maps[${i}] ${m}`));
    if (!e) return;
    if (seen.has(e.id)) {
      warnings.push(`maps[${i}] 「${e.id}」: id が重複しています（最初の 1 件だけを使います）`);
      return;
    }
    seen.add(e.id);
    maps.push(e);
  });
  return { maps, warnings };
}

export function findPreset(manifest: Pick<PresetManifest, 'maps'> | null, id: string): PresetEntry | null {
  return manifest?.maps.find((m) => m.id === id) ?? null;
}

/** 初期画面の一覧に出す項目（"listed": true のものだけ。並びは manifest.json の順） */
export function listedPresets(maps: readonly PresetEntry[]): PresetEntry[] {
  return maps.filter((m) => m.listed === true);
}

/** 測定（面積・連結成分・領海/EEZ・クリック判定）に使う PNG のパス */
export function presetMeasureUrl(entry: PresetEntry): string {
  return entry.measureUrl ?? entry.mapUrl;
}

export function presetRadiusKm(entry: PresetEntry): number {
  return entry.planetRadiusKm ?? EARTH_MEAN_RADIUS_KM;
}
