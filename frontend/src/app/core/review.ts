// The phone views: the scoped review (two or three verdicts at a time) and the card session it shares with the edit.
import { Injectable, WritableSignal, computed, inject, signal } from '@angular/core';

import { Api, WithEtag, errorMessage, isConflict, isNotFound } from './api';
import { prelabelDependsOnGt, statusAfterGtMark } from './gt';
import { IconName } from './icon';
import { shortId } from './keys';
import {
  AxelLabels,
  AxelPrelabel,
  AxelVehicleClass,
  FrameSet,
  LabelAxle,
  LabelEdit,
  Points,
  PrelabelSource,
  REVIEW_STATUS_TEXT,
  ReviewStatus,
  VehicleClassEdit,
  VehicleClassReview,
  VehicleResponse,
  VehicleSummary,
  prelabelSourceOf,
} from './models';
import { Notify } from './notify';
import {
  EMPTY_FILTER, REVIEW_ICON, VehicleFilter, VehicleStore, classShort, effectiveClass, filterFromParams, filterToParams,
} from './vehicles';

export type ReviewEdit = LabelEdit['review'];

/**
 * A verdict sets a review status, or (`gt_incorrect`) marks the vehicle's ground truth incorrect:
 * labels of a prelabel that depends on the GT become Not OK then, other statuses stay. The class
 * verdicts decide on the vehicle class and change nothing else (not the review, not the comment):
 * `class_keep` keeps the class in effect, `class_accept` accepts the open proposal.
 */
export type Verdict = ReviewStatus | 'gt_incorrect' | ClassVerdict;
export type ClassVerdict = 'class_keep' | 'class_accept';
export const VERDICT_TEXT: Record<Verdict, string> = {
  ...REVIEW_STATUS_TEXT, gt_incorrect: 'GT incorrect', class_keep: 'Keep class', class_accept: 'Accept proposal',
};
export const VERDICTS = Object.keys(VERDICT_TEXT) as Verdict[];
export const VERDICT_ICON: Record<Verdict, IconName> = {
  ...REVIEW_ICON, gt_incorrect: 'alert-circle', class_keep: 'x', class_accept: 'check',
};

export function isClassVerdict(v: Verdict): v is ClassVerdict {
  return v === 'class_keep' || v === 'class_accept';
}

/**
 * What a verdict does: its `status` (see Verdict), and add a preset comment (empty: none).
 * `selectedPrelabel`: first import the selected-frames prelabel (it replaces the axles).
 */
export interface ReviewAction {
  status: Verdict;
  comment: string;
  selectedPrelabel?: boolean;
}

/**
 * The verdicts on offer, on the left and the right (and, if `up` is set, on swipe up instead of
 * skip), and the vehicles it reviews by default.
 */
export interface Scope {
  id: string;
  left: ReviewAction;
  right: ReviewAction;
  up?: ReviewAction;
  filter: VehicleFilter;
  builtin: boolean;
}

export type Side = 'left' | 'right' | 'up';

/** The points the side view of the card shows (the close-ups always show the selected frames if any). */
export type SidePoints = 'aggregate' | 'selected_frames';
export const SIDE_POINTS: readonly SidePoints[] = ['aggregate', 'selected_frames'];

/** `swipe`: the whole card is swiped; `pad`: a strip under the card is; `buttons`: no swipes. */
export type GestureMode = 'swipe' | 'pad' | 'buttons';
export const GESTURE_MODES: readonly GestureMode[] = ['swipe', 'pad', 'buttons'];

const act = (status: Verdict, comment = ''): ReviewAction => ({ status, comment });

export const BUILTIN_SCOPES: readonly Scope[] = [
  {
    // the prelabel in use or the selected-frames one; by default the unreviewed vehicles whose
    // prelabel matches the GT (axles edited by hand are left out)
    id: 'sf-ok-notok', left: act('not_ok'), up: act('ok'), right: { ...act('ok'), selectedPrelabel: true }, builtin: true,
    filter: { ...EMPTY_FILTER, review: ['unreviewed'], label: ['prelabel_available', 'prelabeled'], gt: ['match'] },
  },
  {
    // as the one above for the unsure cases: accept either prelabel, or skip (up)
    id: 'ok-sf-skip', left: act('ok'), right: { ...act('ok'), selectedPrelabel: true }, builtin: true,
    filter: { ...EMPTY_FILTER, review: ['unreviewed'], label: ['prelabel_available', 'prelabeled'], gt: ['match'] },
  },
  {
    // the input is bad, or the ground truth is. By default the vehicles whose axles match the GT:
    // the GT can be wrong there too, as a prelabel that depends on it places the axles by its spacing
    id: 'bad-gt', left: act('bad_data'), right: act('gt_incorrect'), builtin: true,
    filter: { ...EMPTY_FILTER, review: ['unreviewed'], gt: ['match'] },
  },
  {
    // the input is bad, or the labels are wrong; skip (up) when unsure
    id: 'bad-notok-skip', left: act('bad_data'), right: act('not_ok'), builtin: true,
    filter: { ...EMPTY_FILTER, review: ['unreviewed'], gt: ['match'] },
  },
  {
    // the vehicle class: keep the class in effect, or accept the proposal; by default the vehicles
    // with an open proposal, whatever their review (another class: tap the class on the card)
    id: 'class-keep-accept', left: act('class_keep'), right: act('class_accept'), builtin: true,
    filter: { ...EMPTY_FILTER, classCheck: ['open'] },
  },
];

