import { Component, effect, inject, input, signal, untracked } from '@angular/core';

import { CanvasView, drawAxles, drawGtGuide, drawPoints, drawPrelabel, drawProposals, drawSideGrid, pointPx } from '../core/canvas-view';
import { Palette } from '../core/colors';
import { PointerTracker } from '../core/gestures';
import { GtGuide } from '../core/gt';
import { LabelAxle, Points } from '../core/models';
import { SettingsStore } from '../core/settings';
import { SnapshotOptions, ViewSnapshot } from '../core/viewer';
import { Viewport } from '../core/viewport';

type Circle = { y: number; z: number; radius: number };

/**
 * The viewer's side view (y along the vehicle, front right, against z up), read-only: wheel or pinch
 * to zoom, drag to pan, double-click or double-tap to fit. Draws the same for the screen and for an
 * exported image (`snapshot`), which is the view at a higher resolution.
 */
@Component({
  selector: 'app-viewer-2d',
  template: `
    <canvas (pointerdown)="down($event)" (pointermove)="move($event)" (pointerup)="up($event)" (pointercancel)="cancel()"
      (pointerleave)="cursor.set(null)" (wheel)="wheel($event)" (contextmenu)="$event.preventDefault()"></canvas>
    @if (cursor(); as c) { <div class="readout">y {{ c[0].toFixed(3) }} · z {{ c[1].toFixed(3) }} m</div> }
  `,
  styles: `
    :host { position: relative; display: block; overflow: hidden; background: var(--canvas-bg); touch-action: none; }
    canvas { position: absolute; inset: 0; touch-action: none; cursor: grab; }
    canvas:active { cursor: grabbing; }
    .readout {
      position: absolute; left: 8px; bottom: 8px; padding: 2px 8px; border-radius: 4px; pointer-events: none;
      background: var(--overlay-bg); color: var(--muted); font: 12px/16px var(--mono);
    }
  `,
})
export class Viewer2d extends CanvasView implements ViewSnapshot {
  private readonly settings = inject(SettingsStore);

  readonly points = input<Points | null>(null);
  /** Colour index per point into `table` (null: one colour). */
  readonly colors = input<Uint8Array | null>(null);
  readonly table = input<readonly string[]>([]);
  /** Multiplier on the adaptive point size. */
  readonly pointSize = input(1);
  /** The label axles, front first. */
  readonly axles = input<readonly LabelAxle[]>([]);
  readonly prelabel = input<readonly Circle[]>([]);
  /** The selected-frames prelabel (SF1…). */
  readonly proposals = input<readonly Circle[]>([]);
  readonly guide = input<GtGuide | null>(null);
  /** Grid, ground line and metre labels. */
  readonly grid = input(true);
  /** Changes when another item is shown: fit the view to it. */
  readonly fitKey = input('');
  /** Incremented to fit the view. */
  readonly fitRequest = input(0);

  /** World (y, z) under the mouse. */
  readonly cursor = signal<[number, number] | null>(null);
  private readonly vp = new Viewport();
  private readonly tracker = new PointerTracker();
  /** Background, grid and points of the current view, drawn once and blitted on every frame. */
  private readonly layer = document.createElement('canvas');
  private layerDirty = true;
  private buckets: [number, number[]][] = [];
  /** The view was fitted to the current item; `moved`: zoomed or panned by hand since. */
  private fitted = false;
  private moved = false;

  constructor() {
    super();
    effect(() => {
      this.fitKey();
      this.fitRequest();
      untracked(() => {
        this.fitted = false;
        this.fit();
      });
    });
    effect(() => {
      this.points();
      this.colors();
      untracked(() => {
        this.computeBuckets();
        if (!this.fitted) this.fit();
        this.redraw();
      });
    });
    effect(() => {
      this.table();
      this.pointSize();
      this.grid();
      this.settings.palette();
      this.redraw();
    });
    effect(() => {
      this.axles();
      this.prelabel();
      this.proposals();
      this.guide();
      this.requestDraw();
    });
  }

  /** On a size change (a phone turned round) fit again, unless zoomed or panned by hand. */
  protected override onResize(): void {
    this.layer.width = this.canvas.width;
    this.layer.height = this.canvas.height;
    if (!this.moved) this.fitted = false;
    if (!this.fitted) this.fit();
    this.redraw();
  }

  private redraw(): void {
    this.layerDirty = true;
    this.requestDraw();
  }

