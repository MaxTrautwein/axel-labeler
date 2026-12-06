import { AfterViewInit, Directive, ElementRef, OnDestroy, inject } from '@angular/core';

import { Palette } from './colors';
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

  protected local(e: MouseEvent): [number, number] {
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
  ctx.font = '11px ui-monospace, monospace';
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
  ctx.font = 'bold 11px ui-monospace, monospace';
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
