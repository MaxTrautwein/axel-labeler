// The phone edit: built-in scopes, a working copy of the open vehicle's axles, the session.
import { Injectable, computed, signal } from '@angular/core';

import { newAxleAt, normalizeAxle, stripKey } from './editor';
import { History } from './history';
import { EditAxle, LabelAxle, UNCERTAIN_FIELD, Uncertainty, VehicleSummary } from './models';
import { CardSession, loadReviewPrefs, parseFilter, sameAxles, saveReviewPrefs } from './review';
import { EMPTY_FILTER, VehicleFilter, filterToParams } from './vehicles';

/** `all`: a move takes all axles along (y and z); `one`: only the axle moved. */
export type MoveMode = 'all' | 'one';

/** What to fix, how axles move by default, and the vehicles it takes by default. */
export interface EditScope {
  id: string;
  name: string;
  move: MoveMode;
  hint: string;
  filter: VehicleFilter;
}

export const EDIT_SCOPES: readonly EditScope[] = [
  {
    // the GT is right (or missing), the axles are off as a whole
    id: 'fix-not-ok', name: 'Fix Not OK', move: 'all',
    hint: 'The axles are off as a whole: they move together, along the vehicle and up or down.',
    filter: { ...EMPTY_FILTER, review: ['not_ok'], gt: ['match', 'mismatch', 'missing', 'invalid'] },
  },
  {
    // the GT spacing is wrong, so a prelabel that depends on it placed the axles by a wrong spacing
    id: 'fix-bad-gt', name: 'Fix bad GT', move: 'one',
    hint: 'The GT spacing is wrong: add, delete and move the axles one by one.',
    filter: { ...EMPTY_FILTER, review: ['not_ok', 'unreviewed'], gt: ['incorrect'] },
  },
  {
    // the OK vehicles reviewed before the uncertainty marks existed: mark the doubtful axles
    id: 'check-uncertain', name: 'Check for uncertain axles', move: 'one',
    hint: 'Mark the axles you are unsure of, then Save + OK (also when none needs a mark).',
    filter: { ...EMPTY_FILTER, review: ['ok'], flag: ['uncertain_unchecked'] },
  },
  {
    // the vehicles with marked axles, to look at them again
    id: 'review-uncertain', name: 'Review uncertain axles', move: 'one',
    hint: 'Confirm with Save + OK, take a mark off, or fix the axle.',
    filter: { ...EMPTY_FILTER, flag: ['uncertain_axle', 'uncertain_lift'] },
  },
];

export function findEditScope(id: string | null): EditScope | null {
  return EDIT_SCOPES.find((s) => s.id === id) ?? null;
}

/** Identifies an edit session: the scope and the filter its queue was taken with. */
export function editSignature(scope: EditScope, filter: VehicleFilter): string {
  return JSON.stringify(['edit', scope.id, filterToParams(filter)]);
}

// --- choices of the start screen, stored per browser -------------------------------------------

export interface EditPrefs {
  /** The scope chosen last. */
  scope: string;
  /** Per scope id: the vehicles last chosen for it, if they differ from its default. */
  filters: Record<string, VehicleFilter>;
  /** A drag keeps to the direction it starts in (along the vehicle, or up and down). */
  axisLock: boolean;
}

export const EDIT_PREFS_KEY = 'axel-labler.edit.v1';
/** Separate from the review's, so a vehicle skipped here does not move up in a review queue. */
export const EDIT_SKIPS_KEY = 'axel-labler.edit.skips.v1';

/** Stored JSON over the defaults; unknown scopes are dropped. */
export function parseEditPrefs(raw: unknown): EditPrefs {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const scope = typeof r['scope'] === 'string' && findEditScope(r['scope']) ? r['scope'] : EDIT_SCOPES[0].id;
  const filters: Record<string, VehicleFilter> = {};
  const raws = r['filters'] && typeof r['filters'] === 'object' ? (r['filters'] as Record<string, unknown>) : {};
  for (const [id, f] of Object.entries(raws)) if (findEditScope(id)) filters[id] = parseFilter(f);
  return { scope, filters, axisLock: r['axisLock'] === true };
}

export function serializeEditPrefs(p: EditPrefs): unknown {
  return {
    scope: p.scope, filters: Object.fromEntries(Object.entries(p.filters).map(([id, f]) => [id, filterToParams(f)])),
    axisLock: p.axisLock,
  };
}

