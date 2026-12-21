import { AfterViewInit, Directive, ElementRef, OnDestroy, inject } from '@angular/core';

import { ownSegment } from './close-up';
import { Palette } from './colors';
import { GtGuide } from './gt';
import { STRIDE, axleLabel } from './models';
import { Viewport } from './viewport';

/** Base for the 2D canvas views: HiDPI sizing that follows the host element, draw scheduling. */
@Directive()
export abstract class CanvasView implements AfterViewInit, OnDestroy {
  protected readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected canvas!: HTMLCanvasElement;
  protected ctx: CanvasRenderingContext2D | null = null;
  protected width = 0;
  protected height = 0;
  protected dpr = 1;
  private raf = 0;
  private observer?: ResizeObserver;

  ngAfterViewInit(): void {
    this.canvas = this.host.nativeElement.querySelector('canvas')!;
    this.ctx = this.canvas.getContext('2d');
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.host.nativeElement);
    this.resize();
  }

  ngOnDestroy(): void {
    this.observer?.disconnect();
    cancelAnimationFrame(this.raf);
  }

  requestDraw(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (this.ctx && this.width > 0 && this.height > 0) this.draw(this.ctx);
    });
  }

  protected abstract draw(ctx: CanvasRenderingContext2D): void;

  protected onResize(): void {}

  protected local(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  /** Start drawing in CSS pixels. */
  protected begin(ctx: CanvasRenderingContext2D, background: string): void {
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, this.width, this.height);
  }

  private resize(): void {
    const rect = this.host.nativeElement.getBoundingClientRect();
    this.width = Math.max(0, Math.floor(rect.width));
    this.height = Math.max(0, Math.floor(rect.height));
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.onResize();
    this.requestDraw();
  }
}

/** Grid step (m) so that lines are at least minPx apart. */
export function gridStep(scale: number, minPx = 60): number {
  for (const s of [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20]) if (s * scale >= minPx) return s;
  return 50;
}

/** Point square size (CSS px) of the side-view projections at this zoom; `multiplier` from the settings. */
export function pointPx(scale: number, multiplier: number): number {
  return Math.max(1.5, Math.min(3.5, scale * 0.02)) * multiplier;
}

/** Vertical grid lines with their y labels and the ground line, for the side-view projections. */
export function drawSideGrid(ctx: CanvasRenderingContext2D, vp: Viewport, width: number, height: number, pal: Palette): void {
  const step = gridStep(vp.scale);
  const [u0] = vp.toWorld(0, 0);
  const [u1] = vp.toWorld(width, 0);
  ctx.strokeStyle = pal.grid;
  ctx.fillStyle = pal.gridLabel;
  ctx.font = '12px ui-monospace, monospace';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let u = Math.ceil(u0 / step) * step; u <= u1; u += step) {
    const [sx] = vp.toScreen(u, 0);
    ctx.moveTo(Math.round(sx) + 0.5, 0);
    ctx.lineTo(Math.round(sx) + 0.5, height);
    ctx.fillText(`${+u.toFixed(2)}`, sx + 3, height - 22);
  }
  ctx.stroke();
  const [, gy] = vp.toScreen(0, 0);
  ctx.strokeStyle = pal.ground;
  ctx.beginPath();
  ctx.moveTo(0, gy);
  ctx.lineTo(width, gy);
  ctx.stroke();
}

/**
 * Circles of the second set of proposals (the selected-frames prelabel), clearly visible on dense
 * points: a thick long-dashed stroke on a halo in the background colour, and a centre ×. `labels`:
 * SF1… front to back, below each circle (the GT guide labels are above).
 */
