import { Injectable, computed, inject, signal } from '@angular/core';

import { Api, errorMessage } from './api';
import { IconName } from './icon';
import { GtState, LabelState, ReviewStatus, VehicleSummary } from './models';
import { Notify } from './notify';
import { SettingsStore } from './settings';

/** `mismatch` ("GT off"): count or gaps differ; `incorrect`: the GT is marked incorrect. */
export type GtFilter = 'match' | 'mismatch' | 'incorrect' | 'missing' | 'invalid';

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

/** A word badge (Clear badge); the tone only repeats what the text says. */
export interface Badge {
  text: string;
  tone: Tone;
}

export const LABEL_BADGE: Record<LabelState, Badge> = {
  prelabel_available: { text: 'Prelabel ready', tone: 'info' },
  prelabeled: { text: 'Prelabeled', tone: 'neutral' },
  edited: { text: 'Edited', tone: 'info' },
  none: { text: 'No labels', tone: 'neutral' },
};

export const GT_BADGE: Record<GtState, Badge> = {
  match: { text: 'GT match', tone: 'success' },
  count_mismatch: { text: 'GT off', tone: 'danger' },
  gap_mismatch: { text: 'GT off', tone: 'danger' },
  incorrect: { text: 'GT incorrect', tone: 'warning' },
  missing: { text: 'No GT', tone: 'neutral' },
  invalid: { text: 'GT unreadable', tone: 'warning' },
};

export const REVIEW_ICON: Record<ReviewStatus, IconName> = {
  ok: 'check', not_ok: 'x', bad_data: 'alert-triangle', unreviewed: 'circle-dashed',
};
/** Accessible name of the review icon. */
export const REVIEW_TEXT: Record<ReviewStatus, string> = {
  ok: 'Reviewed: OK', not_ok: 'Reviewed: not OK', bad_data: 'Reviewed: bad data', unreviewed: 'Not reviewed',
};
export type Flag =
  | 'lift' | 'uncertain_axle' | 'uncertain_lift' | 'uncertain_unchecked' | 'frames' | 'stale' | 'prelabel_updated' | 'error'
  | 'no_pcd';

/**
 * The weighing station's vehicle classes (`vehicle_class` of transform.json), in display order;
 * its Phantom and Sonstige are not among them (they count as `none`).
 */
export const VEHICLE_CLASSES = ['Pkw', 'PkwAnh', 'Lieferwagen', 'Lkw', 'LkwAnh', 'Sattelkraftfahrzeuge', 'Bus'] as const;
/** `none` ("Unknown"): no class, or one not in VEHICLE_CLASSES (Phantom, Sonstige, anything else). */
export type VehicleClass = (typeof VEHICLE_CLASSES)[number] | 'none';

/** Filter values of the classes that became `none` (in saved filters and old URLs). */
const MERGED_CLASSES = ['Phantom', 'Sonstige'];

/** The classes a person can set (as `VehicleClassName` of the backend); Phantom counts as `none`. */
export const SETTABLE_CLASSES = [...VEHICLE_CLASSES, 'Phantom'] as const;
export type SettableClass = (typeof SETTABLE_CLASSES)[number];

/** Short form for the list and the chips. */
export const CLASS_SHORT: Record<VehicleClass, string> = {
  Pkw: 'Pkw', PkwAnh: 'Pkw+A', Lieferwagen: 'Liefer', Lkw: 'Lkw', LkwAnh: 'Lkw+A',
  Sattelkraftfahrzeuge: 'Sattel', Bus: 'Bus', none: '–',
};

/** The class of the vehicle: the one a person set, else the weighing station's (verbatim, null if unknown). */
export function effectiveClass(v: Pick<VehicleSummary, 'vehicle_class' | 'vehicle_class_set'>): string | null {
  return v.vehicle_class_set ?? v.vehicle_class;
}

/** The filter class of a class name (`none` for no class, Phantom, Sonstige and other names). */
export function classOfName(c: string | null): VehicleClass {
  return c !== null && (VEHICLE_CLASSES as readonly string[]).includes(c) ? (c as VehicleClass) : 'none';
}