/** `OK`, `Bad data: smeared`, `GT incorrect`, `SF prelabel + OK`. */
export function actionText(a: ReviewAction): string {
  const c = a.comment.trim();
  const text = VERDICT_TEXT[a.status] + (c ? `: ${c}` : '');
  return a.selectedPrelabel ? `SF prelabel + ${text}` : text;
}

/** `← Bad data · GT incorrect →`, `← Not OK · ↑ OK · SF prelabel + OK →` */
export function scopeText(s: Scope): string {
  const up = s.up ? ` · ↑ ${actionText(s.up)}` : '';
  return `← ${actionText(s.left)}${up} · ${actionText(s.right)} →`;
}

/** A verdict of the scope imports the selected-frames prelabel (the card shows it). */
export function usesSelectedPrelabel(s: Scope): boolean {
  return [s.left, s.right, s.up].some((a) => a?.selectedPrelabel);
}

/**
 * The card draws the selected-frames prelabel: the scope uses it, or has a Not OK verdict (which
 * needs the alternative to compare with).
 */
export function showsSelectedPrelabel(s: Scope): boolean {
  return usesSelectedPrelabel(s) || [s.left, s.right, s.up].some((a) => a?.status === 'not_ok');
}

/**
 * The review after a verdict: its status (for `gt_incorrect`: Not OK if the labels follow a prelabel
 * that depends on the GT, `dependsOnGt`, and are unreviewed or OK; else unchanged); its preset
 * comment is added to the comment (after `; `) unless the comment already holds it. Without a
 * preset comment the comment stays.
 */
export function applyAction(r: ReviewEdit, a: ReviewAction, dependsOnGt = false): ReviewEdit {
  // a class verdict's comment is the reason of the decision, not part of the review
  if (isClassVerdict(a.status)) return r;
  const add = a.comment.trim();
  const cur = r.comment.trim();
  const comment = !add || cur.includes(add) ? r.comment : cur ? `${cur}; ${add}` : add;
  const status = a.status === 'gt_incorrect' ? statusAfterGtMark(r.status, dependsOnGt) : a.status;
  return { status, comment };
}

/**
 * Columns of the grid of `n` close-ups in an area of w × h px: the close-ups are about square, so the
 * columns that give each cell the largest square (the fewest on a tie).
 */
export function closeUpColumns(n: number, w: number, h: number): number {
  let best = 1;
  let bestSide = -1;
  for (let c = 1; c <= Math.max(1, n); c++) {
    const side = Math.min(w / c, h / Math.ceil(n / c));
    if (side > bestSide + 1e-9) {
      best = c;
      bestSide = side;
    }
  }
  return best;
}

/** A new custom scope. */
export function customScope(left: ReviewAction, right: ReviewAction, filter: VehicleFilter): Scope {
  return { id: `c-${Date.now().toString(36)}`, left, right, filter, builtin: false };
}

export function findScope(id: string | null, custom: readonly Scope[]): Scope | null {
  return [...BUILTIN_SCOPES, ...custom].find((s) => s.id === id) ?? null;
}

/** The vehicles a scope reviews: those last chosen for it, or else its default. */
export function scopeFilter(scope: { id: string; filter: VehicleFilter }, tuned: Readonly<Record<string, VehicleFilter>>): VehicleFilter {
  return tuned[scope.id] ?? scope.filter;
}

// --- choices of the start screen, stored per browser -------------------------------------------

export interface ReviewPrefs {
  /** The scope chosen last. */
  scope: string;
  /** Per scope id: the vehicles last chosen for it, if they differ from its default. */
  filters: Record<string, VehicleFilter>;
  mode: GestureMode;
  vibrate: boolean;
  sidePoints: SidePoints;
  custom: Scope[];
}

export const REVIEW_PREFS_KEY = 'axel-labler.review.v1';

export const DEFAULT_REVIEW_PREFS: ReviewPrefs = {
  scope: BUILTIN_SCOPES[0].id, filters: {}, mode: 'swipe', vibrate: true, sidePoints: 'aggregate',
  custom: [],
};

type Raw = Record<string, unknown>;

const obj = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});

function parseAction(raw: unknown): ReviewAction | null {
  const r = obj(raw);
  const status = r['status'] as Verdict;
  if (!VERDICTS.includes(status)) return null;
  return { status, comment: typeof r['comment'] === 'string' ? r['comment'].slice(0, 200) : '' };
}

/** A filter stored as its URL parameters (unknown values are dropped). */
export function parseFilter(raw: unknown): VehicleFilter {
  const r = obj(raw);
  return filterFromParams((k) => (typeof r[k] === 'string' ? (r[k] as string) : null));
}

