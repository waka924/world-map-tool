/**
 * いまの作業場所（localStorage の名前空間）。ストアの保存先を切り替えるための小さな状態（ストアは import しない）。
 *
 * 起動時に URL に ?map=<id> があれば、最初からそのプリセットの保存先で読み込む（ローカルのパレットを一瞬でも読まない）。
 * ただし ID が登録済みかはまだ分からないので、確定するまで書き込みは止めておく（存在しない ID のキーを作らない）。
 */

import { createJSONStorage } from 'zustand/middleware';
import { parseMapParam } from '../lib/preset/presetUrl';
import { createNamespacedStorage, LOCAL_NS, presetNs, type KeyValueStore, type SharedFields } from '../lib/workspace/nsStorage';

function initialNs(): string {
  if (typeof location === 'undefined') return LOCAL_NS;
  const { id } = parseMapParam(location.search);
  return id ? presetNs(id) : LOCAL_NS;
}

let currentNs = initialNs();
let paused = currentNs !== LOCAL_NS;

export const getWorkspaceNs = (): string => currentNs;
export const isWorkspacePaused = (): boolean => paused;

/** 名前空間を差し替える（ストアの読み直しは workspace.ts の switchWorkspace が行う） */
export function setWorkspaceNs(ns: string): void {
  currentNs = ns;
}

export function setWorkspacePaused(v: boolean): void {
  paused = v;
}

/** localStorage（プライベートモードなどで使えなければ null） */
export function safeLocalStorage(): KeyValueStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** persist に渡す、いまの名前空間へ読み書きする storage */
export function workspaceStorage<S>(shared?: SharedFields) {
  return createJSONStorage<S>(() => createNamespacedStorage(safeLocalStorage, getWorkspaceNs, { shared, isPaused: isWorkspacePaused }));
}