/** The filter class of the vehicle (of its class in effect). */
export function classOf(v: VehicleSummary): VehicleClass {
  return classOfName(effectiveClass(v));
}

/** Short form of a class name for the list and the cards (other names verbatim, '' for none). */
export function classShort(c: string | null): string {
  const f = classOfName(c);
  return f === 'none' ? (c ?? '') : CLASS_SHORT[f];
}

/** A person set a class other than the weighing station's. */
export function classCorrected(v: VehicleSummary): boolean {
  return v.vehicle_class_set !== null && v.vehicle_class_set !== v.vehicle_class;
}

/**
 * The checks of the vehicle class: `undecided` nobody decided on the class yet (neither kept nor
 * set); `open` a proposal differs from the class in effect and nobody decided on it; `corrected` a
 * person set another class; `confirmed` a person kept the weighing station's.
 */
export type ClassCheck = 'undecided' | 'open' | 'corrected' | 'confirmed';

function classCheckMatches(v: VehicleSummary, c: ClassCheck): boolean {
  switch (c) {
    case 'undecided': return v.vehicle_class_set === null;
    case 'open': return v.vehicle_class_proposal_open;
    case 'corrected': return classCorrected(v);
    case 'confirmed': return v.vehicle_class_set !== null && v.vehicle_class_set === v.vehicle_class;
  }
}

/**
 * The class proposal against the weighing station's class (verbatim, decided or not): `agrees` it
 * is the same, `differs` it is another, `none` there is no proposal. A group of its own, so it can
 * be combined with a class check (Not decided and Proposal = DB).
 */
export type ProposalCheck = 'agrees' | 'differs' | 'none';

function proposalMatches(v: VehicleSummary, p: ProposalCheck): boolean {
  const proposal = v.vehicle_class_proposal;
  switch (p) {
    case 'agrees': return proposal !== null && proposal === v.vehicle_class;
    case 'differs': return proposal !== null && proposal !== v.vehicle_class;
    case 'none': return proposal === null;
  }
}

/** `Lkw+A (Lkw in the DB, set by accepting the proposal: “…”)`, for a tooltip. */
export function classTitle(v: VehicleSummary): string {
  const parts = [`Class: ${effectiveClass(v) ?? 'unknown'}`];
  if (v.vehicle_class_set !== null) {
    const how = v.vehicle_class_by === 'prelabeler' ? 'the accepted proposal' : 'a person';
    const kept = v.vehicle_class_set === v.vehicle_class;
    parts.push(kept ? `weighing station's, confirmed by ${how}` : `weighing station: ${v.vehicle_class ?? 'none'}, set by ${how}`);
    if (v.vehicle_class_reason) parts.push(`“${v.vehicle_class_reason}”`);
  }
  if (v.vehicle_class_proposal_open) {
    const why = v.vehicle_class_proposal_reason ? ` (“${v.vehicle_class_proposal_reason}”)` : '';
    parts.push(`open proposal: ${v.vehicle_class_proposal}${why}`);
  }
  return parts.join('; ');
}

/** One line per settable class, after TLS 2012 "8+1" as a side view shows it (for tooltips). */
export const CLASS_HINT: Record<SettableClass, string> = {
  Pkw: 'car, SUV, pick-up, small box van; no trailer',
  PkwAnh: 'car or van (up to 3.5 t) with a trailer',
  Lieferwagen: 'van up to 3.5 t, one shell from front to back; no trailer',
  Lkw: 'truck over 3.5 t, cab over the engine; no trailer. Also a tractor unit alone',
  LkwAnh: 'truck over 3.5 t with a drawbar trailer',
  Sattelkraftfahrzeuge: 'tractor unit with a semi-trailer',
  Bus: 'more than 9 seats, also with a trailer',
  Phantom: 'nothing fits, or you cannot decide',
};

/** The class hint of a class name ('' for a class no button stands for). */
export function classHint(c: string): string {
  return (CLASS_HINT as Record<string, string>)[c] ?? '';
}

