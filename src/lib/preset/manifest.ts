/**
 * 登録済みマップ（プリセット）の一覧 public/maps/manifest.json の検証。
 *
 * { "version": 1, "maps": [ { id, title, mapUrl, ... } ] }（maps の配列だけを置いてもよい）
 * 不正な項目はその 1 件だけを読み飛ばし、理由を warnings に入れる（一覧全体は壊さない）。
 * 初期画面の一覧に出すのは "listed": true の項目だけ。それ以外は共有リンク（?map=<id>）専用。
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

export interface PresetEntry {
  id: string;
  title: string;
  description?: string;
  author?: string;
  license?: string;
  planetRadiusKm?: number;
  mapUrl: string;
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
  if (!isSafeAssetPath(r.mapUrl)) {
    warn(`${label}: mapUrl（ベースマップ PNG の相対パス）がないか、使えない形式です`);
    return null;
  }
  const w = (m: string) => warn(`${label}: ${m}`);
  const entry: PresetEntry = { id: r.id, title, mapUrl: r.mapUrl.trim() };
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

export function presetRadiusKm(entry: PresetEntry): number {
  return entry.planetRadiusKm ?? EARTH_MEAN_RADIUS_KM;
}
