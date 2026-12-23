import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePresetEntry, type PresetEntry } from '../lib/preset/manifest';
import { useAppStore } from './appStore';
import { clearDisplayVariants, initDisplayVariants, selectDisplayVariant } from './displayVariantActions';
import { displayBaseKey, useDisplayVariantStore } from './displayVariantStore';

const MANIFEST = 'https://user.github.io/world-map-tool/maps/manifest.json';
const SAT = 'https://user.github.io/world-map-tool/maps/earth/earth_satellite.webp';
const LABELED = 'https://user.github.io/world-map-tool/maps/earth/earth_satellite_labeled.webp';

const earth = parsePresetEntry({
  id: 'earth',
  title: 'Earth',
  measureUrl: 'earth/earth_binary.png',
  displayVariants: [
    { id: 'binary', label: '二値', url: 'earth/earth_binary.png' },
    { id: 'satellite', label: '衛星', url: 'earth/earth_satellite.webp' },
    { id: 'satellite_labeled', label: '衛星+国境', url: 'earth/earth_satellite_labeled.webp' },
  ],
  defaultVariant: 'binary',
}) as PresetEntry;

/** 取得・転送の代わり（呼ばれた URL を記録し、resolve / reject を外から決める） */
function fakeLoader() {
  const calls: string[] = [];
  const pending: { resolve: () => void; reject: (e: Error) => void; progress?: (r: number | null) => void }[] = [];
  const loader = vi.fn((url: string, progress?: (r: number | null) => void) => {
    calls.push(url);
    return new Promise<void>((resolve, reject) => pending.push({ resolve, reject, progress }));
  });
  return { loader, calls, pending };
}

const s = () => useDisplayVariantStore.getState();
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('表示用テクスチャ（表）の切り替え', () => {
  beforeEach(() => clearDisplayVariants());

  it('既定が二値なら衛星写真は取得しない（遅延読み込み）', () => {
    const f = fakeLoader();
    initDisplayVariants(earth, MANIFEST, 'layer-1', f.loader);
    expect(s().selected).toBe('binary');
    expect(s().shown).toBe('binary');
    expect(s().status.satellite.state).toBe('idle');
    expect(f.loader).not.toHaveBeenCalled();
    expect(displayBaseKey(s(), 'layer-1')).toBeNull(); // 測定データの色で描く
  });

  it('衛星を選ぶと、読み込みが終わるまで前の表示のまま進捗を出し、終わったら切り替わる', async () => {
    const f = fakeLoader();
    initDisplayVariants(earth, MANIFEST, 'layer-1', f.loader);
    const p = selectDisplayVariant('satellite', f.loader);
    expect(f.calls).toEqual([SAT]);
    expect(s().selected).toBe('satellite');
    expect(s().shown).toBe('binary');
    expect(s().status.satellite.state).toBe('loading');
    f.pending[0].progress?.(0.4);
    expect(s().status.satellite.ratio).toBe(0.4);
    f.pending[0].resolve();
    await p;
    expect(s().shown).toBe('satellite');
    expect(s().status.satellite.state).toBe('ready');
    expect(displayBaseKey(s(), 'layer-1')).toBe(SAT);
  });

  it('切り替えても計測側のストア（選択・計測・領海・視点・図法）には触れない', async () => {
    const f = fakeLoader();
    initDisplayVariants(earth, MANIFEST, 'layer-1', f.loader);
    const before = useAppStore.getState();
    const p = selectDisplayVariant('satellite_labeled', f.loader);
    f.pending[0].resolve();
    await p;
    await selectDisplayVariant('binary', f.loader);
    expect(useAppStore.getState()).toBe(before);
  });

  it('読み込み済みの候補は 2 回目から進捗を出さずにすぐ切り替わる', async () => {
    const f = fakeLoader();
    initDisplayVariants(earth, MANIFEST, 'layer-1', f.loader);
    const p1 = selectDisplayVariant('satellite', f.loader);
    f.pending[0].resolve();
    await p1;
    await selectDisplayVariant('binary', f.loader);
    expect(s().shown).toBe('binary');
    const p2 = selectDisplayVariant('satellite', f.loader);
    expect(s().status.satellite.state).toBe('ready'); // 「読み込み中」にしない
    f.pending[1].resolve(); // GPU に載っていれば実際の転送処理はすぐ終わる
    await p2;
    expect(s().shown).toBe('satellite');
  });

  it('読み込み中に別の候補を選んだら、あとから終わった読み込みで表示を奪わない', async () => {
    const f = fakeLoader();
    initDisplayVariants(earth, MANIFEST, 'layer-1', f.loader);
    const p1 = selectDisplayVariant('satellite', f.loader);
    const p2 = selectDisplayVariant('satellite_labeled', f.loader);
    expect(f.calls).toEqual([SAT, LABELED]);
    f.pending[1].resolve();
    await p2;
    expect(s().shown).toBe('satellite_labeled');
    f.pending[0].resolve();
    await p1;
    expect(s().shown).toBe('satellite_labeled');
    expect(s().status.satellite.state).toBe('ready');
  });

  it('失敗したら前の表示に戻して通知し、もう一度選ぶと再試行する', async () => {
    const f = fakeLoader();
    initDisplayVariants(earth, MANIFEST, 'layer-1', f.loader);
    const toasts = useAppStore.getState().toasts.length;
    const p = selectDisplayVariant('satellite', f.loader);
    f.pending[0].reject(new Error('HTTP 404'));
    await p;
    expect(s().selected).toBe('binary');
    expect(s().shown).toBe('binary');
    expect(s().status.satellite.state).toBe('error');
    expect(useAppStore.getState().toasts.length).toBe(toasts + 1);
    const again = selectDisplayVariant('satellite', f.loader);
    expect(s().status.satellite.state).toBe('loading');
    f.pending[1].resolve();
    await again;
    expect(s().shown).toBe('satellite');
  });

  it('別の地図を読み込んだら候補は無効（表示用テクスチャを使わない）', async () => {
    const f = fakeLoader();
    initDisplayVariants(earth, MANIFEST, 'layer-1', f.loader);
    const p = selectDisplayVariant('satellite', f.loader);
    f.pending[0].resolve();
    await p;
    expect(displayBaseKey(s(), 'layer-1')).toBe(SAT);
    expect(displayBaseKey(s(), 'layer-2')).toBeNull();
    expect(displayBaseKey(s(), null)).toBeNull();
  });

  it('既定が画像の候補なら、開いた直後から読み込み、終わるまで測定データの色で描く', async () => {
    const f = fakeLoader();
    initDisplayVariants({ ...earth, defaultVariant: 'satellite' }, MANIFEST, 'layer-1', f.loader);
    expect(f.calls).toEqual([SAT]);
    expect(s().shown).toBe('binary');
    expect(s().selected).toBe('satellite');
    f.pending[0].resolve();
    await flush();
    expect(s().shown).toBe('satellite');
  });

  it('候補のないプリセットでは何も持たない', () => {
    initDisplayVariants(parsePresetEntry({ id: 'sample', title: 's', mapUrl: 's.png' })!, MANIFEST, 'layer-1');
    expect(s().variants).toEqual([]);
    expect(displayBaseKey(s(), 'layer-1')).toBeNull();
  });
});