/**
 * What Keep does on a vehicle: keep the class in effect. `DB`: nobody decided yet, Keep confirms the
 * weighing station's class (any name, Sonstige too); `Decided`: a person decided, Keep only goes on
 * (`save` false: the decision and who it came from stay), unless a newer proposal is open (then
 * keeping closes it). `primary`: the plain case, the DB class with no proposal open. Null: no class
 * in effect (or the vehicle is not loaded).
 */
export interface KeepChoice {
  cls: string;
  tag: 'DB' | 'Decided';
  save: boolean;
  primary: boolean;
  /** The button: `Keep Lkw`. */
  label: string;
  /** Its name in the bar under the card: `Keep Lkw` or `Keep Lkw, not Lkw+A`. */
  text: string;
  title: string;
}

export function keepChoice(s: VehicleSummary | null): KeepChoice | null {
  const cls = s ? effectiveClass(s) : null;
  if (!s || cls === null) return null;
  const label = `Keep ${classShort(cls)}`;
  const open = s.vehicle_class_proposal_open ? s.vehicle_class_proposal : null;
  const decided = s.vehicle_class_set !== null;
  const tag = decided ? 'Decided' : 'DB';
  if (open !== null) {
    const title = `Keep ${decided ? cls : `the weighing station's ${cls}`}, not the proposal ${open}`;
    return { cls, tag, save: true, primary: false, label, text: `${label}, not ${classShort(open)}`, title };
  }
  if (decided) return { cls, tag, save: false, primary: false, label, text: label, title: `Already decided: ${cls} stays; go on without saving` };
  return { cls, tag, save: true, primary: true, label, text: label, title: `${cls} is right: keep the weighing station's class` };
}

/** Tooltip of the weight. */
export const WEIGHT_TITLE = 'Measured by the weighing station: the whole vehicle, any trailer included';

/** `12,340 kg` ('' if unknown). */
export function weightText(w: number | null): string {
  return w === null ? '' : `${Math.round(w).toLocaleString('en-US')} kg`;
}

/** The usual maximum weight per class (kg; TLS 2012 table 2-12, Lkw with 4 axles): not a class boundary. */
const WEIGHT_MAX: Record<Exclude<VehicleClass, 'none'>, number> = {
  Pkw: 3500, Lieferwagen: 3500, PkwAnh: 7000, Lkw: 32000, LkwAnh: 40000, Sattelkraftfahrzeuge: 44000, Bus: 40000,
};

/**
 * A hint when the measured weight (the whole vehicle, any trailer included) is above the usual
 * maximum of the class. At or under it the weight proves nothing (an empty truck can weigh 3 t);
 * null too for no weight, Phantom, Sonstige and other names.
 */
export function weightHint(w: number | null, cls: string | null): { badge: string; text: string } | null {
  const c = classOfName(cls);
  if (w === null || c === 'none' || w <= WEIGHT_MAX[c]) return null;
  const t = `${(WEIGHT_MAX[c] / 1000).toLocaleString('en-US')} t`;
  if (c === 'Pkw' || c === 'Lieferwagen') {
    return { badge: `Over ${t}`, text: `Over ${t}: look for a truck cab or a trailer. A clear car or van shape stays Pkw or Liefer.` };
  }
  return {
    badge: `Over ${t}`,
    text: `Above the usual maximum of ${CLASS_SHORT[c]} (${t}): check the shape. If it fits, this is an overload or a wrong reading, not another class.`,
  };
}

/** Chip filters: values within a category are OR-ed, categories are AND-ed; empty = all. */
export interface VehicleFilter {
  search: string;
  /** Day folders `YYYY-MM-DD` (URL parameter `days`: not `day`, which is the route's). */
  days: string[];
  class: VehicleClass[];
  /** URL parameter `classCheck`. */
  classCheck: ClassCheck[];
  proposal: ProposalCheck[];
  review: ReviewStatus[];
  label: LabelState[];
  gt: GtFilter[];
  flag: Flag[];
}

