import { describe, expect, it } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { createJSONStorage, persist } from 'zustand/middleware';
import { createNamespacedStorage, hasNsData, LOCAL_NS, memoryStore, nsKey, presetNs } from './nsStorage';
import { APP_SHARED_FIELDS } from './sharedPrefs';

const KEY = 'fictional-map-tool:v1';

describe('名前空間ごとのキー', () => {
  it('ローカルはこれまでと同じキー、プリセットは @preset:<id> 付き', () => {
    expect(nsKey(KEY, LOCAL_NS)).toBe(KEY);
    expect(nsKey(KEY, presetNs('sample'))).toBe(`${KEY}@preset:sample`);
    expect(nsKey(KEY, presetNs('a'))).not.toBe(nsKey(KEY, presetNs('b')));
  });
});

describe('名前空間つきの保存（ローカルとプリセットが干渉しない）', () => {
  const localValue = JSON.stringify({
    state: { palette: { '#112233': { name: 'ローカルの国' } }, settings: { theme: 'light', radiusKm: 3000, highlightColor: '#ff00ff' } },
    version: 2,
  });

  it('プリセットに書いてもローカルのパレット・計測は変わらない（表示の好みだけは共有）', () => {
    const kv = memoryStore({ [KEY]: localValue });
    let ns = presetNs('sample');
    const st = createNamespacedStorage(
      () => kv,
      () => ns,
      { shared: APP_SHARED_FIELDS },
    );

    // 保存がないプリセットを読むと、表示の好み（惑星半径を除く settings）だけがローカルから来る
    const first = JSON.parse(st.getItem(KEY)!);
    expect(first.state.palette).toBeUndefined();
    expect(first.state.settings).toEqual({ theme: 'light', highlightColor: '#ff00ff' });

    st.setItem(
      KEY,
      JSON.stringify({
        state: {
          palette: { '#AABBCC': { name: 'プリセットの国' } },
          measurements: [{ id: 'm1' }],
          settings: { theme: 'dark', radiusKm: 6371 },
        },
        version: 2,
      }),
    );
    const local = JSON.parse(kv.getItem(KEY)!);
    expect(local.state.palette).toEqual({ '#112233': { name: 'ローカルの国' } });
    expect(local.state.measurements).toBeUndefined();
    // テーマはローカルにも反映、惑星半径はローカルのまま
    expect(local.state.settings).toEqual({ theme: 'dark', radiusKm: 3000, highlightColor: '#ff00ff' });
    expect(local.version).toBe(2);

    const preset = JSON.parse(kv.getItem(`${KEY}@preset:sample`)!);
    expect(preset.state.palette).toEqual({ '#AABBCC': { name: 'プリセットの国' } });
    expect(preset.state.settings.radiusKm).toBe(6371);

    // ローカルに戻ると、ローカルのキーをそのまま読む
    ns = LOCAL_NS;
    expect(JSON.parse(st.getItem(KEY)!).state.palette).toEqual({ '#112233': { name: 'ローカルの国' } });
  });

  it('ローカルに書いてもプリセットの保存データは変わらない', () => {
    const presetValue = JSON.stringify({ state: { palette: { '#AABBCC': { name: 'P' } } }, version: 2 });
    const kv = memoryStore({ [`${KEY}@preset:sample`]: presetValue });
    const st = createNamespacedStorage(
      () => kv,
      () => LOCAL_NS,
      { shared: APP_SHARED_FIELDS },
    );
    st.setItem(KEY, JSON.stringify({ state: { palette: { '#000001': { name: 'L' } }, settings: { theme: 'dark' } }, version: 2 }));
    expect(kv.getItem(`${KEY}@preset:sample`)).toBe(presetValue);
    st.removeItem(KEY);
    expect(kv.getItem(KEY)).toBeNull();
    expect(kv.getItem(`${KEY}@preset:sample`)).toBe(presetValue);
  });

  it('プリセット同士も別々で、消すのはその名前空間だけ', () => {
    const kv = memoryStore();
    let ns = presetNs('a');
    const st = createNamespacedStorage(
      () => kv,
      () => ns,
    );
    st.setItem('k', '{"state":{"v":"a"}}');
    ns = presetNs('b');
    expect(st.getItem('k')).toBeNull();
    st.setItem('k', '{"state":{"v":"b"}}');
    st.removeItem('k');
    expect(kv.dump()).toEqual({ 'k@preset:a': '{"state":{"v":"a"}}' });
    expect(hasNsData(kv, 'k', presetNs('a'))).toBe(true);
    expect(hasNsData(kv, 'k', presetNs('b'))).toBe(false);
    expect(hasNsData(null, 'k', presetNs('a'))).toBe(false);
  });

  it('一時停止中は書き込まない・localStorage が使えなければ何もしない', () => {
    const kv = memoryStore();
    let paused = true;
    const st = createNamespacedStorage(
      () => kv,
      () => presetNs('x'),
      { isPaused: () => paused },
    );
    st.setItem('k', '{"state":{}}');
    expect(kv.dump()).toEqual({});
    paused = false;
    st.setItem('k', '{"state":{}}');
    expect(Object.keys(kv.dump())).toEqual(['k@preset:x']);
    const none = createNamespacedStorage(
      () => null,
      () => LOCAL_NS,
    );
    expect(none.getItem('k')).toBeNull();
    expect(() => none.setItem('k', '{}')).not.toThrow();
  });

  it('壊れた保存データがあっても読み書きできる', () => {
    const kv = memoryStore({ [KEY]: '{not json' });
    const st = createNamespacedStorage(
      () => kv,
      () => presetNs('s'),
      { shared: APP_SHARED_FIELDS },
    );
    expect(st.getItem(KEY)).toBeNull();
    st.setItem(KEY, JSON.stringify({ state: { settings: { theme: 'dark' } }, version: 2 }));
    expect(JSON.parse(kv.getItem(KEY)!).state.settings).toEqual({ theme: 'dark' });
  });
});

