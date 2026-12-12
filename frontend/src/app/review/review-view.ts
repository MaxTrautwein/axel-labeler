import { Component, effect, inject, input, untracked } from '@angular/core';

import {
  CanvasView, drawAxles, drawCloseUpAxles, drawGtGuide, drawPoints, drawProposals, drawSideGrid, drawVeil, pointPx,
} from '../core/canvas-view';
import { closeUpWindow } from '../core/close-up';
import { GtGuide } from '../core/gt';
import { LabelAxle, Points, STRIDE } from '../core/models';
import { SettingsStore } from '../core/settings';
import { Viewport } from '../core/viewport';

/** Close-ups draw the points up to this far along the vehicle from their axle (m). */
const REACH_M = 3;

/**
 * Side view (y against z) of the phone cards: the whole vehicle with its axles and the GT guide, or
 * (`focus`) the close-up of one axle with the neighbours' part veiled; both with the selected-frames
 * prelabel (`proposals`) if given. It handles no input: the review and the edit screen drive it
 * through zoomAt / panBy / fit and read positions with worldAt / clientAt.
 */
@Component({
  selector: 'app-review-view',
  template: `<canvas></canvas>`,
  styles: `
    :host { position: relative; display: block; overflow: hidden; min-width: 0; min-height: 0; background: var(--canvas-bg); }
    canvas { position: absolute; inset: 0; }
  `,
})
export class ReviewView extends CanvasView {
  readonly points = input<Points | null>(null);
  /** The points are the selected frames: drawn with the point size of the dense clouds. */
  readonly dense = input(false);
  /** LUT index per point (null: one colour). */
  readonly colors = input<Uint8Array | null>(null);
  /** The label axles, front first. */
  readonly axles = input<readonly LabelAxle[]>([]);
  readonly guide = input<GtGuide | null>(null);
  /** The selected-frames prelabel axles, drawn dashed over the labels (SF1… in the whole view). */
  readonly proposals = input<readonly { y: number; z: number; radius: number }[]>([]);
  /** The index of the axle (in `axles`) this view is the close-up of; null: the whole vehicle. */
  readonly focus = input<number | null>(null);
  /** The index of the selected axle (in `axles`; -1: none), highlighted. */
  readonly selected = input(-1);
  /** Changed axles do not refit the view (they are being edited); other points or focus still do. */
  readonly holdFit = input(false);

  private readonly settings = inject(SettingsStore);
  private readonly vp = new Viewport();
  /** The scale of the fitted view (zoomed in beyond it: one finger pans instead of swiping). */
  private fitScale = Infinity;
  /** Point indices by colour index (-1: no colouring), for the points this view draws. */
  private buckets: Map<number, number[]> | null = null;
  /** Close-ups: the y of the axle the buckets were taken around. */
  private bucketY = 0;
  /**
   * The grid and the points, drawn once for the current view and blitted on every frame: moving
   * axles redraws only the circles, not tens of thousands of points.
   */
  private readonly layer = document.createElement('canvas');
  private layerDirty = true;

  constructor() {
    super();
    // another item or close-up: fit again
    effect(() => {
      this.points();
      this.colors();
      this.focus();
      untracked(() => {
        this.buckets = null;
        this.fit();
      });
    });
    // other axles: fit again, or (held) only take the points around a close-up's axle again once it
    // moved far, which is costly on a dense cloud
    effect(() => {
      const axles = this.axles();
      untracked(() => {
        if (!this.holdFit()) {
          this.buckets = null;
          this.fit();
          return;
        }
        const f = this.focus();
        if (f !== null && axles[f] && Math.abs(axles[f].y - this.bucketY) > REACH_M / 3) {
          this.buckets = null;
          this.layerDirty = true;
        }
        this.requestDraw();
      });
    });
    // the look of the points
    effect(() => {
      this.dense();
      this.settings.palette();
      this.settings.lut();
      this.settings.view();
      this.redrawPoints();
    });
    // the overlays only
    effect(() => {
      this.guide();
      this.proposals();
      this.selected();
      this.requestDraw();
    });
  }

  get element(): HTMLElement {
    return this.host.nativeElement;
  }

  /** Fit again on every size change (a phone turned round). */
  protected override onResize(): void {
    this.layer.width = this.canvas.width;
    this.layer.height = this.canvas.height;
    this.layerDirty = true;
    this.fit();
  }

