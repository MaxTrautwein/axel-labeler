import { Component, computed, effect, inject, input, untracked } from '@angular/core';

import { CanvasView, drawProposals, drawSideGrid, pointPx } from '../core/canvas-view';
import { closeUpWindow, ownSegment } from '../core/close-up';
import { FRAME_COLORS } from '../core/colors';
import { EditorStore } from '../core/editor';
import { FramePointsStore } from '../core/frame-points';
import { EditAxle, FrameSet, PrelabelAxle, STRIDE } from '../core/models';
import { SettingsStore } from '../core/settings';
import { Viewport } from '../core/viewport';

/** Points farther along the vehicle from the axle than this are not drawn (m). */
const REACH_M = 3;

/** Cells are at least this wide (CSS px); narrower than that the strip scrolls. */
export const CELL_MIN_PX = 150;

/**
 * Read-only close-up of one axle in the side-view projection (y against z), drawn from the selected
 * single frames. The part of the vehicle that belongs to a neighbour is veiled. The view follows its
 * axle along y; it keeps a zoom or pan of the user, otherwise it fits again when its size changes.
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
    <div class="head" [title]="title()">
      <span class="num" [style.background]="color()">{{ name() }}</span>
      <span class="coords">y {{ axle().y.toFixed(3) }} · z {{ axle().z.toFixed(3) }} · r {{ axle().radius.toFixed(3) }}</span>
    </div>
  `,
  styles: `
    :host {
      position: relative; display: block; overflow: hidden; background: var(--canvas-bg); flex: 1 1 0;
      outline: 1px solid var(--border-strong); outline-offset: -1px;
    }
    :host(.sel) { outline: 2px solid var(--accent); outline-offset: -2px; }
    canvas { position: absolute; inset: 0; touch-action: none; cursor: grab; }
    .head {
      position: absolute; left: 6px; top: 6px; max-width: calc(100% - 12px); display: flex; align-items: center; gap: 6px;
      font: 12px/16px var(--mono); white-space: nowrap; pointer-events: none;
    }
    .num { flex: none; padding: 1px 6px; border-radius: 4px; color: var(--canvas-bg); font-weight: 700; }
    .coords {
      min-width: 0; overflow: hidden; text-overflow: ellipsis; padding: 1px 5px; border-radius: 4px;
      background: var(--overlay-bg); color: var(--muted);
    }
  `,
  host: { '[class.sel]': 'selected()', '[style.min-width.px]': 'minWidth' },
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
  /** `2`, `3 lift`: as the label in the side view. */
  readonly name = computed(() => `${this.index() + 1}${this.axle().type === 'lift_axle' ? ' lift' : ''}`);
  readonly title = computed(() => {
    const a = this.axle();
    const kind = a.type === 'lift_axle' ? 'Lift axle' : 'Axle';
    return `${kind} ${this.index() + 1}: y ${a.y.toFixed(3)} · z ${a.z.toFixed(3)} · r ${a.radius.toFixed(3)}`;
  });
  readonly minWidth = CELL_MIN_PX;
  private readonly y = computed(() => this.axle().y);

  private readonly vp = new Viewport();
  private fitted = false;
  /** The user zoomed or panned: a resize keeps that view instead of fitting again. */
  private userView = false;
  /** Size of the last layout, to keep the centre of a user view on resize. */
  private lastW = 0;
  private lastH = 0;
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

  /** Fit again (the cells change size when a column is shown or hidden); a user view keeps its centre. */
  protected override onResize(): void {
    if (!this.fitted || !this.userView) this.fit();
    else {
      this.vp.pan((this.width - this.lastW) / 2, (this.height - this.lastH) / 2);
      this.lastW = this.width;
      this.lastH = this.height;
    }
  }

  refit(): void {
    this.fitted = false;
    this.fit();
    this.requestDraw();
  }

  /** The same window size in every cell (so they share the scale), centred on this axle. */
  private fit(): void {
    if (this.width === 0) return;
    const a = this.axle();
    const w = closeUpWindow(this.ed.axles(), a);
    this.vp.fit(w.u0, w.u1, w.v0, w.v1, this.width, this.height, 18);
    this.fitted = true;
    this.userView = false;
    this.lastW = this.width;
    this.lastH = this.height;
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
    this.drawVeil(ctx);
    this.drawAxles(ctx);
  }

  /** Veil the parts that belong to the neighbours, with a dashed line where they start. */
  private drawVeil(ctx: CanvasRenderingContext2D): void {
    const sorted = this.ed.sortedAxles();
    const i = sorted.findIndex((a) => a.key === this.axle().key);
    if (i < 0) return;
    const [lo, hi] = ownSegment(sorted.map((a) => a.y), i);
    const pal = this.settings.palette();
    const left = Math.max(0, Math.min(this.width, this.vp.toScreen(lo, 0)[0]));
    const right = Math.max(0, Math.min(this.width, this.vp.toScreen(hi, 0)[0]));
    ctx.save();
    ctx.globalAlpha = 0.6;
    ctx.fillStyle = pal.background;
    if (left > 0) ctx.fillRect(0, 0, left, this.height);
    if (right < this.width) ctx.fillRect(right, 0, this.width - right, this.height);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = pal.gridLabel;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    for (const x of [left, right]) {
      if (x <= 0 || x >= this.width) continue;
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, this.height);
    }
    ctx.stroke();
    ctx.restore();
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

  /**
   * All axles (a neighbour may reach into the window), each with its number as in the side view;
   * lift axles dashed (not by colour alone). This one bold with its centre, the others faint.
   */
  private drawAxles(ctx: CanvasRenderingContext2D): void {
    const pal = this.settings.palette();
    const own = this.axle().key;
    const selected = this.ed.selectedKey();
    ctx.save();
    ctx.font = 'bold 12px ui-monospace, monospace';
    this.ed.sortedAxles().forEach((a, i) => {
      const isOwn = a.key === own;
      const lift = a.type === 'lift_axle';
      const color = lift ? pal.liftAxle : pal.axle;
      const [sx, sy] = this.vp.toScreen(a.y, a.z);
      const sr = a.radius * this.vp.scale;
      if (sx + sr < -40 || sx - sr > this.width + 40) return;
      ctx.globalAlpha = isOwn ? 1 : 0.6;
      ctx.strokeStyle = a.key === selected ? pal.selected : color;
      ctx.lineWidth = isOwn ? 2 : 1.2;
      ctx.setLineDash(lift ? [8, 4] : []);
      this.circle(ctx, a.y, a.z, a.radius).stroke();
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
      // above the circle: below it are the metre labels of the grid
      const text = `${i + 1}${lift ? ' lift' : ''}`;
      ctx.lineWidth = 3;
      ctx.strokeStyle = pal.background;
      ctx.strokeText(text, sx - 4, sy - sr - 6);
      ctx.fillStyle = color;
      ctx.fillText(text, sx - 4, sy - sr - 6);
    });
    ctx.restore();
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
    this.userView = true;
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
    this.userView = true;
    this.vp.zoomAt(px, py, Math.exp(-e.deltaY * 0.0015));
    this.requestDraw();
  }
}