/**
 * Stored JSON over the defaults; invalid parts fall back, invalid custom scopes and the filters of
 * scopes that are gone are dropped. An older single `filter` counts as the one of its scope.
 */
export function parseReviewPrefs(raw: unknown): ReviewPrefs {
  const r = obj(raw);
  const d = DEFAULT_REVIEW_PREFS;
  const custom: Scope[] = [];
  for (const c of Array.isArray(r['custom']) ? r['custom'] : []) {
    const o = obj(c);
    const id = o['id'];
    const left = parseAction(o['left']);
    const right = parseAction(o['right']);
    if (typeof id !== 'string' || !id.startsWith('c-') || !left || !right || custom.some((x) => x.id === id)) continue;
    custom.push({ id, left, right, filter: parseFilter(o['filter']), builtin: false });
  }
  const stored = typeof r['scope'] === 'string' && findScope(r['scope'], custom) ? (r['scope'] as string) : null;
  const filters: Record<string, VehicleFilter> = {};
  const rawFilters = r['filters'] ? obj(r['filters']) : stored && r['filter'] ? { [stored]: r['filter'] } : {};
  for (const [id, f] of Object.entries(rawFilters)) if (findScope(id, custom)) filters[id] = parseFilter(f);
  return {
    scope: stored ?? d.scope,
    filters,
    mode: GESTURE_MODES.includes(r['mode'] as GestureMode) ? (r['mode'] as GestureMode) : d.mode,
    vibrate: typeof r['vibrate'] === 'boolean' ? r['vibrate'] : d.vibrate,
    sidePoints: SIDE_POINTS.includes(r['sidePoints'] as SidePoints) ? (r['sidePoints'] as SidePoints) : d.sidePoints,
    custom,
  };
}

export function serializeReviewPrefs(p: ReviewPrefs): unknown {
  return {
    scope: p.scope,
    filters: Object.fromEntries(Object.entries(p.filters).map(([id, f]) => [id, filterToParams(f)])),
    mode: p.mode, vibrate: p.vibrate, sidePoints: p.sidePoints,
    custom: p.custom.map((c) => ({ id: c.id, left: c.left, right: c.right, filter: filterToParams(c.filter) })),
  };
}

export function loadReviewPrefs(): ReviewPrefs {
  try {
    const text = localStorage.getItem(REVIEW_PREFS_KEY);
    return parseReviewPrefs(text ? JSON.parse(text) : null);
  } catch {
    return parseReviewPrefs(null);
  }
}

export function saveReviewPrefs(p: ReviewPrefs): void {
  try {
    localStorage.setItem(REVIEW_PREFS_KEY, JSON.stringify(serializeReviewPrefs(p)));
  } catch {
    // storage unavailable: the choices last for this session only
  }
}

// --- skips, stored per browser -------------------------------------------------------------------

/** Per scope id, per vehicle key: in how many sessions the vehicle was skipped in that scope. */
export type SkipLog = Record<string, Record<string, number>>;

export const REVIEW_SKIPS_KEY = 'axel-labler.review.skips.v1';

/** Stored JSON; anything but positive integer counts is dropped. */
export function parseSkips(raw: unknown): SkipLog {
  const log: SkipLog = {};
  for (const [id, per] of Object.entries(obj(raw))) {
    const counts: Record<string, number> = {};
    for (const [key, n] of Object.entries(obj(per))) if (Number.isInteger(n) && (n as number) > 0) counts[key] = n as number;
    if (Object.keys(counts).length) log[id] = counts;
  }
  return log;
}

export function loadSkips(key = REVIEW_SKIPS_KEY): SkipLog {
  try {
    const text = localStorage.getItem(key);
    return parseSkips(text ? JSON.parse(text) : null);
  } catch {
    return {};
  }
}

export function saveSkips(log: SkipLog, key = REVIEW_SKIPS_KEY): void {
  try {
    localStorage.setItem(key, JSON.stringify(log));
  } catch {
    // storage unavailable: the skips last for this session only
  }
}

/** How often a vehicle was skipped in this scope, and in which others. */
export function skipsOf(log: SkipLog, scopeId: string, key: string): { here: number; elsewhere: { id: string; n: number }[] } {
  const elsewhere: { id: string; n: number }[] = [];
  for (const [id, per] of Object.entries(log)) if (id !== scopeId && per[key]) elsewhere.push({ id, n: per[key] });
  return { here: log[scopeId]?.[key] ?? 0, elsewhere };
}

/**
 * The queue of a scope: first the vehicles skipped in another scope (and not in this one), then
 * those never skipped, last those skipped in this one, the fewest skips first; else in list order.
 * `elsewhere` and `here` count the first and the last group.
 */
export function orderQueue(keys: readonly string[], scopeId: string, log: SkipLog): { keys: string[]; elsewhere: number; here: number } {
  const own = log[scopeId] ?? {};
  const others = Object.entries(log).filter(([id]) => id !== scopeId).map(([, per]) => per);
  const rank = new Map<string, number>();
  let elsewhere = 0;
  let here = 0;
  for (const k of keys) {
    const n = own[k] ?? 0;
    const r = n ? 1 + n : others.some((per) => per[k]) ? 0 : 1;
    if (r === 0) elsewhere++;
    if (r > 1) here++;
    rank.set(k, r);
  }
  return { keys: [...keys].sort((a, b) => rank.get(a)! - rank.get(b)!), elsewhere, here };
}

