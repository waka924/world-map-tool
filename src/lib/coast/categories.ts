/** 境界の種別の表示名・説明・地図の色 */

import type { BoundaryCategory } from './boundary';

export const CATEGORY_LABELS: Record<BoundaryCategory, string> = {
  coast: '海岸線',
  lake: '湖岸線',
  border: '国境',
  other: 'その他',
};

export const CATEGORY_HINTS: Record<BoundaryCategory, string> = {
  coast: '「海」に分類した水域との境界',
  lake: '「湖」に分類した水域（湖・内水面）との境界',
  border: 'ほかの領土の色との境界',
  other: '「その他除外」の色・透過（未塗り）との境界',
};

export const CATEGORY_COLORS: Record<BoundaryCategory, string> = {
  coast: '#22D3EE',
  lake: '#34D399',
  border: '#FB923C',
  other: '#94A3B8',
};
