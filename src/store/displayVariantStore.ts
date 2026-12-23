import { create } from 'zustand';
import type { ResolvedDisplayVariant } from '../lib/preset/displayVariants';

/**
 * 表示用テクスチャ（表）の候補と、いま画面に出している候補（保存しない）。
 * 測定用データ（裏）とは独立していて、切り替えても選択・計測・領海・視点・図法には触れない。
 */

export type VariantLoadState = 'idle' | 'loading' | 'ready' | 'error';

export interface VariantStatus {
  state: VariantLoadState;
  /** ダウンロードの進捗（0〜1。分からなければ null） */
  ratio: number | null;
  error?: string;
}

export interface DisplayVariantState {
  /** この ID の計測対象を描くときだけ候補を使う（ほかの地図を読み込んだら無効になる） */
  targetId: string | null;
  presetId: string | null;
  variants: ResolvedDisplayVariant[];
  /** 選んだ候補 */
  selected: string | null;
  /** 画面に出している候補（読み込みが終わるまでは前の候補のまま） */
  shown: string | null;
  status: Record<string, VariantStatus>;
}

export const EMPTY_DISPLAY_VARIANTS: DisplayVariantState = {
  targetId: null,
  presetId: null,
  variants: [],
  selected: null,
  shown: null,
  status: {},
};

export const useDisplayVariantStore = create<DisplayVariantState>()(() => ({ ...EMPTY_DISPLAY_VARIANTS }));

/** いまの計測対象（targetId）に対して候補が有効か */
export function variantsActive(s: Pick<DisplayVariantState, 'targetId' | 'variants'>, targetId: string | null | undefined): boolean {
  return !!targetId && s.targetId === targetId && s.variants.length > 0;
}

/**
 * 画面と書き出しで、計測対象の色の代わりに描く表示用テクスチャの key（画像の URL）。
 * 測定データをそのまま描くとき（候補なし・二値など）は null。
 */
export function displayBaseKey(
  s: Pick<DisplayVariantState, 'targetId' | 'variants' | 'shown'>,
  targetId: string | null | undefined,
): string | null {
  if (!variantsActive(s, targetId)) return null;
  const v = s.variants.find((x) => x.id === s.shown);
  return v && v.kind === 'image' ? v.url : null;
}