export function drawProposals(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  axles: readonly { y: number; z: number; radius: number }[],
  color: string,
  halo: string,
  labels: boolean,
): void {
  const cross = (sx: number, sy: number) => {
    ctx.moveTo(sx - 4, sy - 4);
    ctx.lineTo(sx + 4, sy + 4);
    ctx.moveTo(sx + 4, sy - 4);
    ctx.lineTo(sx - 4, sy + 4);
  };
  ctx.save();
  ctx.font = 'bold 12px ui-monospace, monospace';
  [...axles].sort((a, b) => b.y - a.y).forEach((a, i) => {
    const [sx, sy] = vp.toScreen(a.y, a.z);
    const sr = a.radius * vp.scale;
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    cross(sx, sy);
    ctx.setLineDash([]);
    ctx.globalAlpha = 0.7;
    ctx.strokeStyle = halo;
    ctx.lineWidth = 4.5;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    cross(sx, sy);
    ctx.stroke();
    ctx.setLineDash([10, 5]);
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.stroke();
    if (labels) {
      const text = `SF${i + 1}`;
      ctx.lineWidth = 3;
      ctx.strokeStyle = halo;
      ctx.strokeText(text, sx + 3, sy + sr + 14);
      ctx.fillStyle = color;
      ctx.fillText(text, sx + 3, sy + sr + 14);
    }
  });
  ctx.restore();
}

/** The prelabel axles as thin dashed circles (no labels). */
export function drawPrelabel(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  axles: readonly { y: number; z: number; radius: number }[],
  color: string,
  dash: number[] = [6, 5],
): void {
  ctx.save();
  ctx.setLineDash(dash);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  for (const p of axles) {
    circlePath(ctx, vp, p.y, p.z, p.radius);
    ctx.stroke();
  }
  ctx.restore();
}

/** An axle as the drawings need it. */
interface Wheel {
  type: string;
  y: number;
  z: number;
  radius: number;
  uncertain_axle?: boolean;
  uncertain_lift?: boolean;
}

/** Begin the path of a circle at world (y, z) with radius r; its screen centre and radius. */
function circlePath(ctx: CanvasRenderingContext2D, vp: Viewport, y: number, z: number, r: number): [number, number, number] {
  const [sx, sy] = vp.toScreen(y, z);
  const sr = r * vp.scale;
  ctx.beginPath();
  ctx.arc(sx, sy, sr, 0, Math.PI * 2);
  return [sx, sy, sr];
}

/**
 * The points (y against z) as squares of `size` CSS px, group by group in the given order (each group:
 * a colour and the indices of its points). Points off the canvas are skipped.
 */
export function drawPoints(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  data: Float32Array,
  groups: Iterable<readonly [string, readonly number[]]>,
  size: number,
  width: number,
  height: number,
): void {
  const half = size / 2;
  for (const [color, list] of groups) {
    ctx.fillStyle = color;
    for (const i of list) {
      const [sx, sy] = vp.toScreen(data[i * STRIDE + 1], data[i * STRIDE + 2]);
      if (sx < -4 || sy < -4 || sx > width + 4 || sy > height + 4) continue;
      ctx.fillRect(sx - half, sy - half, size, size);
    }
  }
}

/** The GT axles as dashed circles with a line down to the ground, labeled GT1… above. */
export function drawGtGuide(ctx: CanvasRenderingContext2D, vp: Viewport, guide: GtGuide | null, color: string): void {
  if (!guide) return;
  ctx.save();
  ctx.setLineDash([2, 4]);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.2;
  ctx.font = '12px ui-monospace, monospace';
  const [, gy] = vp.toScreen(0, 0);
  guide.positions.forEach((y, i) => {
    const [sx, sy, sr] = circlePath(ctx, vp, y, guide.z, guide.radius);
    ctx.globalAlpha = 0.7;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(sx, gy);
    ctx.lineTo(sx, sy - sr - 18);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillText(`GT${i + 1}`, sx + 3, sy - sr - 8);
  });
  ctx.restore();
}

/**
 * The label axles of the side view (sorted front to back, numbered 1… below each circle, `?` for
 * the uncertainty marks, see axleLabel), with a centre cross; lift axles dashed (not by colour alone).
 * `selected`: the index of the one highlighted.
 */