/** Identifies a review session: the scope and the filter its queue was taken with. */
export function sessionSignature(scope: Scope, filter: VehicleFilter): string {
  return JSON.stringify([scope.id, scope.left, scope.right, scope.up ?? null, filterToParams(filter)]);
}

// --- the session ---------------------------------------------------------------------------------

/**
 * A loaded vehicle: its label file as last read or written, the ETag to write it with, and the
 * prelabel of its selected_frames.pcd (null: none).
 */
export interface Ready {
  kind: 'ready';
  doc: AxelLabels;
  etag: string;
  stale: boolean;
  summary: VehicleSummary | null;
  selected: AxelPrelabel | null;
  /** The vehicle's class proposal file (when it was read). */
  proposal: AxelVehicleClass | null;
}

/** The points of a loaded vehicle: the aggregate's and those of its `selected_frames.pcd`. */
export interface Clouds {
  aggregate: Points;
  /** null: the vehicle has no selected_frames.pcd, or loading it failed (`framesError`). */
  frames: FrameSet | null;
  framesError: string | null;
}

/** What the card draws; `dense`: the selected frames (drawn with the frame point size). */
export interface CardPoints {
  overview: Points | null;
  overviewDense: boolean;
  closeups: Points | null;
  closeupsDense: boolean;
}

/** The close-ups show the selected frames whenever there are some, the side view as chosen. */
export function cardPoints(c: Clouds | null, side: SidePoints): CardPoints {
  const frames = c?.frames?.points ?? null;
  const overviewDense = side === 'selected_frames' && frames !== null;
  return {
    overview: overviewDense ? frames : (c?.aggregate ?? null),
    overviewDense,
    closeups: frames ?? c?.aggregate ?? null,
    closeupsDense: frames !== null,
  };
}

export type ItemState = { kind: 'loading' } | { kind: 'error'; message: string } | Ready;

/** The last decision or undo, for the bar under the card. */
export interface LastAction {
  key: string;
  text: string;
  undo: boolean;
  state: 'saving' | 'saved' | 'failed';
}

interface UndoEntry {
  key: string;
  text: string;
  before: ReviewEdit;
  after: ReviewEdit;
  /** The verdict marks the GT incorrect; `markAdded`: there was no mark before (undo removes it). */
  gtMark: boolean;
  markAdded: boolean;
  /** The label file was checked for uncertain axles before (else undo removes the stamp the decision set). */
  checkedBefore: boolean;
  /**
   * The verdict imports the selected-frames prelabel: the axles and the source of the prelabel
   * before it, which its undo puts back. Null: a review-only verdict.
   */
  swap: { axles: LabelAxle[]; source: PrelabelSource | null } | null;
  /** The decision writes edited axles: those before it (for its undo) and its own. Null: none. */
  axles: { before: LabelAxle[]; after: LabelAxle[] } | null;
  /**
   * A class decision (it writes nothing else): its edit, and the decision before it, which its undo
   * puts back. Null: none.
   */
  cls: { edit: VehicleClassEdit; before: VehicleClassReview | null } | null;
  /** Its save failed: there is nothing to undo. */
  failed: boolean;
}

function reviewOf(doc: AxelLabels): ReviewEdit {
  return { status: doc.review.status, comment: doc.review.comment };
}

/** The same axles (with their uncertainty marks), in any order (the server sorts them front to back). */
export function sameAxles(a: readonly LabelAxle[], b: readonly LabelAxle[]): boolean {
  const key = (list: readonly LabelAxle[]) =>
    JSON.stringify(
      [...list]
        .sort((p, q) => q.y - p.y)
        .map((x) => [x.type, x.y, x.z, x.radius, x.x_min, x.x_max, x.prelabel_index ?? null, !!x.uncertain_axle, !!x.uncertain_lift]),
    );
  return key(a) === key(b);
}

/**
 * The class decision of a class verdict on an item, and its name in the bar: keep the class in effect
 * (its comment is the reason), accept the open proposal. Null: not a class verdict, or it cannot be
 * given (no class in effect; no open proposal).
 */
export function classEditOf(cur: Ready, action: ReviewAction): { edit: VehicleClassEdit; text: string } | null {
  const s = cur.summary;
  if (!s || cur.doc.single_frame) return null;
  if (action.status === 'class_keep') {
    const c = effectiveClass(s);
    return c === null ? null : { edit: { vehicle_class: c, reason: action.comment.trim() }, text: `Keep ${classShort(c)}` };
  }
  if (action.status === 'class_accept') {
    const p = cur.proposal?.vehicle_class ?? null;
    if (p === null || !s.vehicle_class_proposal_open || p !== s.vehicle_class_proposal) return null;
    return { edit: { vehicle_class: p, accept_proposal: true }, text: `Accept ${classShort(p)}` };
  }
  return null;
}

