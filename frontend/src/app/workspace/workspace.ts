import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { AxleStrip } from '../axle-strip/axle-strip';
import { AppState } from '../core/app-state';
import { EditorStore } from '../core/editor';
import { Icon } from '../core/icon';
import { itemCommands, splitKey } from '../core/keys';
import { PHONE_QUERY, mediaSignal } from '../core/media';
import { ReviewStatus } from '../core/models';
import { SettingsStore } from '../core/settings';
import { VehicleFilter, VehicleStore, effectiveClass, filterFromParams, filterToParams } from '../core/vehicles';
import { viewCommands } from '../core/viewer';
import { AxleTable } from '../panels/axle-table';
import { ComparePanel } from '../panels/compare-panel';
import { ClassPanel } from '../panels/class-panel';
import { GtPanel } from '../panels/gt-panel';
import { PrelabelPanel } from '../panels/prelabel-panel';
import { ReviewPanel } from '../panels/review-panel';
import { SectionView } from '../section-view/section-view';
import { SideView } from '../side-view/side-view';
import { VehicleList } from '../vehicle-list/vehicle-list';
import { View3d } from '../view-3d/view-3d';

/** The panes of a phone screen: the vehicle list, the views, the label panels. */
type Pane = 'list' | 'view' | 'labels';

@Component({
  selector: 'app-workspace',
  imports: [RouterLink, Icon, VehicleList, SideView, SectionView, View3d, AxleStrip, AxleTable, ClassPanel, ComparePanel, GtPanel, PrelabelPanel, ReviewPanel],
  host: { '(window:keydown)': 'key($event)' },
  templateUrl: './workspace.html',
  styleUrl: './workspace.css',
})
export class Workspace {
  readonly ed = inject(EditorStore);
  private readonly app = inject(AppState);
  readonly vehicles = inject(VehicleStore);
  readonly settings = inject(SettingsStore);
  readonly view = this.settings.view;
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  /** A phone screen: one pane at a time (the collapse settings of the columns do not apply). */
  readonly onPhone = mediaSignal(PHONE_QUERY);
  readonly panes = [
    { id: 'list', label: 'Vehicles' },
    { id: 'view', label: 'View' },
    { id: 'labels', label: 'Labels' },
  ] as const;
  /** The pane shown on a phone: the views if a vehicle is open, else the list. */
  readonly phonePane = signal<Pane>(this.route.snapshot.paramMap.has('id') || this.ed.id() ? 'view' : 'list');
  /** The open vehicle in the viewer (the link keeps the list filter of the address). */
  readonly viewerLink = computed(() => {
    const id = this.ed.id();
    return id ? viewCommands(id, this.ed.frame()) : ['/view'];
  });

  /** Route parameters (`/v/:day/:id`, `/v/:day/:id/f/:frame`). */
  readonly day = input<string | undefined>();
  readonly id = input<string | undefined>();
  readonly frame = input<string | undefined>();
  /** The routed vehicle key `<day>/<id>`. */
  private readonly routedKey = computed(() => {
    const day = this.day();
    const id = this.id();
    return day && id ? `${day}/${id}` : undefined;
  });
  /** Title of the open vehicle: its id (the day is in the caption). */
  readonly title = computed(() => {
    const key = this.ed.id();
    return key ? splitKey(key).id : null;
  });
  private readonly frameIndex = computed(() => {
    const f = this.frame();
    return f !== undefined && /^\d+$/.test(f) ? Number(f) : null;
  });

  /** Caption under the ID: aggregate or frame, vehicle class, point count. */
  readonly caption = computed(() => {
    if (!this.ed.id()) return '';
    const s = this.ed.summary();
    const f = this.ed.frame();
    const parts = [splitKey(this.ed.id()!).day, f === null ? 'Aggregate' : `Frame ${f} · ${s?.selected ? 'selected' : 'unselected'}`];
    const cls = s ? effectiveClass(s) : null;
    if (cls) parts.push(s!.vehicle_class_set !== null && cls !== s!.vehicle_class ? `${cls} (DB: ${s!.vehicle_class ?? 'none'})` : cls);
    const p = this.ed.points();
    if (p) parts.push(`${p.count.toLocaleString('en-US')} points` + (this.ed.showsSelectedFrames() ? ' (selected frames)' : ''));
    return parts.join(' · ');
  });

