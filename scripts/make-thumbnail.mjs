// プリセット用のサムネイル（初期画面のカード画像）を作る。
//   node scripts/make-thumbnail.mjs <入力.png> <出力.png> [横幅px=800]
// 正距円筒図法の地図 PNG を面積平均で縮小し、不透明の RGB PNG として書き出す。
// 透明部分は暗い背景色で塗る（カードの背景に合わせる）。
import { readFileSync, writeFileSync } from 'node:fs';
import { decode, encode } from 'fast-png';

const [input, output, widthArg] = process.argv.slice(2);
if (!input || !output) {
  console.error('使い方: node scripts/make-thumbnail.mjs <入力.png> <出力.png> [横幅px=800]');
  process.exit(1);
}
const outW = Math.max(16, Math.round(Number(widthArg ?? 800)));
const BG = [15, 23, 42]; // slate-900

const src = decode(readFileSync(input));
const { width: w, height: h, channels, depth, palette } = src;
if (depth !== 8 && !palette) throw new Error(`8bit の PNG のみ対応しています（depth=${depth}）`);
const outH = Math.max(8, Math.round((outW * h) / w));

// 1 ピクセル読み出し（RGBA）
function px(i, out) {
  const d = src.data;
  if (palette) {
    const p = palette[d[i]];
    out[0] = p[0];
    out[1] = p[1];
    out[2] = p[2];
    out[3] = p.length > 3 ? p[3] : 255;
  } else if (channels >= 3) {
    const o = i * channels;
    out[0] = d[o];
    out[1] = d[o + 1];
    out[2] = d[o + 2];
    out[3] = channels === 4 ? d[o + 3] : 255;
  } else {
    const o = i * channels;
    out[0] = out[1] = out[2] = d[o];
    out[3] = channels === 2 ? d[o + 1] : 255;
  }
}

// 行ごとに出力画素へ積み上げる（入力全体を一度だけ走査）
const acc = new Float64Array(outW * outH * 4); // r,g,b（α乗算済み）,α
const cnt = new Float64Array(outW * outH);
const colOf = new Int32Array(w);
for (let x = 0; x < w; x++) colOf[x] = Math.min(outW - 1, Math.floor((x * outW) / w));
const c = [0, 0, 0, 0];
for (let y = 0; y < h; y++) {
  const oy = Math.min(outH - 1, Math.floor((y * outH) / h));
  const rowBase = oy * outW;
  for (let x = 0; x < w; x++) {
    px(y * w + x, c);
    const o = rowBase + colOf[x];
    const a = c[3] / 255;
    acc[o * 4] += c[0] * a;
    acc[o * 4 + 1] += c[1] * a;
    acc[o * 4 + 2] += c[2] * a;
    acc[o * 4 + 3] += a;
    cnt[o] += 1;
  }
}

const out = new Uint8Array(outW * outH * 3);
for (let i = 0; i < outW * outH; i++) {
  const a = acc[i * 4 + 3] / cnt[i];
  for (let k = 0; k < 3; k++) {
    const fg = acc[i * 4 + 3] > 0 ? acc[i * 4 + k] / acc[i * 4 + 3] : 0;
    out[i * 3 + k] = Math.round(fg * a + BG[k] * (1 - a));
  }
}
writeFileSync(output, encode({ width: outW, height: outH, data: out, channels: 3, depth: 8 }));
console.log(`${input} (${w}×${h}) → ${output} (${outW}×${outH})`);