/** What a card session works for: a review scope, an edit scope. */
export interface SessionScope {
  id: string;
}

/**
 * The session of a phone card (review, edit): the queue (a snapshot of the filtered vehicles at the
 * start), the open item, the loaded items (the points, aggregate and selected frames, only of the
 * open one and its neighbours; the next one is loaded ahead), the decisions and their undo, the
 * skips (stored per browser under the key the subclass gives).
 *
 * Decisions are shown at once and written in the background, one after another, so the card never
 * waits for the share. A write sends the axles as they were loaded (so the server keeps the review),
 * or the edited ones the decision brings, with the item's latest ETag. A failed write puts the old
 * state back.
 *
 * A verdict with the selected-frames prelabel imports it first (with the ETag, so nothing changed
 * elsewhere is overwritten), then writes the review with its axles. Its undo imports the prelabel
 * there was before and writes the axles and the review from before the verdict.
 */
export abstract class CardSession<S extends SessionScope> {
  private readonly api = inject(Api);
  private readonly vehicles = inject(VehicleStore);
  private readonly notify = inject(Notify);

  readonly scope = signal<S | null>(null);
  readonly queue = signal<readonly string[]>([]);
  /** The open item; `queue().length` when the queue is done. */
  readonly index = signal(0);
  readonly items = signal<ReadonlyMap<string, ItemState>>(new Map());
  readonly clouds = signal<ReadonlyMap<string, Clouds>>(new Map());
  readonly last = signal<LastAction | null>(null);
  /** Writes not finished yet. */
  readonly pending = signal(0);
  private readonly undos = signal<readonly UndoEntry[]>([]);
  readonly canUndo = computed(() => this.undos().length > 0);
  /** Vehicles written by the session (the labeling view reloads them). */
  readonly wrote = new Set<string>();
  /** The skips of all scopes of this kind of session (stored per browser). */
  readonly skips: WritableSignal<SkipLog>;
  /** Vehicles whose skip this session counted already. */
  private readonly skippedNow = new Set<string>();

  readonly key = computed(() => this.queue()[this.index()] ?? null);
  readonly item = computed(() => {
    const k = this.key();
    return k === null ? null : (this.items().get(k) ?? null);
  });
  readonly current = computed(() => {
    const it = this.item();
    return it?.kind === 'ready' ? it : null;
  });
  readonly currentClouds = computed(() => {
    const k = this.key();
    return k === null ? null : (this.clouds().get(k) ?? null);
  });
  readonly done = computed(() => this.index() >= this.queue().length);

  private signature: string | null = null;
  /** Bumped by begin/clear: answers for an earlier session are ignored. */
  private generation = 0;
  private chain: Promise<void> = Promise.resolve();
  private readonly loads = new Map<string, Promise<void>>();
  /** Per key: writes queued and not finished. */
  private readonly queued = new Map<string, number>();
  /** Per key: the label file as the server has it (last read or written). */
  private readonly onDisk = new Map<string, AxelLabels>();

  constructor(private readonly skipsKey: string) {
    this.skips = signal(loadSkips(skipsKey));
  }

  /** Resolves when the writes queued so far are done. */
  idle(): Promise<void> {
    return this.chain;
  }

  /** Go on with the session of this signature (at `at` if given); false if it is not the live one. */
  resume(signature: string, at: string | null): boolean {
    if (signature !== this.signature) return false;
    const i = at === null ? -1 : this.queue().indexOf(at);
    this.go(i >= 0 ? i : this.index());
    return true;
  }

  begin(signature: string, scope: S, keys: readonly string[], at: string | null): void {
    this.reset();
    this.signature = signature;
    this.scope.set(scope);
    this.queue.set(keys);
    const i = at === null ? -1 : keys.indexOf(at);
    this.go(Math.max(0, i));
  }

  /** Forget the session: the next start takes a fresh snapshot. Pending writes still finish. */
  clear(): void {
    this.reset();
    this.signature = null;
    this.scope.set(null);
    this.queue.set([]);
  }

  private reset(): void {
    this.generation++;
    this.items.set(new Map());
    this.clouds.set(new Map());
    this.undos.set([]);
    this.last.set(null);
    this.loads.clear();
    this.skippedNow.clear();
    this.index.set(0);
  }

  go(i: number): void {
    this.index.set(Math.max(0, Math.min(this.queue().length, i)));
    this.open();
  }

  /**
   * Go on without a decision. The skip is counted for the scope once per session, on a vehicle that
   * was shown (not one that failed to load) and got no decision in this session.
   */
  skip(): void {
    if (this.done()) return;
    const key = this.key();
    const scope = this.scope();
    if (key !== null && scope && this.current() && !this.skippedNow.has(key) && !this.undos().some((e) => e.key === key)) {
      this.skippedNow.add(key);
      this.setSkip(scope.id, key, (this.skips()[scope.id]?.[key] ?? 0) + 1);
    }
    this.go(this.index() + 1);
  }

  /** Forget the skips of a scope. */
  forgetSkips(scopeId: string): void {
    if (!this.skips()[scopeId]) return;
    const next = { ...this.skips() };
    delete next[scopeId];
    this.storeSkips(next);
  }

