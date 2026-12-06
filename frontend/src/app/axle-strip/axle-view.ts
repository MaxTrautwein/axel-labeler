import { Component, computed, effect, inject, input, untracked } from '@angular/core';

import { CanvasView, drawProposals, drawSideGrid, pointPx } from '../core/canvas-view';
import { FRAME_COLORS } from '../core/colors';
import { EditorStore } from '../core/editor';
import { FramePointsStore } from '../core/frame-points';
import { EditAxle, FrameSet, PrelabelAxle, STRIDE } from '../core/models';
import { SettingsStore } from '../core/settings';
import { Viewport } from '../core/viewport';

/** Points farther along the vehicle from the axle than this are not drawn (m). */
const REACH_M = 3;

/**
 * Read-only close-up of one axle in the side-view projection (y against z), drawn from the selected
 * single frames. The view follows its axle along y and keeps the zoom.
 */
@Component({
  selector: 'app-axle-view',
  template: `
    <canvas
      (pointerdown)="down($event)"
      (pointermove)="move($event)"
      (pointerup)="up($event)"
      (pointercancel)="up($event)"
      (wheel)="wheel($event)"
      (dblclick)="refit()"
    ></canvas>
    <div class="head" [style.color]="color()">
      {{ index() + 1 }}{{ axle().type === 'lift_axle' ? ' L' : '' }} · y {{ axle().y.toFixed(3) }} · z {{ axle().z.toFixed(3) }} · r {{ axle().radius.toFixed(3) }}
    </div>
  `,
  styles: `
    :host { position: relative; display: block; overflow: hidden; background: var(--canvas-bg); flex: 1 0 260px; }
    :host(.sel) { outline: 2px solid var(--accent); outline-offset: -2px; }
    canvas { position: absolute; inset: 0; touch-action: none; cursor: grab; }
    .head {
      position: absolute; left: 6px; top: 4px; font: 12px var(--mono); white-space: nowrap;
      background: var(--overlay-bg); padding: 1px 5px; border-radius: 4px; pointer-events: none;
    }
  `,
  host: { '[class.sel]': 'selected()' },
})
export class AxleView extends CanvasView {
  readonly axle = input.required<EditAxle>();
  /** Position front to back (shown as its number). */
  readonly index = input.required<number>();

  private readonly ed = inject(EditorStore);
  private readonly fp = inject(FramePointsStore);
  private readonly settings = inject(SettingsStore);
  readonly selected = computed(() => this.ed.selectedKey() === this.axle().key);
  readonly color = computed(() => {
    const pal = this.settings.palette();
    return this.axle().type === 'axle' ? pal.axle : pal.liftAxle;
  });
  private readonly y = computed(() => this.axle().y);

  private readonly vp = new Viewport();
  private fitted = false;
  /** y of the axle the view was last placed for. */
  private placedY = 0;
  /** Indices of the points within REACH_M of the axle, for (set, y). */
  private near: number[] = [];
  private nearOf: { set: FrameSet; y: number } | null = null;
  private drag: { lastX: number; lastY: number; moved: boolean } | null = null;