describe('zustand の persist と組み合わせた切り替え', () => {
  interface S {
    palette: Record<string, string>;
    settings: { theme: string; radiusKm: number };
  }
  const DEFAULTS: Pick<S, 'palette' | 'settings'> = { palette: {}, settings: { theme: 'system', radiusKm: 6371 } };

  it('ローカル → プリセット → ローカルと切り替えても、それぞれの内容が保たれる', async () => {
    const kv = memoryStore();
    let ns = LOCAL_NS;
    let paused = false;
    const storage = createJSONStorage<Pick<S, 'palette' | 'settings'>>(() =>
      createNamespacedStorage(
        () => kv,
        () => ns,
        { shared: APP_SHARED_FIELDS, isPaused: () => paused },
      ),
    );
    const store = createStore<S>()(
      persist(() => ({ ...DEFAULTS }), {
        name: KEY,
        storage,
        merge: (p, cur) => ({
          ...cur,
          ...DEFAULTS,
          ...(p as Partial<S>),
          settings: { ...DEFAULTS.settings, ...(p as Partial<S> | undefined)?.settings },
        }),
      }),
    );
    const switchTo = async (next: string) => {
      paused = true;
      ns = next;
      store.setState({ palette: {}, settings: { ...store.getState().settings, radiusKm: 6371 } });
      await store.persist.rehydrate();
      paused = false;
    };

    store.setState({ palette: { '#111111': 'ローカルA' }, settings: { theme: 'dark', radiusKm: 1000 } });
    await switchTo(presetNs('sample'));
    // プリセットは空のパレット・既定の半径から始まり、テーマは引き継ぐ
    expect(store.getState().palette).toEqual({});
    expect(store.getState().settings).toEqual({ theme: 'dark', radiusKm: 6371 });
    store.setState({ palette: { '#222222': 'プリセットB' }, settings: { theme: 'light', radiusKm: 6371 } });

    await switchTo(LOCAL_NS);
    expect(store.getState().palette).toEqual({ '#111111': 'ローカルA' });
    expect(store.getState().settings).toEqual({ theme: 'light', radiusKm: 1000 });

    await switchTo(presetNs('sample'));
    expect(store.getState().palette).toEqual({ '#222222': 'プリセットB' });
    expect(Object.keys(kv.dump()).sort()).toEqual([KEY, `${KEY}@preset:sample`]);
  });
});
