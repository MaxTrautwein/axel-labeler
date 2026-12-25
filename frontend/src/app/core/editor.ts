import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';

import { Api, errorMessage, isConflict, WithEtag } from './api';
import { AppState } from './app-state';
import { colorize } from './colors';
import { ConfirmService } from './dialog';
import { FramePointsStore } from './frame-points';
import { compareGt, gtPositions, prelabelDependsOnGt, statusAfterGtMark } from './gt';
import { History } from './history';
import {
  AxelLabels,
  AxelPrelabel,
  AxelVehicleClass,
  AxleType,
  EditAxle,
  GtMarkBy,
  LabelAxle,
  Points,
  PrelabelAxle,
  PrelabelSource,
  ReviewStatus,
  UNCERTAIN_FIELD,
  Uncertainty,
  VehicleClassEdit,
  VehicleResponse,
  VehicleSummary,
  prelabelSourceOf,
} from './models';
import { Notify } from './notify';
import { sameAxles } from './review';
import { SettingsStore } from './settings';
import { shortId } from './keys';
import { VehicleStore, effectiveClass } from './vehicles';

/** Typical wheel radius per vehicle class (m), for a new axle on a vehicle with no axles. */
const CLASS_RADIUS: Readonly<Record<string, number>> = {
  Phantom: 0.46, Pkw: 0.32, PkwAnh: 0.33, Lieferwagen: 0.34,
  Lkw: 0.49, LkwAnh: 0.47, Sattelkraftfahrzeuge: 0.49, Bus: 0.48,
};
const DEFAULT_DEPTH = 0.35;
const MIN_RADIUS = 0.05;
const MIN_Z = 0.01;
const MIN_DEPTH = 0.01;

