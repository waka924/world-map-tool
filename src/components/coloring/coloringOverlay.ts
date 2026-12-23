import { contrastText, hexToKey } from '../../lib/color';
import { colorOfSlot, type ColoringState } from '../../store/coloringStore';
import type { ColoringView } from './coloringRenderer';

/** グループのつながりと、色の固定の目印を地図の上に描く */
export function drawColoringOverlay(
  canvas: HTMLCanvasElement,
  view: ColoringView,
  s: Pick<ColoringState, 'seg' | 'edits' | 'prefs' | 'activeGroup'>,
): void {
  const ctx = canvas.getContext('2d')!;
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!s.seg) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const seg = s.seg.data;
  const at = (r: number) => ({
    x: view.ox + (seg.anchorX[r] + 0.5) * view.scale,
    y: view.oy + (seg.anchorY[r] + 0.5) * view.scale,
  });

  // グループ：いちばん広い区画から、ほかの区画へ点線
  const groups = new Map<number, number[]>();
  for (const [r, g] of s.edits.group) groups.set(g, [...(groups.get(g) ?? []), r]);
  for (const [g, list] of groups) {
    const main = list.reduce((a, b) => (seg.area[b] > seg.area[a] ? b : a));
    const m = at(main);
    const path = () => {
      ctx.beginPath();
      for (const r of list) {
        if (r === main) continue;
        const p = at(r);
        ctx.moveTo(m.x, m.y);
        ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    };
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 4;
    path();
    ctx.strokeStyle = '#7c3aed';
    ctx.lineWidth = 1.75;
    ctx.setLineDash([5, 4]);
    path();
    ctx.setLineDash([]);
    for (const r of list) {
      const p = at(r);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r === main ? 8 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = g === s.activeGroup ? '#7c3aed' : '#8b5cf6';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    label(ctx, String(g), m.x, m.y, '#fff');
  }

  // 固定した色：スロットの番号入りの丸
  for (const [r, slot] of s.edits.pin) {
    const p = at(r);
    const hex = colorOfSlot(s.prefs, slot);
    const dx = s.edits.group.has(r) ? 14 : 0;
    ctx.beginPath();
    ctx.arc(p.x + dx, p.y, 9, 0, Math.PI * 2);
    ctx.fillStyle = hex;
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.75;
    ctx.stroke();
    label(ctx, String(slot + 1), p.x + dx, p.y, contrastText(hexToKey(hex) ?? 0));
  }
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
  ctx.fillStyle = color;
  ctx.font = '600 10px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y + 0.5);
}