  constructor() {
    super();
    effect(() => {
      this.fp.set();
      this.fp.colors();
      this.fp.hidden();
      this.ed.xFilter();
      this.ed.axles();
      this.ed.prelabelAxles();
      this.ed.selectedPrelabelAxles();
      this.settings.view();
      this.settings.palette();
      this.settings.lut();
      this.selected();
      this.requestDraw();
    });
    // follow the axle along y: it keeps its place on screen, the points move
    effect(() => {
      const y = this.y();
      untracked(() => {
        if (this.fitted) this.vp.ox -= (y - this.placedY) * this.vp.scale;
        this.placedY = y;
      });
    });
    effect(() => {
      this.ed.fitRequest();
      untracked(() => this.refit());
    });
    effect(() => {
      if (this.selected()) this.host.nativeElement.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }

  protected override onResize(): void {
    if (!this.fitted) this.fit();
  }

  refit(): void {
    this.fitted = false;
    this.fit();
    this.requestDraw();
  }

  /** The same window size in every cell (so they share the scale), centred on this axle. */
  private fit(): void {
    if (this.width === 0) return;
    const axles = this.ed.axles();
    const a = this.axle();
    const rMax = Math.max(a.radius, ...axles.map((x) => x.radius));
    const top = Math.max(a.z + a.radius, ...axles.map((x) => x.z + x.radius)) + 0.2;
    const half = Math.max(1, 1.6 * rMax);
    this.vp.fit(a.y - half, a.y + half, -0.15, top, this.width, this.height, 18);
    this.fitted = true;
    this.placedY = a.y;
  }

  protected draw(ctx: CanvasRenderingContext2D): void {
    const pal = this.settings.palette();
    this.begin(ctx, pal.background);
    drawSideGrid(ctx, this.vp, this.width, this.height, pal);
    this.drawPoints(ctx);
    if (this.settings.view().showPrelabel) this.drawPrelabel(ctx, this.ed.prelabelAxles(), pal.prelabel, [3, 4]);
    if (this.settings.view().showSelectedPrelabel) {
      drawProposals(ctx, this.vp, this.ed.selectedPrelabelAxles(), pal.sfPrelabel, pal.background, false);
    }
    this.drawAxles(ctx);
  }

  private drawPrelabel(ctx: CanvasRenderingContext2D, axles: PrelabelAxle[], color: string, dash: number[]): void {
    ctx.save();
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    for (const p of axles) this.circle(ctx, p.y, p.z, p.radius).stroke();
    ctx.restore();
  }

  private drawPoints(ctx: CanvasRenderingContext2D): void {
    const set = this.fp.set();
    if (!set) return;
    const y = this.axle().y;
    if (this.nearOf?.set !== set || this.nearOf.y !== y) {
      const { data, count } = set.points;
      this.near = [];
      for (let i = 0; i < count; i++) if (Math.abs(data[i * STRIDE + 1] - y) <= REACH_M) this.near.push(i);
      this.nearOf = { set, y };
    }
    const pal = this.settings.palette();
    const view = this.settings.view();
    const hidden = this.fp.hidden();
    const filter = this.ed.xFilter();
    const { index } = this.fp.colors();
    const lut = this.settings.lut().css;
    const data = set.points.data;
    // points grouped by colour (filtered-out ones first, underneath); frames stay in their order
    const buckets = new Map<string, number[]>([[pal.filteredOut, []]]);
    for (const i of this.near) {
      const f = set.frameOf[i];
      if (hidden.size > 0 && hidden.has(set.frames[f])) continue;
      const x = data[i * STRIDE];
      const color = filter && (x < filter[0] || x > filter[1]) ? pal.filteredOut
        : view.colorFrames ? FRAME_COLORS[f % FRAME_COLORS.length]
        : index ? lut[index[i]] : pal.plain;
      let list = buckets.get(color);
      if (!list) buckets.set(color, (list = []));
      list.push(i);
    }
    const size = pointPx(this.vp.scale, view.framePointSize);
    const half = size / 2;
    for (const [color, list] of buckets) {
      ctx.fillStyle = color;
      for (const i of list) {
        const [sx, sy] = this.vp.toScreen(data[i * STRIDE + 1], data[i * STRIDE + 2]);
        if (sx < -4 || sy < -4 || sx > this.width + 4 || sy > this.height + 4) continue;
        ctx.fillRect(sx - half, sy - half, size, size);
      }
    }
  }

  private circle(ctx: CanvasRenderingContext2D, y: number, z: number, r: number): CanvasRenderingContext2D {
    const [sx, sy] = this.vp.toScreen(y, z);
    ctx.beginPath();
    ctx.arc(sx, sy, r * this.vp.scale, 0, Math.PI * 2);
    return ctx;
  }

  /** All axles (a neighbour may reach into the window); this one bold with its centre. */
  private drawAxles(ctx: CanvasRenderingContext2D): void {
    const pal = this.settings.palette();
    const own = this.axle().key;
    const selected = this.ed.selectedKey();
    for (const a of this.ed.axles()) {
      const color = a.type === 'axle' ? pal.axle : pal.liftAxle;
      ctx.globalAlpha = a.key === own ? 1 : 0.6;
      ctx.strokeStyle = a.key === selected ? pal.selected : color;
      ctx.lineWidth = a.key === own ? 2 : 1.2;
      this.circle(ctx, a.y, a.z, a.radius).stroke();
      if (a.key !== own) continue;
      const [sx, sy] = this.vp.toScreen(a.y, a.z);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(sx - 5, sy);
      ctx.lineTo(sx + 5, sy);
      ctx.moveTo(sx, sy - 5);
      ctx.lineTo(sx, sy + 5);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  down(e: PointerEvent): void {
    const [px, py] = this.local(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = { lastX: px, lastY: py, moved: false };
  }

  move(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    const [px, py] = this.local(e);
    d.moved ||= Math.hypot(px - d.lastX, py - d.lastY) > 2;
    if (!d.moved) return;
    this.vp.pan(px - d.lastX, py - d.lastY);
    d.lastX = px;
    d.lastY = py;
    this.requestDraw();
  }

  /** A click without dragging selects the axle. */
  up(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    if (!d.moved && e.button === 0) this.ed.select(this.axle().key);
    this.drag = null;
  }

  /** Wheel zooms; Shift+wheel and horizontal wheels scroll the strip. */
  wheel(e: WheelEvent): void {
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    const [px, py] = this.local(e);
    this.vp.zoomAt(px, py, Math.exp(-e.deltaY * 0.0015));
    this.requestDraw();
  }
}
