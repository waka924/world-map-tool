/**
 * メインの保存データ（fictional-map-tool:v1）のうち、名前空間（ローカル・各プリセット）をまたいで共有する「表示の好み」。
 *
 * - 共有する：テーマ・ハイライト色・グリッド・ドット表示などの settings（惑星半径を除く）、図法ビューの表示オプション、
 *   書き出しの設定、海岸線・境界の表示の切り替え
 * - マップごと：パレット・計測・惑星半径・図法の中心・海岸線の簡略化の幅・水域名・海域区分名・岸線記録
 *
 * index.html のテーマ先読みはローカルのキーを読むので、プリセットを開いている間もテーマが一致する。
 */

import type { PlainState, SharedFields } from './nsStorage';

const SHARED_KEYS = ['projOptions', 'exportOptions', 'coastView'] as const;
/** settings のうちマップごとに持つ項目 */
const PER_MAP_SETTINGS = ['radiusKm'] as const;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export const APP_SHARED_FIELDS: SharedFields = {
  pick(state) {
    const out: PlainState = {};
    if (isObj(state.settings)) {
      const s = { ...state.settings };
      for (const k of PER_MAP_SETTINGS) delete s[k];
      out.settings = s;
    }
    for (const k of SHARED_KEYS) if (k in state) out[k] = state[k];
    return out;
  },
  apply(state, shared) {
    const out: PlainState = { ...state };
    for (const k of SHARED_KEYS) if (k in shared) out[k] = shared[k];
    if (isObj(shared.settings)) out.settings = { ...(isObj(state.settings) ? state.settings : {}), ...shared.settings };
    return out;
  },
};