  /** Set the skip count of a vehicle in a scope (0: none). */
  private setSkip(scopeId: string, key: string, n: number): void {
    const next = { ...this.skips() };
    const per = { ...next[scopeId] };
    if ((per[key] ?? 0) === n) return;
    if (n > 0) per[key] = n;
    else delete per[key];
    if (Object.keys(per).length) next[scopeId] = per;
    else delete next[scopeId];
    this.storeSkips(next);
  }

  private storeSkips(log: SkipLog): void {
    this.skips.set(log);
    saveSkips(log, this.skipsKey);
  }

  back(): void {
    if (this.index() > 0) this.go(this.index() - 1);
  }

  /** Load the open item again (after an error). */
  retry(): void {
    const k = this.key();
    if (k === null) return;
    this.drop(k);
  }

  /**
   * The action can be taken on the open item (one with the SF prelabel needs the SF prelabel;
   * accepting the class proposal an open one; keeping the class a known class).
   */
  canDecide(action: ReviewAction): boolean {
    const cur = this.current();
    if (cur === null) return false;
    if (isClassVerdict(action.status)) return classEditOf(cur, action) !== null;
    return !action.selectedPrelabel || cur.selected !== null;
  }

  /**
   * Decide on the class of the open item (it writes only the decision); `next`: then move on to the
   * next item. `edit` as the API takes it; `text`: its name in the bar under the card. Undone as the
   * verdicts are.
   */
  setClass(edit: VehicleClassEdit, text: string, next = false): void {
    const key = this.key();
    const cur = this.current();
    if (key === null || !cur) return;
    this.decideClass(key, cur, edit, text);
    if (next) this.go(this.index() + 1);
  }

  private decideClass(key: string, cur: Ready, edit: VehicleClassEdit, text: string): void {
    const before = reviewOf(cur.doc);
    const entry: UndoEntry = {
      key, text, before, after: before, gtMark: false, markAdded: false, checkedBefore: !!cur.doc.uncertain_checked_at,
      swap: null, axles: null, cls: { edit, before: cur.doc.vehicle_class_review ?? null }, failed: false,
    };
    this.undos.update((u) => [...u, entry]);
    const scope = this.scope();
    if (scope) this.setSkip(scope.id, key, 0);
    this.last.set({ key, text, undo: false, state: 'saving' });
    this.write(key, before, entry, false);
  }

  /**
   * Take the action on the open item and move on to the next. `axles`: the edited axles it writes
   * (null: it keeps those loaded). `text`: its name in the bar under the card.
   */
  decide(action: ReviewAction, axles: LabelAxle[] | null = null, text = actionText(action)): void {
    const key = this.key();
    const cur = this.current();
    const scope = this.scope();
    if (key === null || !cur || !scope || !this.canDecide(action)) return;
    const cls = classEditOf(cur, action);
    if (cls) {
      this.decideClass(key, cur, cls.edit, cls.text);
      this.go(this.index() + 1);
      return;
    }
    const before = reviewOf(cur.doc);
    const after = applyAction(before, action, prelabelDependsOnGt(cur.doc));
    const swap = action.selectedPrelabel ? { axles: cur.doc.axles, source: prelabelSourceOf(cur.doc) } : null;
    const edit = axles ? { before: cur.doc.axles, after: axles } : null;
    const gtMark = action.status === 'gt_incorrect';
    const markAdded = gtMark && !cur.doc.ground_truth_incorrect;
    const checkedBefore = !!cur.doc.uncertain_checked_at;
    const entry: UndoEntry = {
      key, text, before, after, gtMark, markAdded, checkedBefore, swap, axles: edit, cls: null, failed: false,
    };
    this.show(key, after, markAdded ? 'add' : null, edit?.after ?? null, true);
    this.undos.update((u) => [...u, entry]);
    // decided in this scope: no longer a skip here
    this.setSkip(scope.id, key, 0);
    this.last.set({ key, text, undo: false, state: 'saving' });
    this.go(this.index() + 1);
    this.write(key, after, entry, false);
  }

  /** Take the last decision back and go to its item. */
  undo(): void {
    const entry = this.undos().at(-1);
    if (!entry) return;
    this.undos.update((u) => u.slice(0, -1));
    this.show(entry.key, entry.before, entry.markAdded ? 'remove' : null, entry.axles?.before ?? null, entry.checkedBefore);
    this.last.set({ key: entry.key, text: entry.text, undo: true, state: 'saving' });
    const i = this.queue().indexOf(entry.key);
    if (i >= 0) this.go(i);
    this.write(entry.key, entry.before, entry, true);
  }

  // --- loading ---------------------------------------------------------------------------------

  /** Load the open item, then the next one ahead; drop the points of the others. */
  private open(): void {
    const q = this.queue();
    const i = this.index();
    const near = new Set(q.slice(Math.max(0, i - 1), i + 2));
    if ([...this.clouds().keys()].some((k) => !near.has(k))) {
      this.clouds.update((m) => new Map([...m].filter(([k]) => near.has(k))));
    }
    const key = q[i];
    if (key === undefined) return;
    const gen = this.generation;
    void this.ensure(key).then(() => {
      if (gen !== this.generation || this.key() !== key) return;
      const next = this.queue()[this.index() + 1];
      if (next !== undefined) void this.ensure(next);
    });
  }