export type FilterCategory = Exclude<keyof VehicleFilter, 'search'>;
/** Categories with a fixed set of values; the days are those of the vehicles. */
export type FixedCategory = Exclude<FilterCategory, 'days'>;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Allowed values per fixed category, in display order. */
export const FILTER_OPTIONS: { [C in FixedCategory]: readonly VehicleFilter[C][number][] } = {
  class: [...VEHICLE_CLASSES, 'none'],
  classCheck: ['undecided', 'open', 'corrected', 'confirmed'],
  proposal: ['agrees', 'differs', 'none'],
  review: ['unreviewed', 'ok', 'not_ok', 'bad_data'],
  label: ['prelabel_available', 'prelabeled', 'edited', 'none'],
  gt: ['match', 'mismatch', 'incorrect', 'missing', 'invalid'],
  flag: ['lift', 'uncertain_axle', 'uncertain_lift', 'uncertain_unchecked', 'frames', 'stale', 'prelabel_updated', 'error', 'no_pcd'],
};

export const FILTER_CATEGORIES: FilterCategory[] = ['days', ...(Object.keys(FILTER_OPTIONS) as FixedCategory[])];

export const EMPTY_FILTER: VehicleFilter = {
  search: '', days: [], class: [], classCheck: [], proposal: [], review: [], label: [], gt: [], flag: [],
};

function gtMatches(v: VehicleSummary, g: GtFilter): boolean {
  if (g === 'mismatch') return v.gt_state === 'count_mismatch' || v.gt_state === 'gap_mismatch';
  return v.gt_state === g;
}

function flagMatches(v: VehicleSummary, f: Flag): boolean {
  switch (f) {
    case 'lift': return v.lift_axle_count > 0;
    case 'uncertain_axle': return v.uncertain_axle_count > 0;
    case 'uncertain_lift': return v.uncertain_lift_count > 0;
    // reviewed, but nobody checked the axles for uncertain ones yet (reviewed before the marks existed)
    case 'uncertain_unchecked': return v.review_status !== 'unreviewed' && !v.uncertain_checked;
    case 'frames': return v.frames_labeled > 0;
    case 'stale': return v.stale === true;
    case 'prelabel_updated': return v.prelabel_updated;
    case 'error': return v.error !== null;
    case 'no_pcd': return !v.has_pcd;
  }
}

/** Its prelabel file changed since the import and nothing was done to the label file by hand, so
 * "Import prelabels" can replace it (as `_replaceable` in the backend's store). */
export function prelabelReplaceable(v: VehicleSummary): boolean {
  return v.prelabel_updated && v.label_state === 'prelabeled' && v.review_status === 'unreviewed' && !v.review_comment
    && v.gt_incorrect !== 'user' && !v.uncertain_checked && v.has_pcd;
}

/** `2 uncertain` (axles with a mark, either one); null: none. */
export function uncertainText(v: VehicleSummary): string | null {
  const n = Math.max(v.uncertain_axle_count, v.uncertain_lift_count);
  return n > 0 ? `${n} uncertain` : null;
}

/** `1 uncertain axle, 1 uncertain lift`, for a tooltip. */
export function uncertainTitle(v: VehicleSummary): string {
  const parts: string[] = [];
  if (v.uncertain_axle_count) parts.push(`${v.uncertain_axle_count} maybe not an axle`);
  if (v.uncertain_lift_count) parts.push(`${v.uncertain_lift_count} maybe ${v.uncertain_lift_count === 1 ? 'a lift axle or not' : 'lift axles or not'}`);
  return `Uncertain axles: ${parts.join(', ')}`;
}

/** Vehicles without a PCD (label file left over) are hidden unless the `no_pcd` flag is chosen. */
export function matches(v: VehicleSummary, f: VehicleFilter): boolean {
  if (!v.has_pcd && !f.flag.includes('no_pcd')) return false;
  if (f.search && !v.id.toLowerCase().includes(f.search.toLowerCase())) return false;
  if (f.days.length && !f.days.includes(v.day)) return false;
  if (f.class.length && !f.class.includes(classOf(v))) return false;
  if (f.classCheck.length && !f.classCheck.some((c) => classCheckMatches(v, c))) return false;
  if (f.proposal.length && !f.proposal.some((p) => proposalMatches(v, p))) return false;
  if (f.review.length && !f.review.includes(v.review_status)) return false;
  if (f.label.length && !f.label.includes(v.label_state)) return false;
  if (f.gt.length && !f.gt.some((g) => gtMatches(v, g))) return false;
  if (f.flag.length && !f.flag.some((x) => flagMatches(v, x))) return false;
  return true;
}