export function loadEditPrefs(): EditPrefs {
  try {
    const text = localStorage.getItem(EDIT_PREFS_KEY);
    return parseEditPrefs(text ? JSON.parse(text) : null);
  } catch {
    return parseEditPrefs(null);
  }
}

export function saveEditPrefs(p: EditPrefs): void {
  try {
    localStorage.setItem(EDIT_PREFS_KEY, JSON.stringify(serializeEditPrefs(p)));
  } catch {
    // storage unavailable: the choices last for this session only
  }
}

/** Vibrate on a save: the review's setting (one per browser for both phone views). */
export function loadVibrate(): boolean {
  return loadReviewPrefs().vibrate;
}

export function saveVibrate(vibrate: boolean): void {
  saveReviewPrefs({ ...loadReviewPrefs(), vibrate });
}

// --- axle edits --------------------------------------------------------------------------------

/** All axles (`all`) or the one with this key moved by dy along the vehicle and dz up. */
export function moveAxles(from: readonly EditAxle[], which: 'all' | number, dy: number, dz: number): EditAxle[] {
  return from.map((a) => (which === 'all' || a.key === which ? normalizeAxle({ ...a, y: a.y + dy, z: a.z + dz }) : a));
}

/** How a drag moves: `h` only along the vehicle, `v` only up and down, `free` both. */
export type Axis = 'h' | 'v' | 'free';
/**
 * A drag moves nothing until it went this far (px), so a tap that jitters never moves an axle: a
 * finger (touch, pen) jitters more than a mouse.
 */
export const DEAD_PX = { touch: 8, mouse: 3 };

/**
 * The axis of a drag that went (dx, dy) px so far: null within `deadPx`, then (`keep`) its main
 * direction, kept for the rest of the drag, or `free`. `axis`: the one found before.
 */
export function lockAxis(dx: number, dy: number, axis: Axis | null, keep: boolean, deadPx: number): Axis | null {
  if (axis) return axis;
  if (Math.hypot(dx, dy) < deadPx) return null;
  if (!keep) return 'free';
  return Math.abs(dx) >= Math.abs(dy) ? 'h' : 'v';
}

/**
 * The working copy of the open vehicle's axles, with its own undo history: a drag is one undo step.
 * `dirty`: it differs from the axles it was reset to.
 */
export class EditDraft {
  readonly axles = signal<EditAxle[]>([]);
  readonly selectedKey = signal<number | null>(null);
  /** Front to back. */
  readonly sorted = computed(() => [...this.axles()].sort((a, b) => b.y - a.y));
  readonly selected = computed(() => this.axles().find((a) => a.key === this.selectedKey()) ?? null);
  private readonly base = signal<readonly LabelAxle[]>([]);
  readonly dirty = computed(() => !sameAxles(this.axles().map(stripKey), this.base()));
  private readonly history = new History<EditAxle[]>();
  private readonly version = signal(0);
  readonly canUndo = computed(() => (this.version(), this.history.canUndo));
  readonly canRedo = computed(() => (this.version(), this.history.canRedo));
  /** The axles at the start of a drag. */
  private start: EditAxle[] | null = null;
  private nextKey = 1;

  /** Start over from these axles (a vehicle opened, or saved). */
  reset(axles: readonly LabelAxle[]): void {
    this.base.set(axles);
    this.axles.set(axles.map((a) => ({ ...a, key: this.nextKey++ })));
    this.selectedKey.set(null);
    this.start = null;
    this.history.clear();
    this.bump();
  }

  /** The axles to save. */
  toSave(): LabelAxle[] {
    return this.axles().map(stripKey);
  }

  select(key: number | null): void {
    this.selectedKey.set(key);
  }

  /** A drag starts: its moves are one undo step. */
  begin(): void {
    this.start = this.axles();
  }

  /** During a drag: the axles of its start moved by (dy, dz), all of them or the one `which`. */
  moveFrom(which: 'all' | number, dy: number, dz: number): void {
    if (this.start) this.axles.set(moveAxles(this.start, which, dy, dz));
  }

  /** The drag ends; `keep` false puts the axles back where it started. */
  end(keep = true): void {
    const start = this.start;
    this.start = null;
    if (!start) return;
    if (!keep) this.axles.set(start);
    else if (start !== this.axles()) this.record(start);
  }

  /** Move all axles, or the selected one, by (dy, dz). */
  nudge(which: 'all' | 'selected', dy: number, dz: number): void {
    const key = which === 'all' ? 'all' : this.selectedKey();
    if (key !== null) this.commit(moveAxles(this.axles(), key, dy, dz));
  }

