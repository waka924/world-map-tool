/**
 * 選択ロック（純関数）。
 *
 * 選択対象は「色（国・管区）」「水塊（連結した海・湖）」「陸塊（国境をまたいだ大陸・島）」のどれか 1 つ。
 * 何かを選択している間（ロック中）は次の操作で選択もハイライトも変わらない：
 *   - 地図で別の対象・同じ対象をクリック（解除もしない）
 *   - 一覧の別の行をクリック
 *   - 一覧の行にマウスを乗せる（ホバーのハイライトを出さない）
 * 解除は明示的な「解除 ×」（clearSelection）だけ。何も選んでいないときだけ、ホバーで地図をハイライトする。
 */

export interface SelectionSlice {
  selectedKey: number | null;
  selectedWaterId: number | null;
  /** 選択中の水塊の目印（ラベリングをやり直して番号が変わっても同じ水塊を選び続ける） */
  selectedWaterSeed: string | null;
  /** 選択中の陸塊（大陸・島）の番号と目印 */
  selectedLandId: number | null;
  selectedLandSeed: string | null;
  hoverRowKey: number | null;
}

export type SelectionTarget = { kind: 'color'; key: number } | { kind: 'water'; id: number } | { kind: 'land'; id: number } | null;

export type SelectRequest =
  { kind: 'color'; key: number } | { kind: 'water'; id: number; seedKey: string } | { kind: 'land'; id: number; seedKey: string };

/** selected: 選択した / same: すでに選択中（何も変えない）/ blocked: ほかを選択中なので切り替えない */
export type SelectOutcome = 'selected' | 'same' | 'blocked';

export const NO_SELECTION: SelectionSlice = {
  selectedKey: null,
  selectedWaterId: null,
  selectedWaterSeed: null,
  selectedLandId: null,
  selectedLandSeed: null,
  hoverRowKey: null,
};

export function selectionTarget(s: SelectionSlice): SelectionTarget {
  if (s.selectedKey !== null) return { kind: 'color', key: s.selectedKey };
  if (s.selectedWaterId !== null) return { kind: 'water', id: s.selectedWaterId };
  if (s.selectedLandId !== null) return { kind: 'land', id: s.selectedLandId };
  return null;
}

export function isSelectionLocked(s: SelectionSlice): boolean {
  return selectionTarget(s) !== null;
}

function isSame(s: SelectionSlice, req: SelectRequest): boolean {
  const t = selectionTarget(s);
  if (!t || t.kind !== req.kind) return false;
  if (req.kind === 'color') return s.selectedKey === req.key;
  if (req.kind === 'water') return s.selectedWaterSeed === req.seedKey || s.selectedWaterId === req.id;
  return s.selectedLandSeed === req.seedKey || s.selectedLandId === req.id;
}

export function decideSelect(s: SelectionSlice, req: SelectRequest): SelectOutcome {
  if (isSame(s, req)) return 'same';
  return isSelectionLocked(s) ? 'blocked' : 'selected';
}

/** 選択の要求を反映した状態（変わらないときは null） */
export function applySelect(s: SelectionSlice, req: SelectRequest): { outcome: SelectOutcome; next: SelectionSlice | null } {
  const outcome = decideSelect(s, req);
  if (outcome !== 'selected') return { outcome, next: null };
  const next: SelectionSlice = { ...NO_SELECTION };
  if (req.kind === 'color') next.selectedKey = req.key;
  else if (req.kind === 'water') {
    next.selectedWaterId = req.id;
    next.selectedWaterSeed = req.seedKey;
  } else {
    next.selectedLandId = req.id;
    next.selectedLandSeed = req.seedKey;
  }
  return { outcome, next };
}

/** 一覧の行ホバー。ロック中はホバーを記録しない（選択中のハイライトを上書きしない） */
export function applyHover(s: SelectionSlice, key: number | null): SelectionSlice {
  const hoverRowKey = isSelectionLocked(s) ? null : key;
  return hoverRowKey === s.hoverRowKey ? s : { ...s, hoverRowKey };
}

/** 地図でハイライトする対象：選択中ならそれ、何も選んでいなければホバー中の行の色 */
export function highlightTarget(s: SelectionSlice): SelectionTarget {
  const sel = selectionTarget(s);
  if (sel) return sel;
  return s.hoverRowKey !== null ? { kind: 'color', key: s.hoverRowKey } : null;
}

/** ハイライトする色（LUT のフラグで示す）。水塊・陸塊を選択中なら null（マスクで塗る） */
export function highlightColorKey(s: SelectionSlice): number | null {
  const t = highlightTarget(s);
  return t?.kind === 'color' ? t.key : null;
}
