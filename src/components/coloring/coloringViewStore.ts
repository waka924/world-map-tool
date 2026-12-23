import { create } from 'zustand';
import type { ColoringView } from './coloringRenderer';

interface ColoringViewState {
  view: ColoringView;
  /** この view を合わせた画像（モードを切り替えて戻ったとき、見ていた位置を保つため） */
  imageKey: ImageBitmap | null;
  /** 増やすと全体表示にする */
  fitRequest: number;
}

export const useColoringView = create<ColoringViewState>()(() => ({ view: { scale: 1, ox: 0, oy: 0 }, imageKey: null, fitRequest: 0 }));

export const requestColoringFit = () => useColoringView.setState((s) => ({ fitRequest: s.fitRequest + 1 }));
