import { Component, ElementRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';

import { CanvasView, drawProposals, drawSideGrid, pointPx } from '../core/canvas-view';
import { ColorBy } from '../core/colors';
import { EditorStore } from '../core/editor';
import { FramePointsStore } from '../core/frame-points';
import { Icon } from '../core/icon';
import { SettingsStore } from '../core/settings';
import { EditAxle, PrelabelAxle, STRIDE } from '../core/models';
import { Viewport } from '../core/viewport';

const OUT = 255; // bucket of points outside the lateral filter
const PLAIN = 254; // bucket for "no colouring"
const HANDLE_PX = 8;

interface Drag {
  /** moveAll: Ctrl+drag on an axle shifts all axles along y */
  mode: 'pan' | 'move' | 'moveAll' | 'radius';
  key: number | null;
  /** moveAll: the axles at the start of the drag */
  startAxles: EditAxle[];
  lastX: number;
  lastY: number;
  startU: number;
  startV: number;
  startY: number;
  startZ: number;
  moved: boolean;
}

/** Main labeling view: y (along the vehicle, front right) against z (up), with the axle and view tools. */
@Component({
  selector: 'app-side-view',
  imports: [Icon],
  host: { '(document:pointerdown)': 'outside($event)' },
  template: `
    <canvas
      (pointerdown)="down($event)"
      (pointermove)="move($event)"
      (pointerup)="up($event)"
      (pointercancel)="up($event)"
      (pointerleave)="ed.cursor.set(null)"
      (wheel)="wheel($event)"
      (dblclick)="dbl($event)"
      (contextmenu)="$event.preventDefault()"
      [style.cursor]="cursorStyle()"
    ></canvas>
    @if (tools()) {
      <div class="bars" #bars>
        <div class="fbar tools" role="toolbar" aria-label="Axle tools">
          <button type="button" class="btn btn-sm btn-outline-secondary" (click)="ed.addAtCursor()" [disabled]="!ed.doc()"
            aria-label="Add axle" title="Add an axle at the cursor (A, or double-click)"><app-icon name="plus" /><span class="t">Add axle</span><kbd>A</kbd></button>
          <button type="button" class="btn btn-sm btn-outline-secondary" (click)="ed.toggleType()" [disabled]="!ed.selected()"
            [attr.aria-label]="typeText()" [title]="typeText() + ' (T)'">
            <app-icon [name]="isLift() ? 'arrow-down-to-line' : 'arrow-up-from-line'" /><span class="t">{{ typeText() }}</span><kbd>T</kbd>
          </button>
          <button type="button" class="btn btn-sm btn-outline-secondary" (click)="ed.autodepth()" [disabled]="!ed.selected()"
            aria-label="Fit depth" title="Fit the depth (x_min, x_max) of the selected axle from the points (D)">
            <app-icon name="move-horizontal" /><span class="t">Fit depth</span><kbd>D</kbd>
          </button>
          <button type="button" class="btn btn-sm btn-outline-secondary" (click)="ed.snapGt()" [disabled]="!ed.gtGuide()"
            aria-label="Snap to GT" title="Move the other regular axles onto the GT guide (G)">
            <app-icon name="snap" /><span class="t">Snap to GT</span><kbd>G</kbd>
          </button>
          <span class="divider"></span>
          <button type="button" class="btn btn-sm btn-outline-secondary danger" (click)="ed.deleteSelected()" [disabled]="!ed.selected()"
            [attr.aria-label]="deleteText()" [title]="deleteText() + ' (Del)'"><app-icon name="trash" /><span class="t">{{ deleteText() }}</span></button>
        </div>
        <div class="vcol">
          <div class="fbar" role="toolbar" aria-label="View">
            @if (ed.frame() === null && ed.id()) {
              @let source = settings.view().aggregatePoints;
              <div class="seg" role="group" aria-label="Points shown"
                title="The aggregate with its own points or with the denser points of selected_frames.pcd; the labels stay the aggregate's (S)">
                <button type="button" [attr.aria-pressed]="source === 'aggregate'" (click)="setPoints('aggregate', $event)">Aggregate</button>
                <button type="button" [attr.aria-pressed]="source === 'selected_frames'" [disabled]="fp.missing()"
                  [title]="fp.missing() ? 'This vehicle has no selected_frames.pcd' : fp.loading() ? 'Loading the selected frames…' : ''"
                  (click)="setPoints('selected_frames', $event)">Selected frames</button>
              </div>
            }
            <label class="colour"><span class="t">Colour</span>
              <select class="form-select form-select-sm" aria-label="Colour points by" [value]="settings.view().colorBy" (change)="setColor($event)">
                <option value="x">Lateral x</option>
                <option value="reflectivity">Reflectivity</option>
                <option value="none">None</option>
              </select>
            </label>
            @if (ed.points()) {
              <div class="xr">
                <button type="button" class="btn btn-sm btn-outline-secondary" (click)="xOpen.set(!xOpen())" [attr.aria-expanded]="xOpen()"
                  aria-controls="xr-pop" title="Show only the points in a lateral range (hides far-side clutter)">x {{ xText() }} m</button>
                @if (xOpen()) {
                  <div class="xr-pop" id="xr-pop" role="group" aria-label="Lateral range" (keydown.escape)="xOpen.set(false)">
                    <label>From <span class="mono">{{ fmtX(xLo()) }}</span>
                      <input type="range" [min]="xRange().min" [max]="xRange().max" step="0.01" [value]="xLo()" (input)="setXFilter(0, $event)" /></label>
                    <label>To <span class="mono">{{ fmtX(xHi()) }}</span>
                      <input type="range" [min]="xRange().min" [max]="xRange().max" step="0.01" [value]="xHi()" (input)="setXFilter(1, $event)" /></label>
                    <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="!ed.xFilter()" (click)="ed.xFilter.set(null)">Show all points</button>
                  </div>
                }
              </div>
            }
            <button type="button" class="btn btn-sm btn-outline-secondary ib" (click)="ed.fitRequest.set(ed.fitRequest() + 1)"
              aria-label="Fit view" title="Fit view (F)"><app-icon name="maximize" /></button>
          </div>
          @if (settings.modified()) {
            <div class="modified">View settings changed ·
              <button type="button" class="btn btn-link p-0" (click)="settings.saveViewAsDefault()"
                title="Keep the current view settings (colour, layout, overlays) as default in this browser">Keep</button> ·
              <button type="button" class="btn btn-link p-0" (click)="settings.resetView()" title="Back to the default view settings">Reset</button>
            </div>
          }
        </div>
      </div>
    }
    <div class="readout">
      @if (ed.cursor(); as c) {
        y {{ c[0].toFixed(3) }} · z {{ c[1].toFixed(3) }} m
      }
    </div>
    <div class="legend">
      @if (colorbar(); as cb) {
        <span [title]="cb.title">{{ cb.label }} {{ cb.lo }}<span class="bar" [style.background]="cb.gradient"></span>{{ cb.hi }}</span>
      }
      @if (ed.showsSelectedFrames() && !fp.set()?.sameTransform) {
        <span class="warn" title="selected_frames.pcd was made with another transform than the aggregate">
          <app-icon name="alert-triangle" [size]="14" />Other transform</span>
      }
      <span><svg width="20" height="10" aria-hidden="true"><path d="M0 5h20" [attr.stroke]="pal().axle" stroke-width="2" /></svg>Axle</span>
      <span><svg width="20" height="10" aria-hidden="true"><path d="M0 5h20" [attr.stroke]="pal().liftAxle" stroke-width="2" stroke-dasharray="6 3" /></svg>Lift axle</span>
      @if (ed.gtGuide()) {
        <span><svg width="20" height="10" aria-hidden="true"><path d="M0 5h20" [attr.stroke]="pal().gt" stroke-width="2" stroke-dasharray="2 3" /></svg>GT guide{{ ed.followGt() ? ' (follow)' : '' }}</span>
      }
      @if (settings.view().showPrelabel) {
        <span><svg width="20" height="10" aria-hidden="true"><path d="M0 5h20" [attr.stroke]="pal().prelabel" stroke-width="2" stroke-dasharray="5 4" /></svg>Prelabel</span>
      }
      @if (settings.view().showSelectedPrelabel && ed.selectedPrelabel()) {
        <span><svg width="20" height="10" aria-hidden="true"><path d="M0 5h20" [attr.stroke]="pal().sfPrelabel" stroke-width="2.5" stroke-dasharray="8 3" /></svg>Selected-frames prelabel</span>
      }
      <span>Front →</span>
    </div>
  `,
  styles: `
    :host { position: relative; display: block; overflow: hidden; background: var(--canvas-bg); container-type: inline-size; }
    canvas { position: absolute; inset: 0; touch-action: none; }
    .bars {
      position: absolute; top: 8px; left: 8px; right: 8px; display: flex; flex-wrap: wrap; gap: 8px;
      justify-content: space-between; align-items: flex-start; pointer-events: none;
    }
    .bars > * { pointer-events: auto; }
    .vcol { margin-left: auto; display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
    .colour { display: flex; align-items: center; gap: 6px; padding-left: 4px; }
    .colour select { width: auto; }
    .xr { position: relative; }
    .xr-pop {
      position: absolute; right: 0; top: calc(100% + 8px); z-index: 3; width: 240px; padding: 12px;
      display: flex; flex-direction: column; gap: 8px; background: var(--bg-raised);
      border: 1px solid var(--border); border-radius: 8px; box-shadow: var(--shadow-raised);
    }
    .xr-pop label { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px; }
    .xr-pop input { width: 100%; }
    .modified, .readout, .legend {
      background: var(--overlay-bg); padding: 2px 8px; border-radius: 4px; font-size: 12px; line-height: 16px; color: var(--muted);
    }
    .modified .btn { --bs-btn-font-size: 12px; --bs-btn-line-height: 16px; vertical-align: baseline; }
    .readout, .legend { position: absolute; bottom: 8px; pointer-events: none; }
    .readout { left: 8px; font-family: var(--mono); }
    .readout:empty { display: none; }
    .legend {
      right: 8px; max-width: calc(100% - 200px); display: flex; flex-wrap: wrap; justify-content: flex-end;
      align-items: center; gap: 4px 12px;
    }
    .legend > span { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
    .bar { display: inline-block; width: 64px; height: 8px; border-radius: 2px; }
    @container (max-width: 1240px) { .tools kbd { display: none; } }
    @container (max-width: 1040px) { .tools .t { display: none; } .tools .btn { width: 32px; padding: 0; } }
    @container (max-width: 640px) { .colour .t { display: none; } }
  `,
})
export class SideView extends CanvasView {
  readonly ed = inject(EditorStore);
  readonly fp = inject(FramePointsStore);
  readonly settings = inject(SettingsStore);
  /** The floating axle and view tools (off for the preview on the settings page). */
  readonly tools = input(true);
  private readonly bars = viewChild<ElementRef<HTMLElement>>('bars');
  readonly pal = this.settings.palette;
  readonly colorbar = computed(() => {
    const c = this.ed.pointColors();
    if (!c.index) return null;
    const x = this.settings.view().colorBy === 'x';
    const fmt = (v: number) => (x ? this.fmtX(v) : String(Math.round(v)));
    const label = x ? 'x' : c.log ? 'Reflectivity (log)' : 'Reflectivity';
    return {
      label, lo: fmt(c.lo), hi: fmt(c.hi) + (x ? ' m' : ''), gradient: this.settings.lut().gradient,
      title: `Colour = ${x ? 'lateral x (m)' : 'reflectivity'}; values outside the range get the end colours`,
    };
  });
  readonly isLift = computed(() => this.ed.selected()?.type === 'lift_axle');
  readonly typeText = computed(() => (this.isLift() ? 'Make regular axle' : 'Make lift axle'));
  readonly deleteText = computed(() => {
    const i = this.ed.sortedAxles().findIndex((a) => a.key === this.ed.selectedKey());
    return i < 0 ? 'Delete axle' : `Delete axle ${i + 1}`;
  });
  readonly xOpen = signal(false);
  readonly xRange = computed(() => {
    const b = this.ed.points()?.bounds;
    return b ? { min: b.xMin, max: b.xMax } : { min: 0, max: 1 };
  });
  readonly xLo = computed(() => this.ed.xFilter()?.[0] ?? this.xRange().min);
  readonly xHi = computed(() => this.ed.xFilter()?.[1] ?? this.xRange().max);
  readonly xText = computed(() => `${this.fmtX(this.xLo())} to ${this.fmtX(this.xHi())}`);
  readonly cursorStyle = signal('crosshair');
  private readonly vp = new Viewport();
  private readonly layer = document.createElement('canvas');
  private layerDirty = true;
  private buckets = new Map<number, number[]>();
  private fitted = false;
  private drag: Drag | null = null;

  constructor() {
    super();
    effect(() => {
      this.ed.points();
      this.ed.pointColors();
      this.ed.xFilter();
      untracked(() => {
        this.computeBuckets();
        this.layerDirty = true;
        this.requestDraw();
      });
    });
    effect(() => {
      this.settings.lut();
      this.settings.palette();
      this.ed.pointSize();
      this.layerDirty = true;
      this.requestDraw();
    });
    // refit for a newly loaded item, not when only the point source of the aggregate changes
    effect(() => {
      this.ed.loadedPoints();
      this.ed.fitRequest();
      untracked(() => {
        this.fitted = false;
        this.fit();
      });
    });
    effect(() => {
      this.ed.axles();
      this.ed.selectedKey();
      this.settings.view().showPrelabel;
      this.settings.view().showSelectedPrelabel;
      this.ed.gtGuide();
      this.ed.prelabelAxles();
      this.ed.selectedPrelabelAxles();
      this.requestDraw();
    });
  }

  protected override onResize(): void {
    this.layer.width = this.canvas.width;
    this.layer.height = this.canvas.height;
    this.layerDirty = true;
    if (!this.fitted) this.fit();
  }

  fit(): void {
    const p = this.ed.points();
    if (!p || this.width === 0) return;
    const b = p.bounds;
    // leave the floating bars (top) and the legend (bottom) free
    const top = this.tools() ? (this.bars()?.nativeElement.offsetHeight ?? 0) + 8 : 0;
    const h = Math.max(this.height - top - 24, 40);
    this.vp.fit(b.yMin - 0.4, b.yMax + 0.4, Math.min(0, b.zMin) - 0.3, b.zMax + 0.2, this.width, h);
    this.vp.oy += top;
    this.fitted = true;
    this.layerDirty = true;
    this.requestDraw();
  }

  private computeBuckets(): void {
    const p = this.ed.points();
    this.buckets = new Map();
    if (!p) return;
    const { data, count } = p;
    const filter = this.ed.xFilter();
    const { index } = this.ed.pointColors();
    for (let i = 0; i < count; i++) {
      const x = data[i * STRIDE];
      const b = filter && (x < filter[0] || x > filter[1]) ? OUT : index ? index[i] : PLAIN;
      let list = this.buckets.get(b);
      if (!list) this.buckets.set(b, (list = []));
      list.push(i);
    }
  }

  private renderLayer(): void {
    const ctx = this.layer.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.layer.width, this.layer.height);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const p = this.ed.points();
    if (!p) return;
    const pal = this.settings.palette();
    const lut = this.settings.lut().css;
    const size = pointPx(this.vp.scale, this.ed.pointSize());
    const half = size / 2;
    const order = [...this.buckets.keys()].sort((a, b) => (a === OUT ? -1 : b === OUT ? 1 : a - b));
    for (const b of order) {
      ctx.fillStyle = b === OUT ? pal.filteredOut : b === PLAIN ? pal.plain : lut[b];
      for (const i of this.buckets.get(b)!) {
        const [sx, sy] = this.vp.toScreen(p.data[i * STRIDE + 1], p.data[i * STRIDE + 2]);
        if (sx < -4 || sy < -4 || sx > this.width + 4 || sy > this.height + 4) continue;
        ctx.fillRect(sx - half, sy - half, size, size);
      }
    }
    this.layerDirty = false;
  }

  protected draw(ctx: CanvasRenderingContext2D): void {
    this.begin(ctx, this.pal().background);
    drawSideGrid(ctx, this.vp, this.width, this.height, this.pal());
    if (this.layerDirty) this.renderLayer();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.layer, 0, 0);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.drawGtGuide(ctx);
    if (this.settings.view().showPrelabel) this.drawPrelabel(ctx, this.ed.prelabelAxles(), this.pal().prelabel, [6, 5]);
    if (this.settings.view().showSelectedPrelabel) {
      const pal = this.pal();
      drawProposals(ctx, this.vp, this.ed.selectedPrelabelAxles(), pal.sfPrelabel, pal.background, true);
    }
    this.drawAxles(ctx);
  }

  private circle(ctx: CanvasRenderingContext2D, y: number, z: number, r: number): [number, number, number] {
    const [sx, sy] = this.vp.toScreen(y, z);
    const sr = r * this.vp.scale;
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    return [sx, sy, sr];
  }

  private drawGtGuide(ctx: CanvasRenderingContext2D): void {
    const guide = this.ed.gtGuide();
    if (!guide) return;
    ctx.save();
    ctx.setLineDash([2, 4]);
    ctx.strokeStyle = this.pal().gt;
    ctx.fillStyle = this.pal().gt;
    ctx.lineWidth = 1.2;
    ctx.font = '12px ui-monospace, monospace';
    const [, gy] = this.vp.toScreen(0, 0);
    guide.positions.forEach((y, i) => {
      const [sx, sy, sr] = this.circle(ctx, y, guide.z, guide.radius);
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

  private drawPrelabel(ctx: CanvasRenderingContext2D, axles: PrelabelAxle[], color: string, dash: number[]): void {
    ctx.save();
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    for (const p of axles) {
      this.circle(ctx, p.y, p.z, p.radius);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawAxles(ctx: CanvasRenderingContext2D): void {
    const selected = this.ed.selectedKey();
    const pal = this.pal();
    ctx.font = 'bold 12px ui-monospace, monospace';
    this.ed.sortedAxles().forEach((a, i) => {
      const color = a.type === 'axle' ? pal.axle : pal.liftAxle;
      const isSel = a.key === selected;
      const [sx, sy, sr] = this.circle(ctx, a.y, a.z, a.radius);
      if (isSel) {
        ctx.fillStyle = color + '22';
        ctx.fill();
      }
      ctx.strokeStyle = isSel ? pal.selected : color;
      ctx.lineWidth = isSel ? 2.5 : 1.8;
      ctx.setLineDash(a.type === 'lift_axle' ? [8, 4] : []); // not by colour alone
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
      ctx.fillText(`${i + 1}${a.type === 'lift_axle' ? ' lift' : ''}`, sx - 4, sy + sr + 15);
      if (isSel) {
        const [hx, hy] = this.rimHandle(sx, sy, sr);
        ctx.fillStyle = pal.selected;
        ctx.fillRect(hx - HANDLE_PX / 2, hy - HANDLE_PX / 2, HANDLE_PX, HANDLE_PX);
      }
    });
  }

  private rimHandle(sx: number, sy: number, sr: number): [number, number] {
    return [sx + sr * Math.SQRT1_2, sy - sr * Math.SQRT1_2];
  }

  private hit(px: number, py: number): { mode: 'move' | 'radius'; key: number } | null {
    const sel = this.ed.selected();
    if (sel) {
      const [sx, sy] = this.vp.toScreen(sel.y, sel.z);
      const sr = sel.radius * this.vp.scale;
      const [hx, hy] = this.rimHandle(sx, sy, sr);
      const d = Math.hypot(px - sx, py - sy);
      if (Math.hypot(px - hx, py - hy) <= HANDLE_PX || Math.abs(d - sr) <= 4) {
        return { mode: 'radius', key: sel.key };
      }
    }
    let best: { key: number; d: number } | null = null;
    for (const a of this.ed.axles()) {
      const [sx, sy] = this.vp.toScreen(a.y, a.z);
      const d = Math.hypot(px - sx, py - sy);
      if (d <= a.radius * this.vp.scale && (!best || d < best.d)) best = { key: a.key, d };
    }
    return best ? { mode: 'move', key: best.key } : null;
  }

  fmtX(v: number): string {
    return v.toFixed(2).replace('-', '−');
  }

  setXFilter(which: 0 | 1, e: Event): void {
    const v = parseFloat((e.target as HTMLInputElement).value);
    const r = this.xRange();
    const cur = this.ed.xFilter() ?? [r.min, r.max];
    const next: [number, number] = which === 0 ? [Math.min(v, cur[1]), cur[1]] : [cur[0], Math.max(v, cur[0])];
    this.ed.xFilter.set(next[0] <= r.min && next[1] >= r.max ? null : next);
  }

  /** Close the x range popover on a click elsewhere. */
  outside(e: Event): void {
    if (this.xOpen() && !this.host.nativeElement.querySelector('.xr')?.contains(e.target as Node)) this.xOpen.set(false);
  }

  /** Blur after a click: a focused control would swallow the keyboard shortcuts. */
  setPoints(source: 'aggregate' | 'selected_frames', e: Event): void {
    this.settings.patchView({ aggregatePoints: source });
    (e.currentTarget as HTMLElement).blur();
  }

  setColor(e: Event): void {
    const t = e.target as HTMLSelectElement;
    this.settings.patchView({ colorBy: t.value as ColorBy });
    t.blur();
  }

  down(e: PointerEvent): void {
    const [px, py] = this.local(e);
    const [u, v] = this.vp.toWorld(px, py);
    const target = e.button === 0 ? this.hit(px, py) : null;
    this.canvas.setPointerCapture(e.pointerId);
    const a = target ? this.ed.axles().find((x) => x.key === target.key)! : null;
    const all = target?.mode === 'move' && (e.ctrlKey || e.metaKey);
    this.drag = {
      mode: all ? 'moveAll' : (target?.mode ?? 'pan'),
      key: target?.key ?? null,
      startAxles: this.ed.axles(),
      lastX: px, lastY: py, startU: u, startV: v,
      startY: a?.y ?? 0, startZ: a?.z ?? 0, moved: false,
    };
    if (target) {
      this.ed.select(target.key);
      this.ed.beginGesture();
    }
  }

  move(e: PointerEvent): void {
    const [px, py] = this.local(e);
    const [u, v] = this.vp.toWorld(px, py);
    this.ed.cursor.set([u, v]);
    const d = this.drag;
    if (!d) {
      const h = this.hit(px, py);
      this.cursorStyle.set(h ? (h.mode === 'radius' ? 'nesw-resize' : 'move') : 'crosshair');
      return;
    }
    d.moved ||= Math.hypot(px - d.lastX, py - d.lastY) > 2 || d.mode !== 'pan';
    if (d.mode === 'pan') {
      this.vp.pan(px - d.lastX, py - d.lastY);
      d.lastX = px;
      d.lastY = py;
      this.layerDirty = true;
      this.requestDraw();
    } else if (d.mode === 'moveAll') {
      this.ed.shiftAll(d.startAxles, u - d.startU);
    } else if (d.mode === 'move' && d.key !== null) {
      const dz = e.shiftKey ? 0 : v - d.startV;
      this.ed.updateAxle(d.key, { y: d.startY + (u - d.startU), z: d.startZ + dz }, true);
    } else if (d.mode === 'radius' && d.key !== null) {
      const a = this.ed.axles().find((x) => x.key === d.key);
      if (a) this.ed.updateAxle(d.key, { radius: Math.hypot(u - a.y, v - a.z) }, true);
    }
  }

  up(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    if (d.mode === 'pan' && !d.moved && e.button === 0) this.ed.select(null);
    if (d.mode !== 'pan') this.ed.endGesture();
    this.drag = null;
  }

  wheel(e: WheelEvent): void {
    e.preventDefault();
    const [px, py] = this.local(e);
    this.vp.zoomAt(px, py, Math.exp(-e.deltaY * 0.0015));
    this.layerDirty = true;
    this.requestDraw();
  }

  dbl(e: MouseEvent): void {
    const [px, py] = this.local(e);
    if (this.hit(px, py)) return;
    const [u] = this.vp.toWorld(px, py);
    this.ed.addAxle(u);
  }
}