  readonly tabs = [
    { id: 'section', label: 'Section (depth)', title: 'Cross-section of the selected axle: set its depth (x_min, x_max)' },
    { id: '3d', label: '3D', title: 'The points and axles in 3D, to check' },
    { id: 'axles', label: 'Axle close-ups', title: 'Close-up of each axle from the selected single frames (aggregate only)' },
  ] as const;

  /** What the mouse does in the lower view. */
  readonly tabCaption = computed(() => {
    switch (this.bottomTab()) {
      case 'section': {
        const i = this.ed.sortedAxles().findIndex((a) => a.key === this.ed.selectedKey());
        return i < 0 ? 'Select an axle to set its depth' : `Axle ${i + 1} · drag the edges to set the wheel-set depth`;
      }
      case '3d':
        return 'Drag to rotate · right-drag to pan · wheel to zoom';
      case 'axles':
        return 'Wheel to zoom · drag to pan · click to select · double-click to fit';
    }
  });

  /** The selected axle's index in `ed.axles()` (for the 3D view; -1: none). */
  readonly selectedIndex = computed(() => this.ed.axles().findIndex((a) => a.key === this.ed.selectedKey()));

  /** The bottom view shown: the axle close-ups are for the aggregate only (a frame shows the section). */
  readonly bottomTab = computed(() => {
    const t = this.view().bottomTab;
    return t === 'axles' && this.ed.frame() !== null ? 'section' : t;
  });

  constructor() {
    const q = this.route.snapshot.queryParamMap;
    this.vehicles.filter.set(filterFromParams((k) => q.get(k)));
    if (this.vehicles.all().length === 0) void this.vehicles.refresh();

    effect(() => {
      const key = this.routedKey();
      const frame = this.frameIndex();
      untracked(() => {
        if (key) void this.open(key, frame);
      });
    });
  }

  private commands(key: string, frame: number | null): (string | number)[] {
    return itemCommands(key, frame);
  }

  /** Navigate to a vehicle (frame null) or one of its frames; pending changes are saved first. */
  async go(id: string | null, frame: number | null = null): Promise<void> {
    if (!id) return;
    // on a phone a vehicle picked in the list is shown at once
    if (this.onPhone()) this.phonePane.set('view');
    if (id === this.ed.id() && frame === this.ed.frame()) return;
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

  toggleRight(): void {
    this.settings.patchView({ rightCollapsed: !this.view().rightCollapsed });
  }

  key(e: KeyboardEvent): void {
    const t = e.target as HTMLElement;
    // not while typing, nor while a dialog is open
    if (t.closest('input, textarea, select, [contenteditable="true"]') || document.querySelector('[aria-modal="true"]')) return;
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
    else if (k === 'a') this.ed.addAtCursor();
    else if (k === 'Delete' || k === 'Backspace') this.ed.deleteSelected();
    else if (k === 't') this.ed.toggleType();
    // by Shift, not by case: Caps Lock does not turn one mark into the other
    else if (k === 'u' || k === 'U') this.ed.toggleUncertain(e.shiftKey ? 'lift' : 'axle');
    else if (k === 'g') this.ed.snapGt();
    else if (k === 'd') void this.ed.autodepth();
    else if (k === 'p') this.settings.patchView({ showPrelabel: !this.view().showPrelabel });
    else if (k === 'P') this.settings.patchView({ showSelectedPrelabel: !this.view().showSelectedPrelabel });
    else if (k === 'l') this.toggleLeft();
    else if (k === 'r') this.toggleRight();
    else if (k === 's') this.toggleAggregatePoints();
    else if (k === 'f') this.ed.fitRequest.update((n) => n + 1);
    else if (k === 'o') void this.review('ok');
    else if (k === 'n') void this.review('not_ok');
    else if (k === 'b') void this.review('bad_data');
    else if (k === ',') this.stepFrame(-1);
    else if (k === '.') this.stepFrame(1);
    else if (k === 'Escape') this.ed.select(null);
    else if (k === '?') this.app.shortcutsOpen.set(true);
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