  fit(): void {
    const b = this.points()?.bounds;
    if (!b || this.width === 0) return;
    this.vp.fit(b.yMin - 0.4, b.yMax + 0.4, Math.min(0, b.zMin) - 0.3, b.zMax + 0.2, this.width, this.height);
    this.fitted = true;
    this.moved = false;
    this.redraw();
  }

  private computeBuckets(): void {
    const p = this.points();
    const index = this.colors();
    const m = new Map<number, number[]>();
    if (p) {
      for (let i = 0; i < p.count; i++) {
        const b = index && i < index.length ? index[i] : -1;
        let list = m.get(b);
        if (!list) m.set(b, (list = []));
        list.push(i);
      }
    }
    this.buckets = [...m].sort((a, b) => a[0] - b[0]);
  }

  /** Background (unless transparent), grid and points, at `k` device px per CSS px. */
  private paintBase(ctx: CanvasRenderingContext2D, k: number, pal: Palette, table: readonly string[], grid: boolean, transparent: boolean): void {
    ctx.setTransform(k, 0, 0, k, 0, 0);
    if (transparent) ctx.clearRect(0, 0, this.width, this.height);
    else {
      ctx.fillStyle = pal.background;
      ctx.fillRect(0, 0, this.width, this.height);
    }
    if (grid) drawSideGrid(ctx, this.vp, this.width, this.height, pal);
    const p = this.points();
    if (!p) return;
    const groups = this.buckets.map(([b, list]) => [b < 0 || table.length === 0 ? pal.plain : table[b % table.length], list] as const);
    drawPoints(ctx, this.vp, p.data, groups, pointPx(this.vp.scale, this.pointSize()), this.width, this.height);
  }

  private paintOverlays(ctx: CanvasRenderingContext2D, k: number, pal: Palette): void {
    ctx.setTransform(k, 0, 0, k, 0, 0);
    drawGtGuide(ctx, this.vp, this.guide(), pal.gt);
    drawPrelabel(ctx, this.vp, this.prelabel(), pal.prelabel);
    drawProposals(ctx, this.vp, this.proposals(), pal.sfPrelabel, pal.background, true);
    drawAxles(ctx, this.vp, this.axles(), pal);
  }

  protected draw(ctx: CanvasRenderingContext2D): void {
    const pal = this.settings.palette();
    if (this.layerDirty) {
      this.paintBase(this.layer.getContext('2d')!, this.dpr, pal, this.table(), this.grid(), false);
      this.layerDirty = false;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.layer, 0, 0);
    this.paintOverlays(ctx, this.dpr, pal);
  }

  cssSize(): { w: number; h: number } {
    return { w: this.width, h: this.height };
  }

  maxSide(): number {
    return 16384;
  }

  snapshot(scale: number, o: SnapshotOptions): HTMLCanvasElement {
    const out = document.createElement('canvas');
    out.width = Math.round(this.width * scale);
    out.height = Math.round(this.height * scale);
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('no canvas');
    this.paintBase(ctx, scale, o.palette, o.table, o.grid, o.transparent);
    this.paintOverlays(ctx, scale, o.palette);
    return out;
  }

  // --- gestures -----------------------------------------------------------------------------------

  down(e: PointerEvent): void {
    this.canvas.setPointerCapture(e.pointerId);
    this.tracker.down(e.pointerId, e.clientX, e.clientY, e.timeStamp);
  }

  move(e: PointerEvent): void {
    if (e.pointerType === 'mouse') {
      const [px, py] = this.local(e);
      this.cursor.set(this.vp.toWorld(px, py));
    }
    const m = this.tracker.move(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    if (!m) return;
    if (m.kind === 'pinch') {
      const [px, py] = this.local({ clientX: m.cx, clientY: m.cy });
      this.vp.zoomAt(px, py, m.factor);
    }
    if (m.stepX || m.stepY || m.factor !== 1) {
      this.vp.pan(m.stepX, m.stepY);
      this.moved = true;
      this.redraw();
    }
  }

  up(e: PointerEvent): void {
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    const end = this.tracker.up(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    if (end?.doubleTap) this.fit();
  }

  cancel(): void {
    this.tracker.cancel();
  }

  wheel(e: WheelEvent): void {
    e.preventDefault();
    const [px, py] = this.local(e);
    this.vp.zoomAt(px, py, Math.exp(-e.deltaY * 0.0015));
    this.moved = true;
    this.redraw();
  }
}
