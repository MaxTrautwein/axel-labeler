import { Component, DestroyRef, ElementRef, computed, effect, inject, signal, untracked, viewChild, viewChildren } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { Api } from '../core/api';
import { AppState } from '../core/app-state';
import { colorize } from '../core/colors';
import { ConfirmService } from '../core/dialog';
import {
  Axis, DEAD_PX, EditDraft, EditScope, EditSession, MoveMode, badDataReasons, editSignature, findEditScope, loadEditPrefs, loadVibrate,
  lockAxis,
} from '../core/edit';
import { EditorStore } from '../core/editor';
import { PointerTracker } from '../core/gestures';
import { compareGt, gtGuideFront } from '../core/gt';
import { Icon } from '../core/icon';
import { shortId } from '../core/keys';
import { AxelLabels, EditAxle, UNCERTAIN_FIELD, UNCERTAIN_TEXT, Uncertainty, isUncertain } from '../core/models';
import { Notify } from '../core/notify';
import {
  LastAction, SidePoints, cardPoints, closeUpColumns, loadReviewPrefs, orderQueue, saveReviewPrefs, skipsOf,
} from '../core/review';
import { SettingsStore } from '../core/settings';
import { VehicleFilter, VehicleStore, effectiveClass, filterFromParams, matches } from '../core/vehicles';
import { CardInfo } from '../review/card-info';
import { ReviewView } from '../review/review-view';
import { BadDataDialog } from './bad-data-dialog';
import { ClassPick } from '../review/class-picker';
import { ClassSheet } from '../review/class-sheet';
import { TaskIndicator } from '../task-indicator/task-indicator';

/** On the side view a drag starting this close to an axle's rim (px) moves it (or all); elsewhere it pans. */
const REACH_PX = 32;
/** Nudges by key (m); with Shift ten times as much. */
const NUDGE_M = 0.01;
/** A save counts once the open vehicle has been shown this long (ms): a double tap never saves the next one unseen. */
const SAVE_GUARD_MS = 600;

/** What the pointers do: edit the axles, pan a view (one pointer), or pinch and pan it (two). */
type Gesture =
  | { kind: 'move'; view: ReviewView; which: 'all' | number; axis: Axis | null; dead: number; scale: number }
  | { kind: 'pan'; view: ReviewView }
  | { kind: 'pinch'; view: ReviewView }
  | { kind: 'none'; view: ReviewView | null };

/**
 * The phone edit: one vehicle at a time as a card, as in the review (side view and one close-up per
 * axle). One finger edits, two fingers pan and zoom the view under them, a double tap fits it.
 *
 * In a close-up any drag moves its axle (Move: One) or all axles (Move: All); on the side view a drag
 * that starts at an axle moves all axles (All) or that axle (One), elsewhere it pans (so a pinch that
 * starts with one finger does not drag the axles). A drag keeps to the axis it starts along. The
 * edits are a draft with its own undo until **Save + OK**, **Save** or **Bad data** writes them (in
 * the background, as the review's verdicts, with undo of the save).
 */
