/**
 * 表示用テクスチャ（衛星写真など）の取得と GPU への転送。
 *
 * - 取得した画像は圧縮されたまま（WebP のバイト列）メモリに残し、2 回目以降はダウンロードしない。
 * - デコードは createImageBitmap（ブラウザがメインスレッドの外で行う）。画素は ImageBitmap のまま GPU に渡し、
 *   UI スレッドで RGBA 配列は作らない。転送したら ImageBitmap はすぐ閉じる。
 * - GPU のテクスチャは MapRenderer が key（画像の URL）ごとに持つ。コンテキストの復帰や描画の作り直しで失われたら、
 *   取得済みのバイト列から載せ直す（syncDisplayTextures）。
 */

import { fetchWithProgress, progressRatio } from '../../lib/preset/fetchProgress';
import { layerRenderer } from './layerUpload';

/** 画像の URL と、取得の進捗（0〜1、総量が分からなければ null）の通知先 */
export type BaseImageLoader = (url: string, onProgress?: (ratio: number | null) => void) => Promise<void>;

/** 取得済みの画像（圧縮されたまま） */
const blobs = new Map<string, Blob>();
/** ダウンロード中（同じ URL を同時に 2 回取らない） */
const downloading = new Map<string, { promise: Promise<Blob>; listeners: Set<(r: number | null) => void> }>();
/** GPU へ転送中 */
const uploading = new Map<string, Promise<void>>();

export function isBaseImageDownloaded(url: string): boolean {
  return blobs.has(url);
}

export function isBaseImageUploading(url: string): boolean {
  return uploading.has(url);
}

function download(url: string, onProgress?: (ratio: number | null) => void): Promise<Blob> {
  const done = blobs.get(url);
  if (done) return Promise.resolve(done);
  let d = downloading.get(url);
  if (!d) {
    const listeners = new Set<(r: number | null) => void>();
    const promise = fetchWithProgress(url, (p) => {
      const r = progressRatio(p);
      for (const f of listeners) f(r);
    })
      .then((blob) => {
        if (!/^image\//.test(blob.type) && blob.type !== '') throw new Error(`画像ではないファイルが返されました（${blob.type}）: ${url}`);
        blobs.set(url, blob);
        return blob;
      })
      .finally(() => downloading.delete(url));
    d = { promise, listeners };
    downloading.set(url, d);
  }
  if (onProgress) d.listeners.add(onProgress);
  return d.promise;
}

/** 画像をデコードする。GPU の上限を超える画像は、縦横比を保って上限まで縮める */
async function decode(blob: Blob, maxSize: number): Promise<ImageBitmap> {
  const opts: ImageBitmapOptions = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
  const bmp = await createImageBitmap(blob, opts);
  if (bmp.width <= maxSize && bmp.height <= maxSize) return bmp;
  const k = maxSize / Math.max(bmp.width, bmp.height);
  try {
    return await createImageBitmap(bmp, {
      ...opts,
      resizeWidth: Math.max(1, Math.floor(bmp.width * k)),
      resizeHeight: Math.max(1, Math.floor(bmp.height * k)),
      resizeQuality: 'high',
    });
  } finally {
    bmp.close();
  }
}

/**
 * 表示用テクスチャを GPU に載せる（取得済みならダウンロードせず、載っていれば何もしない）。
 * 描画の準備ができていなければ例外。
 */
export const ensureBaseImage: BaseImageLoader = async (url, onProgress) => {
  const r = layerRenderer();
  if (!r || r.isLost) throw new Error('地図の描画（WebGL2）が使えないため、表示を切り替えられません。');
  if (r.hasBaseImage(url)) return;
  let p = uploading.get(url);
  if (!p) {
    p = (async () => {
      const blob = await download(url, onProgress);
      const bmp = await decode(blob, r.maxTextureSize);
      try {
        // 待っている間に描画が作り直された・失われたら、次の描画で載せ直す（syncDisplayTextures）
        if (layerRenderer() !== r || r.isLost) return;
        r.setBaseImage(url, bmp);
      } finally {
        bmp.close();
      }
    })().finally(() => uploading.delete(url));
    uploading.set(url, p);
  } else if (onProgress) {
    downloading.get(url)?.listeners.add(onProgress);
  }
  await p;
};

/** テスト用：取得済みの画像を忘れる */
export function clearBaseImageCache(): void {
  blobs.clear();
}
