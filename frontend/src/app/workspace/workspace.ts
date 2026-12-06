import { Component, computed, effect, inject, input, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { AxleStrip } from '../axle-strip/axle-strip';
import { EditorStore } from '../core/editor';
import { FramePointsStore } from '../core/frame-points';
import { Icon } from '../core/icon';
import { ReviewStatus } from '../core/models';
import { SettingsStore } from '../core/settings';
import { VehicleFilter, VehicleStore, filterFromParams, filterToParams } from '../core/vehicles';
import { AxleTable } from '../panels/axle-table';
import { ComparePanel } from '../panels/compare-panel';
import { GtPanel } from '../panels/gt-panel';
import { PrelabelPanel } from '../panels/prelabel-panel';
import { ReviewPanel } from '../panels/review-panel';
import { SectionView } from '../section-view/section-view';
import { SideView } from '../side-view/side-view';
import { VehicleList } from '../vehicle-list/vehicle-list';
import { View3d } from '../view-3d/view-3d';

@Component({
  selector: 'app-workspace',
  imports: [Icon, VehicleList, SideView, SectionView, View3d, AxleStrip, AxleTable, ComparePanel, GtPanel, PrelabelPanel, ReviewPanel],
  host: { '(window:keydown)': 'key($event)' },
  templateUrl: './workspace.html',
  styleUrl: './workspace.css',
})
export class Workspace {
  readonly ed = inject(EditorStore);
  readonly fp = inject(FramePointsStore);
  readonly vehicles = inject(VehicleStore);
  readonly settings = inject(SettingsStore);
  readonly view = this.settings.view;
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  /** Route parameters (`/v/:id`, `/v/:id/f/:frame`). */
  readonly id = input<string | undefined>();
  readonly frame = input<string | undefined>();
  private readonly frameIndex = computed(() => {
    const f = this.frame();
    return f !== undefined && /^\d+$/.test(f) ? Number(f) : null;
  });

  /** ` · 16,828 pts` of the loaded point cloud, for the frame label. */
  readonly pointCount = computed(() => {
    const p = this.ed.points();
    return p ? ` · ${p.count.toLocaleString('en-US')} pts` : '';
  });

  /** The bottom view shown: the axle close-ups are for the aggregate only (a frame shows the section). */
  readonly bottomTab = computed(() => {
    const t = this.view().bottomTab;
    return t === 'axles' && this.ed.frame() !== null ? 'section' : t;
  });

  readonly xRange = computed(() => {
    const b = this.ed.points()?.bounds;
    return b ? { min: b.xMin, max: b.xMax } : { min: 0, max: 1 };
  });

  constructor() {
    const q = this.route.snapshot.queryParamMap;
    this.vehicles.filter.set(filterFromParams((k) => q.get(k)));
    if (this.vehicles.all().length === 0) void this.vehicles.refresh();

    effect(() => {
      const id = this.id();
      const frame = this.frameIndex();
      untracked(() => {
        if (id) void this.open(id, frame);
      });
    });
  }

  private commands(id: string, frame: number | null): (string | number)[] {
    return frame === null ? ['/v', id] : ['/v', id, 'f', frame];
  }

  /** Navigate to a vehicle (frame null) or one of its frames; pending changes are saved first. */
  async go(id: string | null, frame: number | null = null): Promise<void> {
    if (!id || (id === this.ed.id() && frame === this.ed.frame())) return;
    if (this.ed.dirty() && !(await this.ed.save())) return;
    await this.router.navigate(this.commands(id, frame), { queryParamsHandling: 'preserve' });
  }

  /** Load the routed item; if its unsaved predecessor must not be left, go back to it. */
  private async open(id: string, frame: number | null): Promise<void> {
    const previous = this.ed.id();
    const previousFrame = this.ed.frame();
    if (!(await this.ed.load(id, frame)) && previous) {
      await this.router.navigate(this.commands(previous, previousFrame), { queryParamsHandling: 'preserve', replaceUrl: true });
    }
  }

  /** Previous / next item of the open vehicle in the list (the aggregate, then the listed frames with a PCD). */
  stepFrame(delta: number): void {
    const id = this.ed.id();
    if (!id || this.vehicles.framesOf() !== id) return;
    const items = this.vehicles.frameOrder();
    const i = items.indexOf(this.ed.frame());
    const j = i + delta;
    if (i >= 0 && j >= 0 && j < items.length) void this.go(id, items[j]);
  }

  filterChanged(f: VehicleFilter): void {
    void this.router.navigate([], { queryParams: filterToParams(f), queryParamsHandling: 'merge', replaceUrl: true });
  }

  next(delta: number): void {
    void this.go(this.vehicles.neighbour(this.ed.id(), delta));
  }

  setXFilter(which: 0 | 1, e: Event): void {
    const v = parseFloat((e.target as HTMLInputElement).value);
    const r = this.xRange();
    const cur = this.ed.xFilter() ?? [r.min, r.max];
    const next: [number, number] = which === 0 ? [Math.min(v, cur[1]), cur[1]] : [cur[0], Math.max(v, cur[0])];
    this.ed.xFilter.set(next[0] <= r.min && next[1] >= r.max ? null : next);
  }

  addAtCursor(): void {
    const c = this.ed.cursor();
    const b = this.ed.points()?.bounds;
    this.ed.addAxle(c ? c[0] : b ? (b.yMin + b.yMax) / 2 : 0);
  }

  async review(status: Exclude<ReviewStatus, 'unreviewed'>): Promise<void> {
    this.ed.setReviewStatus(status);
    if (status === 'ok') await this.ed.save();
    else this.ed.focusComment.update((n) => n + 1); // say what is wrong
  }

  /** Show the aggregate with its own points or with those of selected_frames.pcd. */
  setAggregatePoints(source: 'aggregate' | 'selected_frames'): void {
    this.settings.patchView({ aggregatePoints: source });
  }

  toggleAggregatePoints(): void {
    if (this.ed.frame() !== null) return;
    this.setAggregatePoints(this.view().aggregatePoints === 'aggregate' ? 'selected_frames' : 'aggregate');
  }

  toggleLeft(): void {
    this.settings.patchView({ leftCollapsed: !this.view().leftCollapsed });
  }

  key(e: KeyboardEvent): void {
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select, [contenteditable="true"]')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const big = e.shiftKey ? 10 : 1;
    const k = e.key;
    let handled = true;
    if (ctrl && k.toLowerCase() === 's') void this.ed.save();
    else if (ctrl && k.toLowerCase() === 'z' && e.shiftKey) this.ed.redo();
    else if (ctrl && k.toLowerCase() === 'z') this.ed.undo();
    else if (ctrl && k.toLowerCase() === 'y') this.ed.redo();
    else if (ctrl || e.altKey) handled = false;
    else if (k === 'PageDown') this.next(1);
    else if (k === 'PageUp') this.next(-1);
    else if (k === 'a') this.addAtCursor();
    else if (k === 'Delete' || k === 'Backspace') this.ed.deleteSelected();
    else if (k === 't') this.ed.toggleType();
    else if (k === 'g') this.ed.snapGt();
    else if (k === 'd') void this.ed.autodepth();
    else if (k === 'p') this.settings.patchView({ showPrelabel: !this.view().showPrelabel });
    else if (k === 'P') this.settings.patchView({ showSelectedPrelabel: !this.view().showSelectedPrelabel });
    else if (k === 'l') this.toggleLeft();
    else if (k === 's') this.toggleAggregatePoints();
    else if (k === 'f') this.ed.fitRequest.update((n) => n + 1);
    else if (k === 'o') void this.review('ok');
    else if (k === 'n') void this.review('not_ok');
    else if (k === 'b') void this.review('bad_data');
    else if (k === ',') this.stepFrame(-1);
    else if (k === '.') this.stepFrame(1);
    else if (k === 'Escape') this.ed.select(null);
    // arrows nudge the selected axle; without a selection ←/→ step through the vehicle's frames
    // and ↑/↓ switch vehicles (no auto-repeat: every switch reads a PCD from the share)
    else if (k.startsWith('Arrow') && !this.ed.selected()) {
      const horizontal = k === 'ArrowLeft' || k === 'ArrowRight';
      if (e.repeat) handled = true; // swallowed
      else if (horizontal) this.stepFrame(k === 'ArrowRight' ? 1 : -1);
      else this.next(k === 'ArrowDown' ? 1 : -1);
    } else if (k === 'ArrowLeft') this.ed.nudge(-0.01 * big, 0);
    else if (k === 'ArrowRight') this.ed.nudge(0.01 * big, 0);
    else if (k === 'ArrowUp') this.ed.nudge(0, 0.01 * big);
    else if (k === 'ArrowDown') this.ed.nudge(0, -0.01 * big);
    else if (k === '[' || k === '{') this.ed.resize(-0.01 * big);
    else if (k === ']' || k === '}') this.ed.resize(0.01 * big);
    else if (/^[1-9]$/.test(k)) this.ed.selectByIndex(Number(k) - 1);
    else handled = false;
    if (handled) e.preventDefault();
  }
}
