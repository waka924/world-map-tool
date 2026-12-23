import { makeRng } from './colorize';
import type { Rgba } from './lineMask';

/**
 * お試し用の架空の白地図（透過背景＋アンチエイリアスの黒い線画）を作る。
 * 1 つの島を sites 個の区画に分け、湖 1 つと離島 3 つを付ける。
 */
export function sampleBlankMap(width = 1800, height = 1300, sites = 48, seed = 7): Rgba {
  const W = width;
  const H = height;
  const S = Math.min(W, H);
  const rng = makeRng(seed);
  // 輪郭をゆがめる波（周期の違う正弦波の重ね合わせ）
  const waves = Array.from({ length: 10 }, (_, i) => {
    const f = ((2 + i * 1.3) * 2 * Math.PI) / S;
    const t = rng() * 2 * Math.PI;
    return { x: f * Math.cos(t), y: f * Math.sin(t), p: rng() * 6.28, a: (0.055 * S) / (1 + i * 0.75) };
  });
  const warp = (x: number, y: number, flip: number) => {
    let s = 0;
    for (const w of waves) s += w.a * Math.sin(w.x * x * flip + w.y * y + w.p * flip);
    return s;
  };
  const cx = W * 0.47;
  const cy = H * 0.5;
  const rx = W * 0.36;
  const ry = H * 0.37;
  const pts: { x: number; y: number }[] = [];
  // 区画の中心：いちばん離れた候補を選んでいき、極端に小さな区画を作らない
  while (pts.length < sites) {
    let best = { x: cx, y: cy };
    let far = -1;
    for (let t = 0; t < 12; t++) {
      const a = rng() * 2 * Math.PI;
      const r = Math.sqrt(rng()) * 0.95;
      const c = { x: cx + rx * r * Math.cos(a), y: cy + ry * r * Math.sin(a) };
      const d = Math.min(Infinity, ...pts.map((p) => (p.x - c.x) ** 2 + (p.y - c.y) ** 2));
      if (d > far) {
        far = d;
        best = c;
      }
    }
    pts.push(best);
  }
  const isles = [
    { x: W * 0.9, y: H * 0.2, r: S * 0.035 },
    { x: W * 0.92, y: H * 0.34, r: S * 0.022 },
    { x: W * 0.88, y: H * 0.8, r: S * 0.04 },
  ];
  const lake = { x: cx + rx * 0.2, y: cy - ry * 0.15, r: S * 0.055 };
  const label = new Uint16Array(W * H);
  for (let y = 0, i = 0; y < H; y++)
    for (let x = 0; x < W; x++, i++) {
      const X = x + warp(x, y, 1);
      const Y = y + warp(y, x, -1);
      const e = ((X - cx) / rx) ** 2 + ((Y - cy) / ry) ** 2;
      if (e >= 1) {
        const x2 = x + (X - x) * 0.15;
        const y2 = y + (Y - y) * 0.15;
        isles.forEach((s, k) => {
          if ((x2 - s.x) ** 2 + (y2 - s.y) ** 2 < s.r * s.r) label[i] = sites + 2 + k;
        });
        continue;
      }
      if ((x + (X - x) * 0.3 - lake.x) ** 2 + (y + (Y - y) * 0.3 - lake.y) ** 2 < lake.r ** 2) {
        label[i] = sites + 1;
        continue;
      }
      const u = x + (X - x) * 0.45;
      const v = y + (Y - y) * 0.45;
      let d = Infinity;
      for (let k = 0; k < sites; k++) {
        const q = (pts[k].x - u) ** 2 + (pts[k].y - v) ** 2;
        if (q < d) {
          d = q;
          label[i] = k + 1;
        }
      }
    }
  // 区画の境目に沿って、ペンの太さの円を置いていく
  const data = new Uint8Array(W * H * 4);
  const pen = Math.max(1.1, S / 700);
  const R = Math.ceil(pen + 1);
  const stamp = (bx: number, by: number) => {
    for (let y = Math.max(0, Math.floor(by - R)); y <= Math.min(H - 1, by + R); y++)
      for (let x = Math.max(0, Math.floor(bx - R)); x <= Math.min(W - 1, bx + R); x++) {
        const a = Math.round(255 * Math.min(1, pen + 0.5 - Math.hypot(x - bx, y - by)));
        const o = (y * W + x) * 4 + 3;
        if (a > data[o]) data[o] = a;
      }
  };
  for (let y = 0, i = 0; y < H; y++)
    for (let x = 0; x < W; x++, i++) {
      if (x + 1 < W && label[i] !== label[i + 1]) stamp(x + 0.5, y);
      if (y + 1 < H && label[i] !== label[i + W]) stamp(x, y + 0.5);
    }
  return { width: W, height: H, data };
}
