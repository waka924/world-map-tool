/**
 * プリセットの表示用テクスチャ（表）の候補を、取得する絶対 URL と描き方に解決する（純関数）。
 *
 * - 'measure': 測定用 PNG（裏）と同じ画像。追加のダウンロードはせず、測定データ（色 ID）をそのまま描く。
 * - 'image'  : 別の画像（衛星写真など）。選ばれたときに初めて取得し、計測対象の色の代わりに描く。
 *
 * URL は manifest.json の URL（import.meta.env.BASE_URL から作る）を基準に解決するので、
 * GitHub Pages のサブパス配信でも同じ場所を指す。
 */

import { presetMeasureUrl, type PresetEntry } from './manifest';
import { resolvePresetAsset } from './presetUrl';

export type DisplayVariantKind = 'measure' | 'image';

export interface ResolvedDisplayVariant {
  id: string;
  label: string;
  title: string;
  /** 取得する絶対 URL（'measure' なら測定用 PNG の URL） */
  url: string;
  kind: DisplayVariantKind;
}

export interface ResolvedDisplayVariants {
  variants: ResolvedDisplayVariant[];
  /** 最初に表示する候補 */
  defaultId: string;
}

/** 表示の切替を出すか（候補が 2 つ以上） */
export function hasDisplaySwitch(entry: Pick<PresetEntry, 'displayVariants'> | null | undefined): boolean {
  return (entry?.displayVariants?.length ?? 0) >= 2;
}

/** 候補を絶対 URL と描き方に解決する。候補がなければ null（従来どおり測定用 PNG だけを描く） */
export function resolveDisplayVariants(entry: PresetEntry, manifestHref: string): ResolvedDisplayVariants | null {
  const list = entry.displayVariants;
  if (!list || list.length === 0) return null;
  const measure = resolvePresetAsset(presetMeasureUrl(entry), manifestHref);
  const variants = list.map((v): ResolvedDisplayVariant => {
    const url = resolvePresetAsset(v.url, manifestHref);
    return { id: v.id, label: v.label, title: v.title, url, kind: url === measure ? 'measure' : 'image' };
  });
  const defaultId = variants.some((v) => v.id === entry.defaultVariant) ? entry.defaultVariant! : variants[0].id;
  return { variants, defaultId };
}