export function drawAxles(ctx: CanvasRenderingContext2D, vp: Viewport, sorted: readonly Wheel[], pal: Palette, selected = -1): void {
  ctx.font = 'bold 12px ui-monospace, monospace';
  sorted.forEach((a, i) => {
    const color = a.type === 'axle' ? pal.axle : pal.liftAxle;
    const isSel = i === selected;
    const [sx, sy, sr] = circlePath(ctx, vp, a.y, a.z, a.radius);
    if (isSel) {
      ctx.fillStyle = color + '22';
      ctx.fill();
    }
    ctx.strokeStyle = isSel ? pal.selected : color;
    ctx.lineWidth = isSel ? 2.5 : 1.8;
    ctx.setLineDash(a.type === 'lift_axle' ? [8, 4] : []);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(sx - 5, sy);
    ctx.lineTo(sx + 5, sy);
    ctx.moveTo(sx, sy - 5);
    ctx.lineTo(sx, sy + 5);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fillText(axleLabel(a, i + 1), sx - 4, sy + sr + 15);
  });
}

/**
 * Close-ups: veil the parts of the vehicle that belong to the neighbours of axle `i` of `ys` (front
 * first), with a dashed line where they start.
 */
export function drawVeil(
  ctx: CanvasRenderingContext2D, vp: Viewport, ys: readonly number[], i: number, pal: Palette, width: number, height: number,
): void {
  if (i < 0) return;
  const [lo, hi] = ownSegment(ys, i);
  const left = Math.max(0, Math.min(width, vp.toScreen(lo, 0)[0]));
  const right = Math.max(0, Math.min(width, vp.toScreen(hi, 0)[0]));
  ctx.save();
  ctx.globalAlpha = 0.6;
  ctx.fillStyle = pal.background;
  if (left > 0) ctx.fillRect(0, 0, left, height);
  if (right < width) ctx.fillRect(right, 0, width - right, height);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = pal.gridLabel;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  for (const x of [left, right]) {
    if (x <= 0 || x >= width) continue;
    ctx.moveTo(Math.round(x) + 0.5, 0);
    ctx.lineTo(Math.round(x) + 0.5, height);
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Close-ups: all axles (a neighbour may reach into the window), each with its number as in the side
 * view, above the circle (below are the metre labels of the grid); lift axles dashed. Axle `own`
 * bold with its centre, the others faint; `selected` in the selection colour.
 */
export function drawCloseUpAxles(
  ctx: CanvasRenderingContext2D, vp: Viewport, sorted: readonly Wheel[], own: number, selected: number, pal: Palette, width: number,
): void {
  ctx.save();
  ctx.font = 'bold 12px ui-monospace, monospace';
  sorted.forEach((a, i) => {
    const isOwn = i === own;
    const lift = a.type === 'lift_axle';
    const color = lift ? pal.liftAxle : pal.axle;
    const [sx, sy] = vp.toScreen(a.y, a.z);
    const sr = a.radius * vp.scale;
    if (sx + sr < -40 || sx - sr > width + 40) return;
    ctx.globalAlpha = isOwn ? 1 : 0.6;
    ctx.strokeStyle = i === selected ? pal.selected : color;
    ctx.lineWidth = isOwn ? 2 : 1.2;
    ctx.setLineDash(lift ? [8, 4] : []);
    circlePath(ctx, vp, a.y, a.z, a.radius);
    ctx.stroke();
    ctx.setLineDash([]);
    if (isOwn) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(sx - 5, sy);
      ctx.lineTo(sx + 5, sy);
      ctx.moveTo(sx, sy - 5);
      ctx.lineTo(sx, sy + 5);
      ctx.stroke();
    }
    const text = axleLabel(a, i + 1);
    ctx.lineWidth = 3;
    ctx.strokeStyle = pal.background;
    ctx.strokeText(text, sx - 4, sy - sr - 6);
    ctx.fillStyle = color;
    ctx.fillText(text, sx - 4, sy - sr - 6);
  });
  ctx.restore();
}