@Component({
  selector: 'app-edit',
  imports: [RouterLink, Icon, ReviewView, CardInfo, BadDataDialog, ClassSheet, TaskIndicator],
  templateUrl: './edit.html',
  styleUrl: './edit.css',
  host: {
    '(window:keydown)': 'keydown($event)',
    '(document:pointerdown)': 'outside($event)',
    '(contextmenu)': '$event.preventDefault()',
  },
})
export class Edit {
  readonly session = inject(EditSession);
  readonly app = inject(AppState);
  private readonly api = inject(Api);
  private readonly settings = inject(SettingsStore);
  private readonly vehicles = inject(VehicleStore);
  private readonly ed = inject(EditorStore);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmService);

  readonly draft = new EditDraft();
  readonly mode = signal<MoveMode>('all');
  /** The scope's Move: each vehicle starts with it. */
  private defaultMode: MoveMode = 'all';
  /** Add is armed: the next tap on a view places a new axle there. */
  readonly adding = signal(false);
  /** The Bad data dialog is open. */
  readonly badOpen = signal(false);
  /** The class sheet of the open vehicle is open. */
  readonly classOpen = signal(false);
  /** The popover with the uncertainty marks of the selected axle is open. */
  readonly uncOpen = signal(false);
  readonly uncText = UNCERTAIN_TEXT;
  readonly isUncertain = isUncertain;
  readonly sidePoints = signal<SidePoints>(loadReviewPrefs().sidePoints);
  /** The queue is set up. */
  readonly ready = signal(false);
  private readonly vibrate = loadVibrate();
  /** A drag keeps to the direction it starts in (an option of the start page). */
  private readonly axisLock = loadEditPrefs().axisLock;

  private readonly views = viewChildren(ReviewView);
  private readonly closeups = viewChild<ElementRef<HTMLElement>>('closeups');

  // --- the open item ---------------------------------------------------------------------------

  readonly scope = this.session.scope;
  readonly key = this.session.key;
  readonly doc = computed(() => this.session.current()?.doc ?? null);
  readonly clouds = this.session.currentClouds;
  readonly frames = computed(() => this.clouds()?.frames ?? null);
  readonly noFrames = computed(() => this.clouds() !== null && this.frames() === null);
  readonly sideShown = computed<SidePoints>(() => (this.noFrames() ? 'aggregate' : this.sidePoints()));
  readonly shown = computed(() => cardPoints(this.clouds(), this.sidePoints()));
  readonly loading = computed(() => !this.session.done() && (!this.doc() || !this.clouds()) && this.session.item()?.kind !== 'error');
  readonly error = computed(() => {
    const it = this.session.item();
    return it?.kind === 'error' ? it.message : null;
  });
  /** The draft's axles, front to back. */
  readonly axles = this.draft.sorted;
  readonly selectedIndex = computed(() => this.axles().findIndex((a) => a.key === this.draft.selectedKey()));
  readonly selected = this.draft.selected;
  private readonly gt = computed(() =>
    compareGt(
      this.doc()?.ground_truth?.axle_space,
      this.axles().filter((a) => a.type === 'axle').map((a) => a.y),
      this.app.config().gt_tolerance_m,
    ),
  );
  /** No GT guide where the GT is marked incorrect. */
  readonly guide = computed(() => (this.doc()?.ground_truth_incorrect ? null : gtGuideFront(this.axles(), this.gt().values)));
  private readonly aggregateColors = computed(() => {
    const s = this.settings.colorSpec();
    return colorize(this.clouds()?.aggregate ?? null, s.colorBy, s.scale).index;
  });
  private readonly frameColors = computed(() => {
    const s = this.settings.colorSpec();
    return colorize(this.frames()?.points ?? null, s.colorBy, s.scale).index;
  });
  readonly overviewColors = computed(() => (this.shown().overviewDense ? this.frameColors() : this.aggregateColors()));
  readonly closeupColors = computed(() => (this.shown().closeupsDense ? this.frameColors() : this.aggregateColors()));
  private readonly closeupsBox = signal<[number, number]>([0, 0]);
  readonly cols = computed(() => closeUpColumns(this.axles().length, ...this.closeupsBox()));
  /** The open item was skipped before, in this scope or in the other one (null: never). */
  readonly skipInfo = computed<{ text: string; title: string } | null>(() => {
    const k = this.key();
    const s = this.scope();
    if (k === null || !s) return null;
    const { here, elsewhere } = skipsOf(this.session.skips(), s.id, k);
    if (!here && !elsewhere.length) return null;
    const lines = [...(here ? [{ id: s.id, n: here }] : []), ...elsewhere].map(({ id, n }) => `${findEditScope(id)?.name ?? 'A scope that is gone'}: ${n}×`);
    const text = here ? `Skipped ${here}× here${elsewhere.length ? ' + elsewhere' : ''}` : 'Skipped elsewhere';
    return { text, title: `Skipped in\n${lines.join('\n')}` };
  });

  readonly total = computed(() => this.session.queue().length);
  readonly position = computed(() => Math.min(this.session.index() + 1, this.total()));
  readonly percent = computed(() => (this.total() ? (100 * this.session.index()) / this.total() : 0));
  readonly isLift = computed(() => this.selected()?.type === 'lift_axle');
  /** The reasons the Bad data dialog offers: those used before. */
  readonly reasons = computed(() => badDataReasons(this.vehicles.all()));
  readonly shortId = shortId;

  /** The vehicle and the label file the draft was taken from. */
  private draftKey: string | null = null;
  private draftDoc: AxelLabels | null = null;
  /** The vehicle last shown whole (its label file and points), and since when (performance.now). */
  private shownKey: string | null = null;
  private shownAt = 0;

  constructor() {
    const q = this.route.snapshot.queryParamMap;
    const scope = findEditScope(q.get('scope'));
    if (!scope) {
      this.notify.error('This edit scope is not there. Choose one.');
      void this.router.navigate(['/edit'], { replaceUrl: true });
    } else {
      this.defaultMode = scope.move;
      this.mode.set(scope.move);
      const filter = filterFromParams((k) => q.get(k));
      const signature = editSignature(scope, filter);
      const at = q.get('at');
      if (this.session.resume(signature, at)) this.ready.set(true);
      else void this.setup(signature, scope, filter, at);
    }

    // the URL follows the open item, so a reload (a discarded tab) comes back to it
    effect(() => {
      const k = this.session.key();
      if (!this.ready()) return;
      untracked(() => {
        void this.router.navigate([], { queryParams: { at: k }, queryParamsHandling: 'merge', replaceUrl: true });
      });
    });

    // the draft follows the open item; a new state of the same item replaces it only if unedited.
    // Another item starts with the scope's Move again (a switch is for the one vehicle).
    effect(() => {
      const key = this.session.key();
      const doc = this.doc();
      untracked(() => {
        if (key === this.draftKey && doc === this.draftDoc) return;
        const other = key !== this.draftKey;
        this.draftKey = key;
        this.draftDoc = doc;
        if (other || !this.draft.dirty()) this.draft.reset(doc?.axles ?? []);
        if (other) {
          this.adding.set(false);
          this.badOpen.set(false);
          this.uncOpen.set(false);
          this.mode.set(this.defaultMode);
        }
      });
    });

    // the marks popover belongs to the selected axle: none selected, none open
    effect(() => {
      if (this.draft.selectedKey() === null) untracked(() => this.uncOpen.set(false));
    });

    // when the open vehicle is shown whole (see save)
    effect(() => {
      const key = this.key();
      if (key === null || this.loading() || this.error()) return;
      untracked(() => {
        if (key === this.shownKey) return;
        this.shownKey = key;
        this.shownAt = performance.now();
      });
    });

    effect((onCleanup) => {
      const el = this.closeups()?.nativeElement;
      if (!el) return;
      const ro = new ResizeObserver(([e]) => this.closeupsBox.set([e.contentRect.width, e.contentRect.height]));
      ro.observe(el);
      onCleanup(() => ro.disconnect());
    });

    inject(DestroyRef).onDestroy(() => {
      // the labeling view holds an older copy of a vehicle the edit wrote: read it again
      void this.session.idle().then(() => {
        const id = this.ed.id();
        if (id && this.ed.frame() === null && this.session.wrote.has(id) && !this.ed.dirty()) void this.ed.reloadFromDisk();
      });
    });
  }

  private async setup(signature: string, scope: EditScope, filter: VehicleFilter, at: string | null): Promise<void> {
    if (this.vehicles.all().length === 0) await this.vehicles.refresh();
    const keys = this.vehicles.all().filter((v) => matches(v, filter)).map((v) => v.id);
    this.session.begin(signature, scope, orderQueue(keys, scope.id, this.session.skips()).keys, at);
    this.ready.set(true);
  }

  // --- actions ---------------------------------------------------------------------------------

  /**
   * Save the draft: with OK, or (`ok` false) without a verdict; then the next vehicle. Only once the
   * vehicle has been shown for SAVE_GUARD_MS, so the second tap of a double tap does not save the next.
   */
  save(ok: boolean): void {
    if (!this.session.current() || (!ok && !this.draft.dirty()) || this.tooSoon()) return;
    this.session.save(this.draft.toSave(), ok);
    if (this.vibrate) navigator.vibrate?.(15);
  }

  private tooSoon(): boolean {
    return this.loading() || this.key() !== this.shownKey || performance.now() - this.shownAt < SAVE_GUARD_MS;
  }

  /** Decide on the class of the open vehicle (saved at once, on its own; it does not move on). */
  pickClass(p: ClassPick): void {
    this.classOpen.set(false);
    if (this.session.current()) this.session.setClass(p.edit, p.text);
  }

  openBad(): void {
    if (this.session.current()) this.badOpen.set(true);
  }

  /** Mark the open vehicle Bad data with this comment (edited axles are saved with it); then the next. */
  markBad(comment: string): void {
    const c = comment.trim();
    this.badOpen.set(false);
    if (!c || !this.session.current()) return;
    this.session.markBad(this.draft.dirty() ? this.draft.toSave() : null, c);
    if (this.vibrate) navigator.vibrate?.(15);
  }

  /** Leave the open vehicle without saving: ask first if it was edited. */
  async leave(to: 'skip' | 'back'): Promise<void> {
    if (!(await this.discardOk())) return;
    if (to === 'skip') this.session.skip();
    else this.session.back();
  }

  /** Take the last save back (and go to its vehicle): its edits are lost if there are any. */
  async undoSave(): Promise<void> {
    if (!this.session.canUndo() || !(await this.discardOk())) return;
    this.session.undo();
    if (this.vibrate) navigator.vibrate?.([10, 60, 10]);
  }

  end(): void {
    void this.router.navigate(['/edit']);
  }

  /** For the route: leaving with unsaved edits asks first. */
  canLeave(): Promise<boolean> {
    return this.discardOk();
  }

  private async discardOk(): Promise<boolean> {
    const key = this.key();
    if (!this.draft.dirty() || key === null) return true;
    const ok = await this.confirm.ask({
      title: 'Discard your changes?',
      text: `The axles of ${shortId(key)} were changed and not saved.`,
      cancel: 'Keep editing',
      confirm: 'Discard changes',
      danger: true,
    });
    if (ok) this.draft.reset(this.doc()?.axles ?? []);
    return ok;
  }

  setMode(m: MoveMode): void {
    this.mode.set(m);
  }

  /** The radius of all axles (Move: All) or of the selected one changes by dr. */
  resize(dr: number): void {
    this.draft.resize(this.mode() === 'all' ? 'all' : 'selected', dr);
  }

  /** The radius buttons work: on all axles (Move: All), or on the selected one. */
  readonly canResize = computed(() => (this.mode() === 'all' ? this.axles().length > 0 : this.selected() !== null));

  toggleAdd(): void {
    this.adding.update((a) => !a && this.doc() !== null);
  }

  /** Open or close the popover with the uncertainty marks of the selected axle. */
  toggleUncOpen(): void {
    this.uncOpen.update((o) => !o && this.selected() !== null);
    if (this.uncOpen()) this.adding.set(false);
  }

  /** Set or take off a mark from the popover; the checkbox lets go of the focus, so the keys work on. */
  toggleUncertain(which: Uncertainty, e: Event): void {
    this.draft.toggleUncertain(which);
    (e.target as HTMLElement).blur();
  }

  /** `Uncertain axle, Uncertain lift`: the marks of the axle. */
  uncMarks(a: EditAxle): string {
    return (['axle', 'lift'] as const).filter((w) => a[UNCERTAIN_FIELD[w]]).map((w) => UNCERTAIN_TEXT[w]).join(', ');
  }

  /** Close the marks popover on a tap elsewhere (its own taps do not get here, see the template). */
  outside(e: Event): void {
    if (this.uncOpen() && !(e.target as Element | null)?.closest?.('.unc-btn, .unc-pop')) this.uncOpen.set(false);
  }

  undoEdit(): void {
    this.draft.undo();
    this.fitCloseups(null);
  }

  redoEdit(): void {
    this.draft.redo();
    this.fitCloseups(null);
  }

  /** Show the side view with the aggregate's points or with the selected frames; kept per browser. */
  setSidePoints(s: SidePoints): void {
    this.sidePoints.set(s);
    saveReviewPrefs({ ...loadReviewPrefs(), sidePoints: s });
  }

  fitAll(): void {
    for (const v of this.views()) v.fit();
  }

  lastText(l: LastAction): string {
    const what = `${l.text} · ${shortId(l.key)}`;
    if (l.state === 'failed') return `Not saved: ${what}`;
    if (l.undo) return l.state === 'saving' ? `Undoing: ${what}` : `Undone: ${what}`;
    return l.state === 'saving' ? `Saving: ${what}` : `Saved: ${what}`;
  }

  /** Go to the vehicle of the last action (after a failure). */
  showLast(): void {
    const l = this.session.last();
    const i = l ? this.session.queue().indexOf(l.key) : -1;
    if (i >= 0 && i !== this.session.index()) void this.discardOk().then((ok) => ok && this.session.go(i));
  }

  /** Place a new axle at y, then fit its depth on the points (the selected frames if any). */
  private add(y: number): void {
    const key = this.key();
    const c = this.clouds();
    if (key === null || !this.doc()) return;
    const s = this.session.current()?.summary;
    const a = this.draft.add(y, c?.aggregate.bounds.xMax ?? null, s ? effectiveClass(s) : null);
    this.adding.set(false);
    void this.fitDepth(key, a);
  }

  private async fitDepth(key: string, a: EditAxle): Promise<void> {
    try {
      const fit = await this.api.autodepth(key, null, a.y, a.z, a.radius, this.frames() !== null);
      if (this.key() === key && this.draft.axles().some((x) => x.key === a.key)) this.draft.patch(a.key, { x_min: fit.x_min, x_max: fit.x_max });
    } catch {
      // the depth of the other axles stays
    }
  }

  /** The close-ups re-centre on their axles, except the one the gesture was made in. */
  private fitCloseups(except: ReviewView | null): void {
    for (const v of this.views()) if (v !== except && v.focus() !== null) v.fit();
  }

  // --- pointers --------------------------------------------------------------------------------

  private readonly tracker = new PointerTracker();
  private gesture: Gesture = { kind: 'none', view: null };

  down(e: PointerEvent): void {
    const first = this.tracker.count === 0;
    // a control takes a first pointer; a second one on it still makes a pinch
    if (first && (e.target as Element).closest('button, a, input, select, textarea')) return;
    const view = this.viewAt(e.target);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.tracker.down(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    if (!first) {
      // a second finger: pinch the view (a drag of the axles goes back)
      if (this.gesture.kind === 'move') this.draft.end(false);
      const v = this.gesture.view ?? view;
      this.gesture = v ? { kind: 'pinch', view: v } : { kind: 'none', view: null };
      return;
    }
    if (!view) {
      this.gesture = { kind: 'none', view: null };
    } else if (e.pointerType === 'mouse' && e.button !== 0) {
      // the right or middle button pans
      this.gesture = { kind: 'pan', view };
    } else if (this.adding() || !this.doc()) {
      // a tap adds (see up); a drag finds the place first
      this.gesture = { kind: 'pan', view };
    } else {
      const which = this.moves(view, e.clientX, e.clientY);
      if (which === null) {
        this.gesture = { kind: 'pan', view };
      } else {
        this.draft.begin();
        // moving one axle selects it, as in the labeling view
        if (which !== 'all') this.draft.select(which);
        const dead = e.pointerType === 'mouse' ? DEAD_PX.mouse : DEAD_PX.touch;
        this.gesture = { kind: 'move', view, which, axis: null, dead, scale: view.pxPerM() };
      }
    }
  }

  move(e: PointerEvent): void {
    const m = this.tracker.move(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    const g = this.gesture;
    if (!m || g.kind === 'none') return;
    if (g.kind === 'pinch') {
      if (m.kind === 'pinch') g.view.zoomAt(m.cx, m.cy, m.factor);
      g.view.panBy(m.stepX, m.stepY);
    } else if (g.kind === 'pan') {
      g.view.panBy(m.stepX, m.stepY);
    } else {
      g.axis = lockAxis(m.dx, m.dy, g.axis, this.axisLock, g.dead);
      if (g.axis) this.draft.moveFrom(g.which, g.axis !== 'v' ? m.dx / g.scale : 0, g.axis !== 'h' ? -m.dy / g.scale : 0);
    }
  }

  up(e: PointerEvent): void {
    const end = this.tracker.up(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    if (!end) return;
    const g = this.gesture;
    this.gesture = { kind: 'none', view: null };
    if (g.kind === 'move') {
      this.draft.end(true);
      // it moved the axles: the other close-ups follow them
      if (g.axis) this.fitCloseups(g.view);
    }
    if (!g.view || end.multi) return;
    if (end.doubleTap) {
      g.view.fit();
    } else if (end.tap) {
      if (this.adding()) this.add(g.view.worldAt(e.clientX, e.clientY)[0]);
      else this.draft.select(this.axleAt(g.view, e.clientX, e.clientY));
    }
  }

  cancel(): void {
    this.tracker.cancel();
    if (this.gesture.kind === 'move') this.draft.end(false);
    this.gesture = { kind: 'none', view: null };
  }

  wheel(e: WheelEvent): void {
    const v = this.viewAt(e.target);
    if (!v) return;
    e.preventDefault();
    v.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
  }

  /**
   * What a drag starting here moves: all axles, the one with this key, or nothing (it pans). In a
   * close-up any drag moves; on the side view only one that starts at an axle.
   */
  private moves(view: ReviewView, x: number, y: number): 'all' | number | null {
    const all = this.mode() === 'all';
    const f = view.focus();
    if (f !== null) return all ? 'all' : (this.axles()[f]?.key ?? null);
    const near = this.nearest(view, x, y);
    return near === null ? null : all ? 'all' : near;
  }

  /** The axle a tap selects: a close-up's own, or on the side view the one next to it (or none). */
  private axleAt(view: ReviewView, x: number, y: number): number | null {
    const f = view.focus();
    return f !== null ? (this.axles()[f]?.key ?? null) : this.nearest(view, x, y);
  }

  /** The axle whose circle is nearest to the screen point, if within REACH_PX of it. */
  private nearest(view: ReviewView, x: number, y: number): number | null {
    let best: number | null = null;
    let bestD = REACH_PX;
    for (const a of this.draft.axles()) {
      const [sx, sy] = view.clientAt(a.y, a.z);
      const d = Math.max(0, Math.hypot(x - sx, y - sy) - a.radius * view.pxPerM());
      if (d <= bestD) {
        best = a.key;
        bestD = d;
      }
    }
    return best;
  }

  private viewAt(target: EventTarget | null): ReviewView | null {
    const el = (target as Element | null)?.closest?.('app-review-view');
    return el ? (this.views().find((v) => v.element === el) ?? null) : null;
  }

  // --- keys ------------------------------------------------------------------------------------

  keydown(e: KeyboardEvent): void {
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select, [contenteditable]') || document.querySelector('.modal')) return;
    const k = e.key;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && k.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.redoEdit();
      else this.undoEdit();
      return;
    }
    if (mod || e.altKey) return;
    const step = e.shiftKey ? 10 * NUDGE_M : NUDGE_M;
    const nudge: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (nudge[k]) {
      e.preventDefault();
      this.draft.nudge(this.mode() === 'all' ? 'all' : 'selected', ...nudge[k]);
    } else if (k === 'Enter') {
      e.preventDefault();
      if (!e.repeat) this.save(!e.shiftKey);
    } else if (k === 'PageDown') {
      e.preventDefault();
      void this.leave('skip');
    } else if (k === 'PageUp') {
      e.preventDefault();
      void this.leave('back');
    } else if (k === 'Backspace') {
      e.preventDefault();
      void this.undoSave();
    } else if (k === 'Delete') {
      this.draft.deleteSelected();
    } else if (k === '[' || k === ']' || k === '{' || k === '}') {
      this.resize((k === '[' || k === '{' ? -1 : 1) * step);
    } else if (/^[1-9]$/.test(k)) {
      const a = this.axles()[Number(k) - 1];
      if (a) this.draft.select(a.key);
    } else if (k === 'm' || k === 'M') {
      this.setMode(this.mode() === 'all' ? 'one' : 'all');
    } else if (k === 'a' || k === 'A') {
      this.toggleAdd();
    } else if (k === 'b' || k === 'B') {
      e.preventDefault();
      this.openBad();
    } else if (k === 't' || k === 'T') {
      this.draft.toggleType();
    } else if (k === 'u' || k === 'U') {
      // by Shift, not by case: Caps Lock does not turn one mark into the other
      this.draft.toggleUncertain(e.shiftKey ? 'lift' : 'axle');
    } else if (k === 'f' || k === 'F') {
      this.fitAll();
    } else if ((k === 's' || k === 'S') && this.frames()) {
      this.setSidePoints(this.sidePoints() === 'aggregate' ? 'selected_frames' : 'aggregate');
    } else if (k === 'Escape') {
      if (this.uncOpen()) this.uncOpen.set(false);
      else if (this.adding()) this.adding.set(false);
      else this.end();
    }
  }
}
