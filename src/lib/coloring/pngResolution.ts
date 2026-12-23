/**
 * PNG の解像度情報（pHYs = dpi）の引き継ぎ。
 * 書き出す PNG の dpi を元の線画とそろえ、別の印刷解像度の画像として扱われないようにする。
 */

const typeOf = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

/** 元の PNG の pHYs チャンク（長さ・CRC を含む 21 バイト）。なければ null */
export function readPhysChunk(png: Uint8Array): Uint8Array | null {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let at = 8; at + 12 <= png.length;) {
    const len = view.getUint32(at);
    const type = typeOf(png, at + 4);
    if (type === 'IDAT' || type === 'IEND') return null;
    if (type === 'pHYs' && len === 9 && at + 21 <= png.length) return png.slice(at, at + 21);
    at += 12 + len;
  }
  return null;
}

/** IHDR の直後に pHYs を差し込む */
export function withPhysChunk(png: Uint8Array<ArrayBuffer>, phys: Uint8Array | null): Uint8Array<ArrayBuffer> {
  if (!phys) return png;
  const at = 8 + 25; // シグネチャ + IHDR
  const out = new Uint8Array(png.length + phys.length);
  out.set(png.subarray(0, at));
  out.set(phys, at);
  out.set(png.subarray(at), at + phys.length);
  return out;
}
