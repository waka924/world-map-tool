import { create } from 'zustand';
import type { PresetEntry } from '../lib/preset/manifest';

/** 登録済みマップ（プリセット）の一覧と、いま開いているプリセット（保存しない） */
interface PresetState {
  manifestStatus: 'idle' | 'loading' | 'ready' | 'error';
  manifestError: string | null;
  /** manifest.json の絶対 URL（各ファイルのパスはここからの相対） */
  manifestHref: string | null;
  maps: PresetEntry[];
  /** いま開いているプリセット（ローカル作業中は null） */
  current: PresetEntry | null;
  /** 読み込み中のプリセット ID */
  loadingId: string | null;
  /** 起動時の ?map= の処理中（初期画面を一瞬出さない） */
  booting: boolean;
}

const hasMapParam = () => typeof location !== 'undefined' && new URLSearchParams(location.search).has('map');

export const usePresetStore = create<PresetState>()(() => ({
  manifestStatus: 'idle',
  manifestError: null,
  manifestHref: null,
  maps: [],
  current: null,
  loadingId: null,
  booting: hasMapParam(),
}));