export function round4(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Round geometry like the server does and keep the axle valid. */
export function normalizeAxle<T extends LabelAxle>(a: T): T {
  const radius = round4(Math.max(MIN_RADIUS, a.radius));
  const z = round4(Math.max(MIN_Z, a.z));
  let xMin = round4(a.x_min);
  let xMax = round4(a.x_max);
  if (xMax - xMin < MIN_DEPTH) xMin = round4(xMax - MIN_DEPTH);
  return { ...a, y: round4(a.y), z, radius, x_min: xMin, x_max: xMax };
}

export function stripKey(a: EditAxle): LabelAxle {
  const { key: _key, ...rest } = a;
  return rest;
}

/**
 * Move the other regular axles onto the GT spacing around the regular axle `anchorKey` (y only).
 * The front-to-back rank comes from `rankFrom` (the state before an edit, so a drag cannot reorder).
 * Regular axles beyond the GT count and lift axles stay. Null if the anchor has no GT position.
 */
export function snapToGt(
  axles: EditAxle[],
  anchorKey: number,
  values: number[],
  rankFrom: EditAxle[] = axles,
): EditAxle[] | null {
  const rank = rankFrom.filter((a) => a.type === 'axle').sort((a, b) => b.y - a.y).map((a) => a.key);
  const k = rank.indexOf(anchorKey);
  const anchor = axles.find((a) => a.key === anchorKey);
  if (!anchor || anchor.type !== 'axle' || k < 0 || k >= values.length) return null;
  const positions = gtPositions(anchor.y, values, k);
  const target = new Map(rank.slice(0, values.length).map((key, i) => [key, positions[i]]));
  return axles.map((a) => {
    const y = target.get(a.key);
    return y === undefined || a.key === anchorKey || a.type !== 'axle' ? a : normalizeAxle({ ...a, y });
  });
}

/** The radius of a new axle without others to go by: by vehicle class, else Phantom's. */
export function defaultRadius(vehicleClass: string | null | undefined): number {
  return vehicleClass && Object.hasOwn(CLASS_RADIUS, vehicleClass) ? CLASS_RADIUS[vehicleClass] : CLASS_RADIUS['Phantom'];
}

/**
 * A new axle at y. Without `radius`: the median of the other axles (else by vehicle class, see
 * defaultRadius); without `z`: on the ground (z = radius). Its depth is the median of the others,
 * else 0.35 m below the top `xTop` of the points (unknown: from 0 to 0.35 m).
 */
export function newAxleAt(
  axles: readonly LabelAxle[],
  y: number,
  z: number | null,
  radius: number | null,
  type: AxleType,
  xTop: number | null,
  vehicleClass: string | null,
): LabelAxle {
  const r = radius ?? median(axles.map((a) => a.radius)) ?? defaultRadius(vehicleClass);
  const xMin = median(axles.map((a) => a.x_min));
  const xMax = median(axles.map((a) => a.x_max));
  const top = xTop ?? DEFAULT_DEPTH;
  const [x0, x1] = xMin !== null && xMax !== null ? [xMin, xMax] : [top - DEFAULT_DEPTH, top];
  return normalizeAxle({
    type, y, z: z ?? r, radius: r, x_min: x0, x_max: x1, prelabel_index: null, uncertain_axle: false, uncertain_lift: false,
  });
}

/** All axles moved along the vehicle by dy (a rigid shift, e.g. into an unselected frame). */
export function shiftAxles(axles: EditAxle[], dy: number): EditAxle[] {
  return axles.map((a) => normalizeAxle({ ...a, y: a.y + dy }));
}

function snapshotOf(axles: LabelAxle[], review: { status: ReviewStatus; comment: string }): string {
  const sorted = axles.map((a) => ({
    type: a.type, y: a.y, z: a.z, radius: a.radius,
    x_min: a.x_min, x_max: a.x_max, prelabel_index: a.prelabel_index,
    uncertain_axle: !!a.uncertain_axle, uncertain_lift: !!a.uncertain_lift,
  })).sort((a, b) => b.y - a.y);
  return JSON.stringify({ axles: sorted, review: { status: review.status, comment: review.comment } });
}

@Injectable({ providedIn: 'root' })
export class EditorStore {
  private readonly api = inject(Api);
  private readonly app = inject(AppState);
  private readonly vehicles = inject(VehicleStore);
  private readonly notify = inject(Notify);
  private readonly settings = inject(SettingsStore);
  private readonly fp = inject(FramePointsStore);
  private readonly confirm = inject(ConfirmService);
  /** Why the last save failed (for the discard question). */
  private saveError = '';

  readonly id = signal<string | null>(null);
  /** Single frame of the vehicle being edited; null = the aggregate. */
  readonly frame = signal<number | null>(null);
  /** Summary of the open item (aggregate or frame). */
  readonly summary = signal<VehicleSummary | null>(null);
  readonly doc = signal<AxelLabels | null>(null);
  readonly etag = signal('');
  readonly axles = signal<EditAxle[]>([]);
  readonly review = signal<{ status: ReviewStatus; comment: string }>({ status: 'unreviewed', comment: '' });
  /** The points of the open item as loaded (the aggregate's own, or the frame's). */
  readonly loadedPoints = signal<Points | null>(null);
  readonly selectedKey = signal<number | null>(null);
  readonly stale = signal(false);
  readonly prelabelUpdated = signal(false);
  readonly warnings = signal<string[]>([]);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  readonly conflict = signal(false);

  // per-vehicle view state (the rest is in SettingsStore)
  readonly xFilter = signal<[number, number] | null>(null);
  /** Cursor position in the side view (y, z), used by keyboard "add". */
  readonly cursor = signal<[number, number] | null>(null);
  /** Incremented to ask the review panel to focus its comment field. */
  readonly focusComment = signal(0);
  /** Incremented to ask the side view to fit the whole vehicle. */
  readonly fitRequest = signal(0);

  private readonly history = new History<EditAxle[]>();
  readonly historyVersion = signal(0);
  private readonly savedSnapshot = signal('');
  private gestureStart: EditAxle[] | null = null;
  private nextKey = 1;
  private loadToken = 0;

  /**
   * A change of the vehicle's GT mark not saved yet (aggregate only): true marks the GT incorrect,
   * false removes the mark; null: none.
   */
  readonly gtMark = signal<boolean | null>(null);
  /** The review status before a pending mark changed it (put back if the mark is taken back). */
  private statusBeforeMark: ReviewStatus | null = null;
  /**
   * A review was given (OK, Not OK, Bad data) with the axles in view, not saved yet: the save stamps
   * the label file as checked for uncertain axles (only if it is not stamped yet).
   */
  readonly checkPending = signal(false);
  /** A verdict was given since the last save: an OK / Not OK it keeps holds for the axles as edited. */
  private verdictPending = false;

  readonly dirty = computed(
    () =>
      this.doc() !== null &&
      (this.gtMark() !== null || this.checkPending() || snapshotOf(this.axles(), this.review()) !== this.savedSnapshot()),
  );
  /**
   * The vehicle's GT mark as shown, with a pending change (`pending`); a single frame shows its
   * vehicle's (from its summary). Null: not marked.
   */
  readonly gtMarkShown = computed((): { by: GtMarkBy; reason: string; pending: boolean } | null => {
    const doc = this.doc();
    if (!doc) return null;
    if (this.frame() !== null) {
      const s = this.summary();
      return s?.gt_incorrect ? { by: s.gt_incorrect, reason: s.gt_incorrect_reason, pending: false } : null;
    }
    const pending = this.gtMark();
    const cur = doc.ground_truth_incorrect;
    if (pending === false) return null;
    if (pending === true && !cur) return { by: 'user', reason: '', pending: true };
    return cur ? { by: cur.by, reason: cur.reason ?? '', pending: false } : null;
  });
  /** The aggregate is shown with the points of its selected_frames.pcd (asked for, and loaded). */
  readonly showsSelectedFrames = computed(
    () =>
      this.frame() === null &&
      this.settings.view().aggregatePoints === 'selected_frames' &&
      this.fp.set() !== null &&
      this.fp.setOf() === this.id(),
  );
  /** The points all views show: the loaded ones, or those of selected_frames.pcd. */
  readonly points = computed(() => (this.showsSelectedFrames() ? this.fp.set()!.points : this.loadedPoints()));
  /** LUT index per point, shared by all views. */
  readonly pointColors = computed(() => {
    const s = this.settings.colorSpec();
    return colorize(this.points(), s.colorBy, s.scale);
  });
  /** Point size multiplier: the dense clouds (single frames, selected frames) have their own. */
  readonly pointSize = computed(() =>
    this.frame() === null && !this.showsSelectedFrames()
      ? this.settings.view().pointSize
      : this.settings.view().framePointSize,
  );
  readonly selected = computed(() => this.axles().find((a) => a.key === this.selectedKey()) ?? null);
  /** Front to back. */
  readonly sortedAxles = computed(() => [...this.axles()].sort((a, b) => b.y - a.y));
  readonly prelabelAxles = computed<PrelabelAxle[]>(() => this.doc()?.prelabel?.document.axles ?? []);
  /**
   * Where the imported prelabel comes from: the item's own prelabel file, or (aggregate only) the
   * prelabel of selected_frames.pcd. Null without an imported prelabel.
   */
  readonly prelabelSource = computed((): PrelabelSource | null => {
    const doc = this.doc();
    return doc ? prelabelSourceOf(doc) : null;
  });
  /** Aggregate only: the prelabel of selected_frames.pcd, compared and imported on request. */
  readonly selectedPrelabel = signal<AxelPrelabel | null>(null);
  /** The vehicle's class proposal (its `<uuid>.vehicle-class.json` when it was opened). */
  readonly classProposal = signal<AxelVehicleClass | null>(null);
  /** The class of the vehicle in effect (a frame has its vehicle's); null if unknown. */
  readonly vehicleClass = computed(() => {
    const s = this.summary();
    return s ? effectiveClass(s) : null;
  });
  /** A class decision is being saved. */
  readonly classSaving = signal(false);
  readonly selectedPrelabelAxles = computed<PrelabelAxle[]>(() => this.selectedPrelabel()?.axles ?? []);
  readonly gt = computed(() =>
    compareGt(
      this.doc()?.ground_truth?.axle_space,
      this.axles().filter((a) => a.type === 'axle').map((a) => a.y),
      this.app.config().gt_tolerance_m,
    ),
  );
  /** The regular axle the GT guide hangs on: the selected one if it has a GT position, else the front-most. */
  private readonly gtAnchor = computed(() => {
    const values = this.gt().values;
    const regular = this.sortedAxles().filter((a) => a.type === 'axle');
    if (!values || regular.length === 0) return null;
    const k = regular.findIndex((a) => a.key === this.selectedKey());
    const rank = k >= 0 && k < values.length ? k : 0;
    return { rank, axle: regular[rank], values };
  });
  /** Ghost positions of the GT axles around the anchor. */
  readonly gtGuide = computed(() => {
    const anchor = this.gtAnchor();
    if (!anchor) return null;
    const { rank, axle, values } = anchor;
    return { positions: gtPositions(axle.y, values, rank), z: axle.z, radius: axle.radius };
  });
  /** While on, moving a regular axle moves the others along at the GT spacing. */
  readonly followGt = signal(false);
  readonly canUndo = computed(() => (this.historyVersion(), this.history.canUndo));

  constructor() {
    // the aggregate shown with its selected frames: load them (cached per vehicle)
    effect(() => {
      const id = this.id();
      if (id && this.frame() === null && this.settings.view().aggregatePoints === 'selected_frames') {
        untracked(() => void this.fp.load(id));
      }
    });
  }
  readonly canRedo = computed(() => (this.historyVersion(), this.history.canRedo));

  // --- loading / saving ---------------------------------------------------------------------

  /**
   * Load a vehicle (frame null) or one of its single frames; saves pending changes of the current
   * item first. False if navigation must stop.
   */
  async load(id: string, frame: number | null = null): Promise<boolean> {
    if (this.id() === id && this.frame() === frame && this.doc() !== null) return true;
    if (this.dirty() && !(await this.save())) {
      const discard = await this.confirm.ask({
        title: 'Discard your changes?',
        text: `The changes to ${shortId(this.id() ?? '')} could not be saved: ${this.saveError.replace(/\.$/, '')}.`,
        cancel: 'Keep editing',
        confirm: 'Discard changes',
        danger: true,
      });
      if (!discard) return false;
    }
    const token = ++this.loadToken;
    this.loading.set(true);
    this.error.set(null);
    this.id.set(id);
    this.frame.set(frame);
    if (this.vehicles.framesOf() !== id) void this.vehicles.loadFrames(id);
    try {
      const [vehicle, points] = await Promise.all([this.api.vehicle(id, frame), this.api.points(id, frame)]);
      if (token !== this.loadToken) return true;
      this.loadedPoints.set(points);
      this.xFilter.set(null);
      this.apply(vehicle);
    } catch (err) {
      if (token !== this.loadToken) return true;
      this.doc.set(null);
      this.summary.set(null);
      this.loadedPoints.set(null);
      this.axles.set([]);
      this.selectedPrelabel.set(null);
      this.classProposal.set(null);
      this.error.set(errorMessage(err));
    } finally {
      if (token === this.loadToken) this.loading.set(false);
    }
    return true;
  }

  private apply(v: WithEtag<VehicleResponse>): void {
    const doc = v.body.doc;
    this.doc.set(doc);
    this.etag.set(v.etag);
    this.axles.set(doc.axles.map((a) => ({ ...a, key: this.nextKey++ })));
    this.review.set({ status: doc.review.status, comment: doc.review.comment });
    this.savedSnapshot.set(snapshotOf(doc.axles, doc.review));
    this.gtMark.set(null);
    this.checkPending.set(false);
    this.verdictPending = false;
    this.stale.set(v.body.stale);
    this.prelabelUpdated.set(v.body.prelabel_updated);
    this.warnings.set(v.body.warnings);
    this.selectedPrelabel.set(v.body.selected_prelabel ?? null);
    this.classProposal.set(v.body.vehicle_class_proposal ?? null);
    this.conflict.set(false);
    this.selectedKey.set(null);
    this.history.clear();
    this.historyVersion.update((n) => n + 1);
    this.summary.set(v.body.summary);
    this.vehicles.publish(v.body);
  }

  async save(): Promise<boolean> {
    const id = this.id();
    if (id === null || this.doc() === null || !this.dirty()) return true;
    this.saving.set(true);
    try {
      const mark = this.gtMark();
      const checked = this.checkPending();
      const edit = {
        axles: this.axles().map(stripKey), review: this.review(), ground_truth_incorrect: mark, uncertain_checked: checked || null,
      };
      let etag = this.etag();
      // the server resets an OK / Not OK that stays while the axles change; a verdict given with
      // the edit is a review of the new axles: write the axles first, then the review
      const disk = this.doc()!;
      const status = edit.review.status;
      if (this.verdictPending && (status === 'ok' || status === 'not_ok') && disk.review.status === status && !sameAxles(edit.axles, disk.axles)) {
        const first = await this.api.save(id, this.frame(), { axles: edit.axles, review: { status: 'unreviewed', comment: disk.review.comment } }, etag);
        etag = first.etag;
        this.doc.set(first.body.doc);
        this.etag.set(etag);
      }
      const r = await this.api.save(id, this.frame(), edit, etag);
      const doc = r.body.doc;
      this.doc.set(doc);
      this.etag.set(r.etag);
      this.review.set({ status: doc.review.status, comment: doc.review.comment });
      this.savedSnapshot.set(snapshotOf(doc.axles, doc.review));
      // a change of the mark made while saving stays pending
      if (this.gtMark() === mark) this.gtMark.set(null);
      if (doc.uncertain_checked_at) this.checkPending.set(false);
      this.verdictPending = false;
      this.summary.set(r.body.summary);
      this.vehicles.publish(r.body);
      return true;
    } catch (err) {
      if (isConflict(err)) this.conflict.set(true);
      this.saveError = errorMessage(err);
      this.notify.error(`Saving failed: ${this.saveError}`);
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  /**
   * A person's decision on the vehicle class (aggregates only), saved at once and on its own: only the
   * decision changes on disk; unsaved axle and review changes stay pending. False if it failed.
   */
  async setVehicleClass(edit: VehicleClassEdit): Promise<boolean> {
    const id = this.id();
    if (id === null || this.frame() !== null || this.doc() === null || this.classSaving()) return false;
    this.classSaving.set(true);
    try {
      const r = await this.api.setVehicleClass(id, edit, this.etag());
      if (this.id() !== id || this.frame() !== null) return true;
      this.doc.set(r.body.doc);
      this.etag.set(r.etag);
      this.summary.set(r.body.summary);
      this.vehicles.publish(r.body);
      return true;
    } catch (err) {
      this.notify.error(`Setting the class failed: ${errorMessage(err)}`);
      if (isConflict(err)) await this.refreshClass(id);
      return false;
    } finally {
      this.classSaving.set(false);
    }
  }

  /** After a conflict: the current proposal, and the label file if it changed (unless edited here). */
  private async refreshClass(id: string): Promise<void> {
    try {
      const v = await this.api.vehicle(id, null);
      if (this.id() !== id || this.frame() !== null) return;
      this.classProposal.set(v.body.vehicle_class_proposal ?? null);
      this.vehicles.publish({ summary: null, vehicle: v.body.vehicle });
      if (v.etag === this.etag()) this.summary.set(v.body.summary);
      else if (this.dirty()) this.conflict.set(true);
      else this.apply(v);
    } catch (err) {
      this.notify.error(errorMessage(err));
    }
  }

  async reloadFromDisk(): Promise<void> {
    const id = this.id();
    if (id === null) return;
    try {
      this.apply(await this.api.vehicle(id, this.frame()));
    } catch (err) {
      this.notify.error(errorMessage(err));
    }
  }

  /** Resolve a conflict by writing the local state over the file on disk. */
  async overwrite(): Promise<void> {
    const id = this.id();
    if (id === null) return;
    try {
      const v = await this.api.vehicle(id, this.frame());
      this.doc.set(v.body.doc);
      this.etag.set(v.etag);
      this.savedSnapshot.set(snapshotOf(v.body.doc.axles, v.body.doc.review));
      this.conflict.set(false);
      await this.save();
    } catch (err) {
      this.notify.error(errorMessage(err));
    }
  }

  /** Import a prelabel file (again); by default the one the current prelabel comes from. */
  async reimport(keepAxles: boolean, source: PrelabelSource = this.prelabelSource() ?? 'own'): Promise<void> {
    const id = this.id();
    if (id === null || !(await this.save())) return;
    const selected = source === 'selected_frames';
    try {
      this.apply(await this.api.reimport(id, this.frame(), keepAxles, selected));
      const what = selected ? 'Selected-frames prelabel' : 'Prelabel';
      this.notify.info(keepAxles ? `${what}: reference updated` : `${what} imported`);
    } catch (err) {
      this.notify.error(errorMessage(err));
    }
  }

  async acceptPcd(): Promise<void> {
    const id = this.id();
    if (id === null || !(await this.save())) return;
    try {
      this.apply(await this.api.acceptPcd(id, this.frame()));
    } catch (err) {
      this.notify.error(errorMessage(err));
    }
  }

  // --- edit history ---------------------------------------------------------------------------

  private commit(next: EditAxle[]): void {
    this.history.push(this.axles());
    this.axles.set(next);
    this.historyVersion.update((n) => n + 1);
  }

  beginGesture(): void {
    this.gestureStart = this.axles();
  }

  endGesture(): void {
    if (this.gestureStart !== null && this.gestureStart !== this.axles()) {
      this.history.push(this.gestureStart);
      this.historyVersion.update((n) => n + 1);
    }
    this.gestureStart = null;
  }

  undo(): void {
    const prev = this.history.undo(this.axles());
    if (prev) this.restore(prev);
  }

  redo(): void {
    const next = this.history.redo(this.axles());
    if (next) this.restore(next);
  }

  private restore(axles: EditAxle[]): void {
    this.axles.set(axles);
    if (!axles.some((a) => a.key === this.selectedKey())) this.selectedKey.set(null);
    this.historyVersion.update((n) => n + 1);
  }

  // --- axle edits -----------------------------------------------------------------------------

  private patched(key: number, patch: Partial<LabelAxle>): EditAxle[] {
    return this.axles().map((a) => (a.key === key ? normalizeAxle({ ...a, ...patch }) : a));
  }

  /** Shift all axles of `from` (the state at the start of a drag) by dy; part of a gesture. */
  shiftAll(from: EditAxle[], dy: number): void {
    this.axles.set(shiftAxles(from, dy));
  }

  /** Replace the axles of the open frame by the aggregate's current axles (one undo step). */
  async copyFromAggregate(): Promise<void> {
    const id = this.id();
    const frame = this.frame();
    if (id === null || frame === null) return;
    try {
      const v = await this.api.vehicle(id, null);
      if (this.id() !== id || this.frame() !== frame) return;
      this.vehicles.publish({ summary: null, vehicle: v.body.vehicle });
      const axles = v.body.doc.axles;
      if (axles.length === 0) {
        this.notify.info('The aggregate has no axles yet');
        return;
      }
      // prelabel_index refers to the aggregate's prelabel, not to this frame's
      this.commit(axles.map((a) => ({ ...a, prelabel_index: null, key: this.nextKey++ })));
      this.selectedKey.set(null);
      this.notify.info(`Copied ${axles.length} axle(s) from the aggregate`);
    } catch (err) {
      this.notify.error(`Copy from aggregate: ${errorMessage(err)}`);
    }
  }

  /** transient = part of a drag gesture (one undo step per gesture). */
  updateAxle(key: number, patch: Partial<LabelAxle>, transient = false): void {
    let next = this.patched(key, patch);
    const values = this.gt().values;
    if (patch.y !== undefined && this.followGt() && values) {
      next = snapToGt(next, key, values, this.axles()) ?? next;
    }
    if (transient) this.axles.set(next);
    else this.commit(next);
  }

  select(key: number | null): void {
    this.selectedKey.set(key);
  }

  selectByIndex(index: number): void {
    const a = this.sortedAxles()[index];
    if (a) this.selectedKey.set(a.key);
  }

  private newAxle(y: number, z: number | null, radius: number | null, type: AxleType = 'axle'): EditAxle {
    const xTop = this.points()?.bounds.xMax ?? null;
    return { key: this.nextKey++, ...newAxleAt(this.axles(), y, z, radius, type, xTop, this.vehicleClass()) };
  }

  addAxle(y: number, z: number | null = null): void {
    const a = this.newAxle(y, z, null);
    this.commit([...this.axles(), a]);
    this.selectedKey.set(a.key);
    void this.autodepth(a.key, true);
  }

  /** Add an axle at the cursor in the side view, else in the middle of the points. */
  addAtCursor(): void {
    const c = this.cursor();
    const b = this.points()?.bounds;
    this.addAxle(c ? c[0] : b ? (b.yMin + b.yMax) / 2 : 0);
  }

  deleteSelected(): void {
    const key = this.selectedKey();
    if (key === null) return;
    this.commit(this.axles().filter((a) => a.key !== key));
    this.selectedKey.set(null);
  }

  toggleType(): void {
    const a = this.selected();
    if (a) this.updateAxle(a.key, { type: a.type === 'axle' ? 'lift_axle' : 'axle' });
  }

  /** Set or take off an uncertainty mark of the selected axle (or of the axle `key`). */
  toggleUncertain(which: Uncertainty, key: number | null = this.selectedKey()): void {
    const a = this.axles().find((x) => x.key === key);
    const field = UNCERTAIN_FIELD[which];
    if (a) this.updateAxle(a.key, { [field]: !a[field] });
  }

  nudge(dy: number, dz: number): void {
    const a = this.selected();
    if (a) this.updateAxle(a.key, { y: a.y + dy, z: a.z + dz });
  }

  resize(dr: number): void {
    const a = this.selected();
    if (a) this.updateAxle(a.key, { radius: a.radius + dr });
  }

  /** Fit x_min/x_max from the points. quiet: no message if it fails (e.g. right after adding). */
  async autodepth(key: number | null = this.selectedKey(), quiet = false): Promise<void> {
    const id = this.id();
    const a = this.axles().find((x) => x.key === key);
    if (id === null || !a) return;
    try {
      const frame = this.frame();
      const fit = await this.api.autodepth(id, frame, a.y, a.z, a.radius, this.showsSelectedFrames());
      if (this.id() !== id || this.frame() !== frame || !this.axles().some((x) => x.key === a.key)) return;
      this.updateAxle(a.key, { x_min: fit.x_min, x_max: fit.x_max });
      if (fit.warning) this.notify.info(`Depth: ${fit.warning}`);
    } catch (err) {
      if (!quiet) this.notify.error(`Depth fit: ${errorMessage(err)}`);
    }
  }

  /** Move the other regular axles onto the GT guide (nothing is added). */
  snapGt(): void {
    const anchor = this.gtAnchor();
    const next = anchor ? snapToGt(this.axles(), anchor.axle.key, anchor.values) : null;
    if (next) this.commit(next);
  }

  /** Place regular axles at the ground-truth spacing, anchored like the GT guide; adds missing ones. */
  fillFromGt(): void {
    const values = this.gt().values;
    if (!values) return;
    const regular = this.sortedAxles().filter((a) => a.type === 'axle');
    const anchor = this.gtAnchor();
    const front = this.points()?.bounds.yMax ?? 0;
    const r = anchor?.axle.radius ?? defaultRadius(this.vehicleClass());
    const z = anchor?.axle.z ?? r;
    const positions = anchor ? gtPositions(anchor.axle.y, values, anchor.rank) : gtPositions(front - 1.0, values);
    const moved = new Map<number, number>();
    const added: EditAxle[] = [];
    positions.forEach((y, i) => {
      if (regular[i]) moved.set(regular[i].key, y);
      else added.push(this.newAxle(y, z, r));
    });
    const next = this.axles()
      .map((a) => (moved.has(a.key) ? normalizeAxle({ ...a, y: moved.get(a.key)! }) : a))
      .concat(added);
    this.commit(next);
    for (const a of added) void this.autodepth(a.key, true);
  }

  /**
   * Prelabel axle `index` as an edit axle. Without prelabel depth the depth of `current` is kept;
   * a new axle then gets a placeholder depth and needsFit.
   */
  private fromPrelabel(index: number, current?: EditAxle): { axle: EditAxle; needsFit: boolean } {
    const p = this.prelabelAxles()[index];
    const hasDepth = p.x_min != null && p.x_max != null;
    const base = current ?? this.newAxle(p.y, p.z, p.radius, p.type);
    const axle = normalizeAxle({
      ...base,
      type: p.type, y: p.y, z: p.z, radius: p.radius, prelabel_index: index,
      x_min: hasDepth ? p.x_min! : base.x_min,
      x_max: hasDepth ? p.x_max! : base.x_max,
    });
    return { axle, needsFit: !hasDepth && !current };
  }

  revertToPrelabel(key: number): void {
    const a = this.axles().find((x) => x.key === key);
    if (a?.prelabel_index == null || !this.prelabelAxles()[a.prelabel_index]) return;
    const { axle } = this.fromPrelabel(a.prelabel_index, a);
    this.commit(this.axles().map((x) => (x.key === key ? axle : x)));
  }

  /** Re-add a prelabel axle that was deleted. */
  restorePrelabelAxle(index: number): void {
    if (!this.prelabelAxles()[index]) return;
    const { axle, needsFit } = this.fromPrelabel(index);
    this.commit([...this.axles(), axle]);
    this.selectedKey.set(axle.key);
    if (needsFit) void this.autodepth(axle.key, true);
  }

  /** Discard all axle edits: exactly the prelabel axles again (one undo step). */
  revertAllToPrelabel(): void {
    if (!this.doc()?.prelabel) return;
    const current = new Map<number, EditAxle>();
    for (const a of this.axles()) {
      if (a.prelabel_index != null && !current.has(a.prelabel_index)) current.set(a.prelabel_index, a);
    }
    const restored = this.prelabelAxles().map((_, i) => this.fromPrelabel(i, current.get(i)));
    this.commit(restored.map((r) => r.axle));
    this.selectedKey.set(null);
    for (const r of restored) if (r.needsFit) void this.autodepth(r.axle.key, true);
  }

  // --- review ---------------------------------------------------------------------------------

  /**
   * A person reviews the open item: a verdict (not Unreviewed) also checks its axles for uncertain
   * ones (stamped with the next save, if not yet).
   */
  setReviewStatus(status: ReviewStatus): void {
    this.setStatus(status);
    this.verdictPending = status !== 'unreviewed';
    this.checkPending.set(status !== 'unreviewed' && !this.doc()?.uncertain_checked_at);
  }

  private setStatus(status: ReviewStatus): void {
    this.review.update((r) => ({ ...r, status }));
  }

  setComment(comment: string): void {
    this.review.update((r) => ({ ...r, comment }));
  }

  /**
   * Mark the vehicle's GT incorrect (or remove the mark); aggregates only, saved with the labels.
   * Marking makes unreviewed or OK labels of a prelabel that depends on the GT Not OK (as the
   * server does); taking a pending mark back puts the status back.
   */
  markGt(mark: boolean): void {
    const doc = this.doc();
    if (!doc || this.frame() !== null) return;
    const saved = !!doc.ground_truth_incorrect;
    const pending = this.gtMark();
    this.gtMark.set(mark === saved ? null : mark);
    if (mark && !saved && pending !== true) {
      const status = this.review().status;
      this.statusBeforeMark = status;
      this.setStatus(statusAfterGtMark(status, prelabelDependsOnGt(doc)));
    } else if (!mark && pending === true && this.statusBeforeMark !== null) {
      this.setStatus(this.statusBeforeMark);
      this.statusBeforeMark = null;
    }
  }
}