  private ensure(key: string): Promise<void> {
    const st = this.items().get(key);
    const needDoc = st === undefined || st.kind === 'error';
    if (!needDoc && this.clouds().has(key)) return Promise.resolve();
    const running = this.loads.get(key);
    if (running) return running;
    const p = this.fetch(key, needDoc, this.generation).finally(() => {
      if (this.loads.get(key) === p) this.loads.delete(key);
    });
    this.loads.set(key, p);
    return p;
  }

  /**
   * Opening a vehicle creates its label file (and imports its prelabel), as in the labeling view.
   * Without its selected frames (none, or they failed) the views show the aggregate.
   */
  private async fetch(key: string, withDoc: boolean, gen: number): Promise<void> {
    if (withDoc) this.setItem(key, { kind: 'loading' });
    try {
      const [v, aggregate, sf] = await Promise.all([
        withDoc ? this.api.vehicle(key, null) : Promise.resolve(null),
        this.api.points(key, null),
        this.api.selectedFrames(key).then(
          (set) => ({ set, error: null }),
          (err: unknown) => ({ set: null, error: isNotFound(err) ? null : errorMessage(err) }),
        ),
      ]);
      if (gen !== this.generation) return;
      if (v) this.take(key, v);
      const clouds: Clouds = { aggregate, frames: sf.set, framesError: sf.error };
      if (this.isNear(key)) this.clouds.update((m) => new Map(m).set(key, clouds));
    } catch (err) {
      if (gen === this.generation) this.setItem(key, { kind: 'error', message: errorMessage(err) });
    }
  }

  private take(key: string, v: WithEtag<VehicleResponse>): Ready {
    const r: Ready = {
      kind: 'ready', doc: v.body.doc, etag: v.etag, stale: v.body.stale, summary: v.body.summary,
      selected: v.body.selected_prelabel ?? null, proposal: v.body.vehicle_class_proposal ?? null,
    };
    this.setItem(key, r);
    this.onDisk.set(key, v.body.doc);
    this.vehicles.publish(v.body);
    return r;
  }

  private isNear(key: string): boolean {
    const i = this.queue().indexOf(key);
    return i >= 0 && Math.abs(i - this.index()) <= 1;
  }

  private setItem(key: string, st: ItemState): void {
    this.items.update((m) => new Map(m).set(key, st));
  }

  /** Forget a loaded item (it is read again); the open one and its neighbours are read at once. */
  private drop(key: string): void {
    this.items.update((m) => {
      const copy = new Map(m);
      copy.delete(key);
      return copy;
    });
    this.clouds.update((m) => {
      const copy = new Map(m);
      copy.delete(key);
      return copy;
    });
    if (this.isNear(key)) void this.ensure(key);
  }

  /**
   * Show a review (a GT mark added or removed, edited axles, checked for uncertain axles or not) on
   * the item before it is written.
   */
  private show(key: string, review: ReviewEdit, mark: 'add' | 'remove' | null, axles: LabelAxle[] | null, checked: boolean): void {
    const st = this.items().get(key);
    if (st?.kind !== 'ready') return;
    const now = new Date().toISOString();
    const doc = { ...st.doc, review: { ...st.doc.review, ...review } };
    if (mark === 'add') doc.ground_truth_incorrect = { by: 'user', reason: '', at: now };
    if (mark === 'remove') doc.ground_truth_incorrect = null;
    if (axles) doc.axles = axles;
    doc.uncertain_checked_at = checked ? (doc.uncertain_checked_at ?? now) : null;
    this.setItem(key, { ...st, doc });
  }

  // --- writing ---------------------------------------------------------------------------------