/**
 * Filter from URL query parameters (comma-separated values; unknown values are dropped, the classes
 * Phantom and Sonstige become `none`, the class check `differs` becomes the proposal's).
 */
export function filterFromParams(get: (key: string) => string | null): VehicleFilter {
  const pick = <C extends FilterCategory>(c: C): VehicleFilter[C] => {
    const fixed = c === 'days' ? null : (FILTER_OPTIONS[c as FixedCategory] as readonly string[]);
    const ok = (x: string) => (fixed ? fixed.includes(x) : DAY_RE.test(x));
    const merged = (x: string) => (c === 'class' && MERGED_CLASSES.includes(x) ? 'none' : x);
    const values = (get(c) ?? '').split(',').map(merged).filter(ok);
    return [...new Set(values)] as VehicleFilter[C];
  };
  // `differs` was a class check before the proposal had a group of its own (old URLs, saved filters)
  const moved: ProposalCheck[] = (get('classCheck') ?? '').split(',').includes('differs') ? ['differs'] : [];
  return {
    search: get('search') ?? '', days: pick('days'), class: pick('class'), classCheck: pick('classCheck'),
    proposal: [...new Set([...pick('proposal'), ...moved])],
    review: pick('review'), label: pick('label'), gt: pick('gt'), flag: pick('flag'),
  };
}

export interface FrameGroups {
  /** Frames worth labeling: selected ones, and those with at least the minimum of points. */
  good: VehicleSummary[];
  /** The likely useless rest (folded away in the list). */
  rest: VehicleSummary[];
}

/** Frames as the list shows them, each group by point count (most first; unknown last, ties in frame order). */
export function groupFrames(frames: readonly VehicleSummary[], minPoints: number): FrameGroups {
  const sorted = [...frames].sort(
    (a, b) => (b.point_count ?? -1) - (a.point_count ?? -1) || a.frame_index! - b.frame_index!,
  );
  const good = (f: VehicleSummary) => f.selected === true || (f.point_count ?? 0) >= minPoints;
  return { good: sorted.filter(good), rest: sorted.filter((f) => !good(f)) };
}

/** What ←/→ step through: the aggregate (null), then the listed frames that have a PCD. */
export function stepOrder(g: FrameGroups, restOpen: boolean): (number | null)[] {
  const listed = restOpen ? [...g.good, ...g.rest] : g.good;
  return [null, ...listed.filter((f) => f.has_pcd).map((f) => f.frame_index!)];
}

/** Values per filter category (the chips) and how many vehicles each would match. */
export type FacetCounts = Record<FilterCategory, Record<string, number>>;

/** Per chip: how many of `all` the filter `f` would match with only that value in its category. */
export function facetCounts(
  all: readonly VehicleSummary[],
  f: VehicleFilter,
  options: Record<FilterCategory, readonly string[]>,
): FacetCounts {
  const counts = {} as FacetCounts;
  for (const c of FILTER_CATEGORIES) {
    counts[c] = {};
    for (const value of options[c]) {
      const g = { ...f, [c]: [value] };
      counts[c][value] = all.reduce((n, v) => n + (matches(v, g) ? 1 : 0), 0);
    }
  }
  return counts;
}

/** URL query parameters for a filter; null removes the parameter. */
export function filterToParams(f: VehicleFilter): Record<string, string | null> {
  const params: Record<string, string | null> = { search: f.search || null };
  for (const c of FILTER_CATEGORIES) params[c] = f[c].join(',') || null;
  return params;
}

/** The same vehicles chosen: the same search and the same values per category, in any order. */
export function sameFilter(a: VehicleFilter, b: VehicleFilter): boolean {
  const same = (x: readonly string[], y: readonly string[]) => x.length === y.length && x.every((v) => y.includes(v));
  return a.search === b.search && FILTER_CATEGORIES.every((c) => same(a[c], b[c]));
}