  /** A new regular axle at y (see newAxleAt), selected. */
  add(y: number, xTop: number | null, vehicleClass: string | null): EditAxle {
    const a: EditAxle = { key: this.nextKey++, ...newAxleAt(this.axles(), y, null, null, 'axle', xTop, vehicleClass) };
    this.commit([...this.axles(), a]);
    this.selectedKey.set(a.key);
    return a;
  }

  deleteSelected(): void {
    const key = this.selectedKey();
    if (key === null) return;
    this.commit(this.axles().filter((a) => a.key !== key));
    this.selectedKey.set(null);
  }

  toggleType(): void {
    const a = this.selected();
    if (a) this.patchSelected({ type: a.type === 'axle' ? 'lift_axle' : 'axle' });
  }

  /** Set or take off an uncertainty mark of the selected axle (one undo step). */
  toggleUncertain(which: Uncertainty): void {
    const a = this.selected();
    const field = UNCERTAIN_FIELD[which];
    if (a) this.patchSelected({ [field]: !a[field] });
  }

  /** Change the radius of all axles, or of the selected one, by dr. */
  resize(which: 'all' | 'selected', dr: number): void {
    const key = which === 'all' ? null : this.selectedKey();
    if (which === 'selected' && key === null) return;
    if (!this.axles().length) return;
    this.commit(this.axles().map((a) => (key === null || a.key === key ? normalizeAxle({ ...a, radius: a.radius + dr }) : a)));
  }

  /** Change an axle without an undo step of its own (e.g. its depth fitted after adding it). */
  patch(key: number, p: Partial<LabelAxle>): void {
    this.axles.update((list) => list.map((a) => (a.key === key ? normalizeAxle({ ...a, ...p }) : a)));
  }

  undo(): void {
    const prev = this.history.undo(this.axles());
    if (prev) this.restore(prev);
  }

  redo(): void {
    const next = this.history.redo(this.axles());
    if (next) this.restore(next);
  }

  private patchSelected(p: Partial<LabelAxle>): void {
    const key = this.selectedKey();
    this.commit(this.axles().map((a) => (a.key === key ? normalizeAxle({ ...a, ...p }) : a)));
  }

  private commit(next: EditAxle[]): void {
    this.record(this.axles());
    this.axles.set(next);
  }

  private record(previous: EditAxle[]): void {
    this.history.push(previous);
    this.bump();
  }

  private restore(axles: EditAxle[]): void {
    this.axles.set(axles);
    if (!axles.some((a) => a.key === this.selectedKey())) this.selectedKey.set(null);
    this.bump();
  }

  private bump(): void {
    this.version.update((n) => n + 1);
  }
}

// --- bad data ----------------------------------------------------------------------------------

/**
 * The reasons offered for Bad data: the parts (between `;`) of the comments of the Bad data vehicles,
 * the most used first (then A–Z), at most `limit`. The same text in another case counts as one, with
 * its spelling seen first.
 */
export function badDataReasons(list: readonly VehicleSummary[], limit = 6): string[] {
  const seen = new Map<string, { text: string; n: number }>();
  for (const v of list) {
    if (v.review_status !== 'bad_data') continue;
    for (const part of v.review_comment.split(';')) {
      const text = part.trim();
      if (!text) continue;
      const k = text.toLowerCase();
      const e = seen.get(k);
      if (e) e.n++;
      else seen.set(k, { text, n: 1 });
    }
  }
  return [...seen.values()]
    .sort((a, b) => b.n - a.n || a.text.localeCompare(b.text))
    .slice(0, limit)
    .map((e) => e.text);
}

// --- the session -------------------------------------------------------------------------------

/** The phone edit: the queue of a scope; a save writes the edited axles, with OK or without a verdict. */
@Injectable({ providedIn: 'root' })
export class EditSession extends CardSession<EditScope> {
  constructor() {
    super(EDIT_SKIPS_KEY);
  }

  /** Save the axles of the open item and move on: marked OK, or (`ok` false) unreviewed. */
  save(axles: LabelAxle[], ok: boolean): void {
    this.decide({ status: ok ? 'ok' : 'unreviewed', comment: '' }, axles, ok ? 'Edit + OK' : 'Edit');
  }

  /**
   * Mark the open item Bad data, its comment added to the one there is, and move on. `axles`: the
   * edited axles, saved with it (null: the loaded ones stay).
   */
  markBad(axles: LabelAxle[] | null, comment: string): void {
    this.decide({ status: 'bad_data', comment }, axles);
  }
}