  private write(key: string, review: ReviewEdit, entry: UndoEntry, undo: boolean): void {
    const gen = this.generation;
    this.queued.set(key, (this.queued.get(key) ?? 0) + 1);
    this.pending.update((n) => n + 1);
    const job = async (): Promise<void> => {
      // the decision was never written: nothing to undo
      if (undo && entry.failed) {
        if (gen === this.generation) this.settle(key, undo, 'saved');
        return;
      }
      try {
        const cur = await this.loaded(key);
        if (entry.cls) {
          await this.writeClass(key, cur, entry.cls, undo);
          if (gen === this.generation) this.settle(key, undo, 'saved');
          return;
        }
        let axles = cur.doc.axles;
        let etag = cur.etag;
        let disk = this.onDisk.get(key) ?? cur.doc;
        const swap = entry.swap;
        // the verdict imports the selected-frames prelabel; its undo the prelabel there was before
        // (none before: the SF prelabel stays recorded, the axles and the review come back)
        if (swap && (!undo || swap.source !== null)) {
          const sf = !undo || swap.source === 'selected_frames';
          const re = await this.api.reimport(key, null, false, sf, etag);
          axles = re.body.doc.axles;
          etag = re.etag;
          disk = re.body.doc;
          this.onDisk.set(key, disk);
        }
        if (swap && undo) axles = swap.axles;
        if (entry.axles) axles = undo ? entry.axles.before : entry.axles.after;
        // the verdict marks the GT; its undo removes the mark if the verdict added it
        const mark = entry.gtMark ? (undo ? (entry.markAdded ? false : null) : true) : null;
        // a decision is given with the axles in view: they were checked for uncertain axles (its
        // undo removes the stamp unless there was one before)
        const checked = undo ? entry.checkedBefore : true;
        // the server resets OK / Not OK when the axles change and the status stays: write the
        // axles first, then the review
        const status = review.status;
        if ((status === 'ok' || status === 'not_ok') && disk.review.status === status && !sameAxles(axles, disk.axles)) {
          const first = await this.api.save(key, null, { axles, review: { status: 'unreviewed', comment: disk.review.comment } }, etag);
          etag = first.etag;
          this.onDisk.set(key, first.body.doc);
        }
        const r = await this.api.save(key, null, { axles, review, ground_truth_incorrect: mark, uncertain_checked: checked }, etag);
        this.onDisk.set(key, r.body.doc);
        // a later write of this key is queued: keep showing its review and axles
        const shown = this.items().get(key);
        const later = (this.queued.get(key) ?? 0) > 1 && shown?.kind === 'ready';
        const doc = later
          ? { ...r.body.doc, review: shown.doc.review, axles: shown.doc.axles, uncertain_checked_at: shown.doc.uncertain_checked_at }
          : r.body.doc;
        this.setItem(key, {
          kind: 'ready', doc, etag: r.etag, stale: cur.stale, summary: r.body.summary, selected: cur.selected, proposal: cur.proposal,
        });
        this.vehicles.publish(r.body);
        this.wrote.add(key);
        if (gen === this.generation) this.settle(key, undo, 'saved');
      } catch (err) {
        if (!undo) {
          entry.failed = true;
          this.undos.update((u) => u.filter((e) => e !== entry));
        }
        const why = isConflict(err) ? 'the label file was changed elsewhere' : errorMessage(err);
        this.notify.error(`${undo ? 'Undo of ' : ''}${entry.text} for ${shortId(key)} was not saved: ${why}.`);
        this.onDisk.delete(key);
        this.drop(key);
        // a failure stays in the bar even if another action came since
        if (gen === this.generation) this.last.set({ key, text: entry.text, undo, state: 'failed' });
      }
    };
    this.chain = this.chain
      .then(job)
      .catch(() => undefined)
      .finally(() => {
        this.pending.update((n) => n - 1);
        const n = (this.queued.get(key) ?? 1) - 1;
        if (n > 0) this.queued.set(key, n);
        else this.queued.delete(key);
      });
  }

  /**
   * Write a class decision (its undo: the one before, or none). Only the decision changes on disk;
   * the item keeps showing the review and axles of writes queued after it.
   */
  private async writeClass(key: string, cur: Ready, cls: NonNullable<UndoEntry['cls']>, undo: boolean): Promise<void> {
    const edit: VehicleClassEdit = undo ? (cls.before ? { restore: cls.before } : { vehicle_class: null }) : cls.edit;
    const r = await this.api.setVehicleClass(key, edit, cur.etag);
    this.onDisk.set(key, r.body.doc);
    const shown = this.items().get(key);
    const doc = shown?.kind === 'ready'
      ? { ...r.body.doc, review: shown.doc.review, axles: shown.doc.axles, uncertain_checked_at: shown.doc.uncertain_checked_at }
      : r.body.doc;
    this.setItem(key, { ...cur, doc, etag: r.etag, summary: r.body.summary });
    this.vehicles.publish(r.body);
    this.wrote.add(key);
  }

  /** The item with its latest ETag (read again if it was dropped). */
  private async loaded(key: string): Promise<Ready> {
    const st = this.items().get(key);
    return st?.kind === 'ready' ? st : this.take(key, await this.api.vehicle(key, null));
  }

  private settle(key: string, undo: boolean, state: LastAction['state']): void {
    this.last.update((l) => (l && l.key === key && l.undo === undo && l.state === 'saving' ? { ...l, state } : l));
  }
}

/** The scoped review: the verdicts of a scope, by side. */
@Injectable({ providedIn: 'root' })
export class ReviewSession extends CardSession<Scope> {
  constructor() {
    super(REVIEW_SKIPS_KEY);
  }

  /** The verdict on this side can be given on the open item (an SF verdict needs the SF prelabel). */
  canVerdict(side: Side): boolean {
    const action = this.scope()?.[side];
    return !!action && this.canDecide(action);
  }

  /** The verdict on this side of the scope on the open item; it moves on to the next. */
  verdict(side: Side): void {
    const action = this.scope()?.[side];
    if (action) this.decide(action);
  }

  /** Mark the open item Bad data, its comment added to the one there is (any scope); then the next. */
  markBad(comment: string): void {
    this.decide({ status: 'bad_data', comment });
  }
}