  /** Draw the points again (another view, colours or points), on the next frame. */
  private redrawPoints(): void {
    this.layerDirty = true;
    this.requestDraw();
  }

  fit(): void {
    if (this.width === 0) return;
    const f = this.focus();
    const axles = this.axles();
    const b = this.points()?.bounds;
    if (f !== null && axles[f]) {
      const w = closeUpWindow(axles, axles[f]);
      this.vp.fit(w.u0, w.u1, w.v0, w.v1, this.width, this.height, 8);
    } else if (f === null && b) {
      this.vp.fit(b.yMin - 0.4, b.yMax + 0.4, Math.min(0, b.zMin) - 0.3, b.zMax + 0.2, this.width, this.height, 8);
    } else {
      this.fitScale = Infinity;
      this.redrawPoints();
      return;
    }
    this.fitScale = this.vp.scale;
    this.redrawPoints();
  }

  zoomedIn(): boolean {
    return this.vp.scale > this.fitScale * 1.05;
  }

  /** Zoom by `factor` about the screen point (clientX, clientY). */
  zoomAt(clientX: number, clientY: number, factor: number): void {
    const [px, py] = this.local({ clientX, clientY });
    this.vp.zoomAt(px, py, factor);
    this.redrawPoints();
  }

  panBy(dx: number, dy: number): void {
    this.vp.pan(dx, dy);
    this.redrawPoints();
  }

  /** The world point (y, z) under the screen point (clientX, clientY). */
  worldAt(clientX: number, clientY: number): [number, number] {
    const [px, py] = this.local({ clientX, clientY });
    return this.vp.toWorld(px, py);
  }

  /** The screen point (client px) of the world point (y, z). */
  clientAt(y: number, z: number): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    const [sx, sy] = this.vp.toScreen(y, z);
    return [r.left + sx, r.top + sy];
  }

  /** CSS px per metre. */
  pxPerM(): number {
    return this.vp.scale;
  }

  /** Background, grid and points into the layer. */
  private renderLayer(): void {
    const ctx = this.layer.getContext('2d')!;
    const pal = this.settings.palette();
    this.begin(ctx, pal.background);
    drawSideGrid(ctx, this.vp, this.width, this.height, pal);
    const p = this.points();
    if (p) {
      const lut = this.settings.lut().css;
      const groups = [...this.bucketsOf(p)].sort((a, b) => a[0] - b[0]).map(([b, list]) => [b < 0 ? pal.plain : lut[b], list] as const);
      const view = this.settings.view();
      const size = this.dense() ? view.framePointSize : view.pointSize;
      drawPoints(ctx, this.vp, p.data, groups, pointPx(this.vp.scale, size), this.width, this.height);
    }
    this.layerDirty = false;
  }

  protected draw(ctx: CanvasRenderingContext2D): void {
    const pal = this.settings.palette();
    if (this.layerDirty) this.renderLayer();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.layer, 0, 0);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const axles = this.axles();
    const f = this.focus();
    if (f === null) {
      drawGtGuide(ctx, this.vp, this.guide(), pal.gt);
      drawProposals(ctx, this.vp, this.proposals(), pal.sfPrelabel, pal.background, true);
      drawAxles(ctx, this.vp, axles, pal, this.selected());
    } else {
      drawVeil(ctx, this.vp, axles.map((a) => a.y), f, pal, this.width, this.height);
      drawProposals(ctx, this.vp, this.proposals(), pal.sfPrelabel, pal.background, false);
      drawCloseUpAxles(ctx, this.vp, axles, f, this.selected(), pal, this.width);
    }
  }

  private bucketsOf(p: Points): Map<number, number[]> {
    if (this.buckets) return this.buckets;
    const index = this.colors();
    const f = this.focus();
    const axle = f === null ? null : this.axles()[f];
    if (axle) this.bucketY = axle.y;
    const m = new Map<number, number[]>();
    for (let i = 0; i < p.count; i++) {
      if (axle && Math.abs(p.data[i * STRIDE + 1] - this.bucketY) > REACH_M) continue;
      const b = index ? index[i] : -1;
      let list = m.get(b);
      if (!list) m.set(b, (list = []));
      list.push(i);
    }
    return (this.buckets = m);
  }
}