@Injectable({ providedIn: 'root' })
export class VehicleStore {
  private readonly api = inject(Api);
  private readonly notify = inject(Notify);
  private readonly settings = inject(SettingsStore);

  readonly all = signal<VehicleSummary[]>([]);
  readonly filter = signal<VehicleFilter>(EMPTY_FILTER);
  readonly loading = signal(false);
  /** When the list was last read (ms since the epoch; 0: not yet). */
  loadedAt = 0;
  readonly filtered = computed(() => {
    const f = this.filter();
    return this.all().filter((v) => matches(v, f));
  });
  readonly withPcd = computed(() => this.all().filter((v) => v.has_pcd).length);
  /** The day folders of the vehicles, in order. */
  readonly days = computed(() => [...new Set(this.all().map((v) => v.day))].sort());
  /** Values per filter category: the fixed ones, and the days present. */
  readonly options = computed(
    () => ({ ...FILTER_OPTIONS, days: this.days() }) as Record<FilterCategory, readonly string[]>,
  );
  /** Vehicles without a PCD that the current filter hides. */
  readonly hiddenNoPcd = computed(() =>
    this.filter().flag.includes('no_pcd') ? 0 : this.all().length - this.withPcd(),
  );
  /** Per chip: how many vehicles the filter would show with only that value in its category. */
  readonly facetCounts = computed(() => facetCounts(this.all(), this.filter(), this.options()));

  /** Single frames of the vehicle `framesOf` (the open one), in frame order. */
  readonly frames = signal<VehicleSummary[]>([]);
  readonly framesOf = signal<string | null>(null);
  readonly frameGroups = computed(() => groupFrames(this.frames(), this.settings.view().minFramePoints));
  /** The rest group is unfolded (asked for, or there are no good frames); folded again per vehicle. */
  readonly showRest = signal(false);
  readonly restOpen = computed(() => this.showRest() || this.frameGroups().good.length === 0);
  readonly frameOrder = computed(() => stepOrder(this.frameGroups(), this.restOpen()));

  async loadFrames(id: string): Promise<void> {
    if (this.framesOf() !== id) {
      this.framesOf.set(id);
      this.frames.set([]);
      this.showRest.set(false);
    }
    try {
      const list = await this.api.frames(id);
      if (this.framesOf() === id) this.frames.set(list);
    } catch (err) {
      this.notify.error(`Loading the frames failed: ${errorMessage(err)}`);
    }
  }

  /** Put the summaries of a server response in place: the vehicle's and, for a frame, the frame's. */
  publish(r: { summary: VehicleSummary | null; vehicle: VehicleSummary | null }): void {
    if (r.vehicle) this.upsert(r.vehicle);
    const s = r.summary;
    if (s === null || s.frame_index === null || s.id !== this.framesOf()) return;
    this.frames.update((list) => {
      const i = list.findIndex((f) => f.frame_index === s.frame_index);
      if (i < 0) return [...list, s].sort((a, b) => a.frame_index! - b.frame_index!);
      const copy = list.slice();
      copy[i] = s;
      return copy;
    });
  }

  async refresh(rescan = false): Promise<void> {
    this.loading.set(true);
    try {
      this.all.set(await this.api.vehicles(rescan));
      this.loadedAt = Date.now();
    } catch (err) {
      this.notify.error(`Loading vehicles failed: ${errorMessage(err)}`);
    } finally {
      this.loading.set(false);
    }
  }

  upsert(summary: VehicleSummary): void {
    this.all.update((list) => {
      const i = list.findIndex((v) => v.id === summary.id);
      if (i < 0) return [...list, summary].sort((a, b) => a.id.localeCompare(b.id));
      const copy = list.slice();
      copy[i] = summary;
      return copy;
    });
  }

  /** Neighbour of `id` in the filtered list (wraps to the first entry if `id` is not in it). */
  neighbour(id: string | null, delta: number): string | null {
    const list = this.filtered();
    if (list.length === 0) return null;
    const i = id === null ? -1 : list.findIndex((v) => v.id === id);
    if (i < 0) return list[0].id;
    const j = i + delta;
    return j >= 0 && j < list.length ? list[j].id : null;
  }
}
