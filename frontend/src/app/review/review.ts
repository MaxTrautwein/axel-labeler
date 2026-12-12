import { Component, DestroyRef, ElementRef, computed, effect, inject, signal, untracked, viewChild, viewChildren } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { AppState } from '../core/app-state';
import { colorize } from '../core/colors';
import { EditorStore } from '../core/editor';
import { PointerTracker, Swipe, classifySwipe, swipeHint } from '../core/gestures';
import { GT_WORD, compareGt, gtGuideFront } from '../core/gt';
import { Icon, IconName } from '../core/icon';
import { shortId, splitKey } from '../core/keys';
import { GtState, PrelabelAxle, REVIEW_STATUS_TEXT, ReviewStatus, prelabelSourceOf } from '../core/models';
import { Notify } from '../core/notify';
import {
  GESTURE_MODES,
  GestureMode,
  LastAction,
  ReviewAction,
  ReviewSession,
  Scope,
  Side,
  SidePoints,
  VERDICT_ICON,
  Verdict,
  actionText,
  cardPoints,
  closeUpColumns,
  findScope,
  loadReviewPrefs,
  orderQueue,
  saveReviewPrefs,
  scopeText,
  sessionSignature,
  showsSelectedPrelabel,
  skipsOf,
  usesSelectedPrelabel,
} from '../core/review';
import { SettingsStore } from '../core/settings';
import { CLASS_SHORT, REVIEW_ICON, VehicleFilter, VehicleStore, classOf, filterFromParams, matches } from '../core/vehicles';
import { ReviewView } from './review-view';

type Tone = 'success' | 'danger' | 'warning' | 'neutral';

const STATUS_TONE: Record<Verdict, Tone> = {
  ok: 'success', not_ok: 'danger', bad_data: 'warning', unreviewed: 'neutral', gt_incorrect: 'warning',
};
const GT_ICON: Record<GtState, IconName> = {
  match: 'check', gap_mismatch: 'x', count_mismatch: 'x', missing: 'circle-dashed', invalid: 'alert-triangle',
  incorrect: 'alert-triangle',
};
const MOTION = 'transform 150ms ease-out';
const MOTION_MS = 150;

/**
 * The scoped review: one vehicle at a time as a card (overview and one close-up per axle), two
 * verdicts (left / right) and skip (up), or three verdicts (up too, no skip), and back (down), by
 * swipes, buttons or keys; undo.
 *
 * All gestures are handled here, the views only draw: the card (card swipe), or the views and the
 * pad (swipe pad, buttons only) take the pointers. Two fingers pinch the view under them; a drag
 * that starts on a zoomed-in view pans it; a double tap fits it again.
 */
@Component({
  selector: 'app-review',
  imports: [RouterLink, Icon, ReviewView],
  templateUrl: './review.html',
  styleUrl: './review.css',
  host: {
    '(window:keydown)': 'keydown($event)',
    '(contextmenu)': '$event.preventDefault()',
  },
})
export class Review {
  readonly session = inject(ReviewSession);
  readonly app = inject(AppState);
  private readonly settings = inject(SettingsStore);
  private readonly vehicles = inject(VehicleStore);
  private readonly ed = inject(EditorStore);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly notify = inject(Notify);

  readonly mode = signal<GestureMode>('swipe');
  /** The points the side view shows, as chosen (stored per browser). */
  readonly sidePoints = signal<SidePoints>('aggregate');
  /** The queue is set up. */
  readonly ready = signal(false);
  private vibrate = true;
  /** The custom scopes, to name those a vehicle was skipped in. */
  private customScopes: readonly Scope[] = [];

  private readonly views = viewChildren(ReviewView);
  private readonly card = viewChild<ElementRef<HTMLElement>>('card');
  private readonly pad = viewChild<ElementRef<HTMLElement>>('pad');
  private readonly closeups = viewChild<ElementRef<HTMLElement>>('closeups');

  // --- the open item ---------------------------------------------------------------------------

  readonly scope = this.session.scope;
  readonly key = this.session.key;
  readonly doc = computed(() => this.session.current()?.doc ?? null);
  readonly clouds = this.session.currentClouds;
  /** The selected frames of the open item (null: none, or not loaded yet). */
  readonly frames = computed(() => this.clouds()?.frames ?? null);
  /** The loaded item has no selected frames (none, or they failed): everything shows the aggregate. */
  readonly noFrames = computed(() => this.clouds() !== null && this.frames() === null);
  /** What the side view shows: the choice, unless the item has no selected frames. */
  readonly sideShown = computed<SidePoints>(() => (this.noFrames() ? 'aggregate' : this.sidePoints()));
  /** The points each view draws. */
  readonly shown = computed(() => cardPoints(this.clouds(), this.sidePoints()));
  readonly loading = computed(() => !this.session.done() && (!this.doc() || !this.clouds()) && this.session.item()?.kind !== 'error');
  readonly error = computed(() => {
    const it = this.session.item();
    return it?.kind === 'error' ? it.message : null;
  });
  /** Front to back. */
  readonly axles = computed(() => [...(this.doc()?.axles ?? [])].sort((a, b) => b.y - a.y));
  readonly gt = computed(() =>
    compareGt(
      this.doc()?.ground_truth?.axle_space,
      this.axles().filter((a) => a.type === 'axle').map((a) => a.y),
      this.app.config().gt_tolerance_m,
    ),
  );
  /** The vehicle's GT is marked incorrect: the card says so and draws no GT guide. */
  readonly gtMarked = computed(() => !!this.doc()?.ground_truth_incorrect);
  readonly guide = computed(() => (this.gtMarked() ? null : gtGuideFront(this.axles(), this.gt().values)));
  /** The scope uses the selected-frames prelabel or has Not OK: the card shows it (null: the item has none). */
  readonly sfShown = computed(() => {
    const s = this.scope();
    return !!s && showsSelectedPrelabel(s);
  });
  readonly sfPrelabel = computed(() => (this.sfShown() ? (this.session.current()?.selected ?? null) : null));
  readonly proposals = computed<readonly PrelabelAxle[]>(() => this.sfPrelabel()?.axles ?? []);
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
  /** A note on the selected frames of the open item, for the info line. */
  readonly framesNote = computed<{ text: string; tone: Tone; title: string } | null>(() => {
    const c = this.clouds();
    if (!c) return null;
    if (c.framesError) {
      return {
        text: 'Selected frames failed', tone: 'warning',
        title: `Loading selected_frames.pcd failed: ${c.framesError}. The views show the aggregate.`,
      };
    }
    if (!c.frames) {
      return { text: 'No selected frames', tone: 'neutral', title: 'This vehicle has no selected_frames.pcd: the views show the aggregate.' };
    }
    if (!c.frames.sameTransform) {
      return {
        text: 'Other transform', tone: 'warning',
        title: 'selected_frames.pcd was made with another transform than the aggregate: the labels can be off by a few cm on its points.',
      };
    }
    return null;
  });
  /** Size of the close-up area (px), for its columns. */
  private readonly closeupsBox = signal<[number, number]>([0, 0]);
  readonly cols = computed(() => closeUpColumns(this.axles().length, ...this.closeupsBox()));
  readonly summary = computed(() => {
    const k = this.key();
    return k === null ? null : (this.vehicles.all().find((v) => v.id === k) ?? this.session.current()?.summary ?? null);
  });
  readonly info = computed(() => {
    const k = this.key();
    const doc = this.doc();
    if (k === null) return null;
    const s = this.summary();
    const regular = this.axles().filter((a) => a.type === 'axle').length;
    const lift = this.axles().length - regular;
    const gtState: GtState = this.gtMarked() ? 'incorrect' : this.gt().state;
    const status = doc?.review.status ?? s?.review_status ?? 'unreviewed';
    const cls = s ? classOf(s) : 'none';
    return {
      id: shortId(k),
      day: splitKey(k).day,
      cls: cls === 'none' ? (s?.vehicle_class ?? '') : CLASS_SHORT[cls],
      axles: doc ? `${regular} axle${regular === 1 ? '' : 's'}${lift ? ` + ${lift} lift` : ''}` : '',
      gt: doc ? { text: gtState === 'missing' ? 'No GT' : `GT ${GT_WORD[gtState].text.toLowerCase()}`, tone: GT_WORD[gtState].tone, icon: GT_ICON[gtState] } : null,
      status: { text: REVIEW_STATUS_TEXT[status], tone: STATUS_TONE[status], icon: REVIEW_ICON[status] },
      comment: doc?.review.comment ?? '',
      stale: this.session.current()?.stale ?? false,
      sf: doc ? this.sfInfo() : null,
      skipped: this.skipInfo(),
    };
  });
  /** The open item was skipped before, in this scope or in others (null: never). */
  private readonly skipInfo = computed<{ text: string; title: string } | null>(() => {
    const k = this.key();
    const s = this.scope();
    if (k === null || !s) return null;
    const { here, elsewhere } = skipsOf(this.session.skips(), s.id, k);
    if (!here && !elsewhere.length) return null;
    const lines = [...(here ? [{ id: s.id, n: here }] : []), ...elsewhere].map(({ id, n }) => {
      const sc = findScope(id, this.customScopes);
      return `${sc ? scopeText(sc) : 'A deleted scope'}: ${n}×`;
    });
    const text = here ? `Skipped ${here}× here${elsewhere.length ? ' + elsewhere' : ''}` : 'Skipped elsewhere';
    return { text, title: `Skipped in\n${lines.join('\n')}` };
  });
  /** The selected-frames prelabel against the GT, and whether it is the prelabel in use. */
  private readonly sfInfo = computed<{ text: string; tone: Tone; icon: IconName; title: string; inUse: boolean } | null>(() => {
    const doc = this.doc();
    if (!this.sfShown() || !doc) return null;
    const sf = this.sfPrelabel();
    if (!sf) {
      const s = this.scope();
      return {
        text: 'No SF prelabel', tone: 'neutral', icon: 'circle-dashed', inUse: false,
        title: s && usesSelectedPrelabel(s)
          ? 'This vehicle has no selected-frames prelabel: only the other verdicts are open.'
          : 'This vehicle has no selected-frames prelabel.',
      };
    }
    const regular = sf.axles.filter((a) => a.type === 'axle');
    const state = compareGt(doc.ground_truth?.axle_space ?? sf.ground_truth?.axle_space, regular.map((a) => a.y), this.app.config().gt_tolerance_m).state;
    const lift = sf.axles.length - regular.length;
    return {
      text: state === 'missing' ? 'SF prelabel' : `SF GT ${GT_WORD[state].text.toLowerCase()}`,
      tone: GT_WORD[state].tone,
      icon: GT_ICON[state],
      inUse: prelabelSourceOf(doc) === 'selected_frames',
      title: `Selected-frames prelabel (SF1…, dashed): ${regular.length} axle${regular.length === 1 ? '' : 's'}${lift ? ` + ${lift} lift` : ''}`,
    };
  });

  readonly total = computed(() => this.session.queue().length);
  readonly position = computed(() => Math.min(this.session.index() + 1, this.total()));
  readonly percent = computed(() => (this.total() ? (100 * this.session.index()) / this.total() : 0));
  readonly scopeName = computed(() => {
    const s = this.scope();
    return s ? scopeText(s) : '';
  });

  // --- gestures --------------------------------------------------------------------------------

  private readonly tracker = new PointerTracker();
  /** What the gesture moves: the card (card swipe or pad), a view, or nothing. */
  private target: 'card' | 'pad' | 'view' | null = null;
  private view: ReviewView | null = null;
  /** While swiping: the direction and how close to a swipe (0…1), for the stamp. */
  readonly hint = signal<{ dir: Swipe; t: number } | null>(null);
  private flying: ReturnType<typeof setTimeout> | null = null;
  private readonly reduceMotion =
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  readonly actionText = actionText;
  readonly reviewIcon = VERDICT_ICON;

  constructor() {
    const q = this.route.snapshot.queryParamMap;
    const prefs = loadReviewPrefs();
    this.vibrate = prefs.vibrate;
    this.customScopes = prefs.custom;
    this.sidePoints.set(prefs.sidePoints);
    const mode = q.get('mode') as GestureMode;
    this.mode.set(GESTURE_MODES.includes(mode) ? mode : prefs.mode);
    const scope = findScope(q.get('scope'), prefs.custom);
    if (!scope) {
      this.notify.error('This review scope is not there (any more). Choose one.');
      void this.router.navigate(['/review'], { replaceUrl: true });
    } else {
      const filter = filterFromParams((k) => q.get(k));
      const signature = sessionSignature(scope, filter);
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

    // the close-up area changes with the layout (phone turned round): its columns follow
    effect((onCleanup) => {
      const el = this.closeups()?.nativeElement;
      if (!el) return;
      const ro = new ResizeObserver(([e]) => this.closeupsBox.set([e.contentRect.width, e.contentRect.height]));
      ro.observe(el);
      onCleanup(() => ro.disconnect());
    });

    inject(DestroyRef).onDestroy(() => {
      if (this.flying) clearTimeout(this.flying);
      // the labeling view holds an older copy of a vehicle the review wrote: read it again
      void this.session.idle().then(() => {
        const id = this.ed.id();
        if (id && this.ed.frame() === null && this.session.wrote.has(id) && !this.ed.dirty()) void this.ed.reloadFromDisk();
      });
    });
  }

  private async setup(signature: string, scope: Scope, filter: VehicleFilter, at: string | null): Promise<void> {
    if (this.vehicles.all().length === 0) await this.vehicles.refresh();
    const keys = this.vehicles.all().filter((v) => matches(v, filter)).map((v) => v.id);
    this.session.begin(signature, scope, orderQueue(keys, scope.id, this.session.skips()).keys, at);
    this.ready.set(true);
  }

  /** The action on each side, for the buttons and the stamp (up: null if it skips). */
  side(s: Side): ReviewAction | null {
    return this.scope()?.[s] ?? null;
  }

  /** Up skips: the scope has no verdict there. */
  private skips(dir: Swipe): boolean {
    return dir === 'up' && !this.side('up');
  }

  stamp(dir: Swipe): { text: string; icon: IconName; tone: Tone } {
    if (this.skips(dir)) return { text: 'Skip', icon: 'chevron-up', tone: 'neutral' };
    if (dir === 'down') return { text: 'Back', icon: 'chevron-down', tone: 'neutral' };
    const a = this.side(dir)!;
    return { text: actionText(a), icon: VERDICT_ICON[a.status], tone: STATUS_TONE[a.status] };
  }

  lastText(l: LastAction): string {
    const what = `${l.text} · ${shortId(l.key)}`;
    if (l.state === 'failed') return `Not saved: ${what}`;
    if (l.undo) return l.state === 'saving' ? `Undoing ${what}` : `Undone: ${what}`;
    return l.state === 'saving' ? `Saving ${what}` : `Marked ${what}`;
  }

  /** Go to the item of the last action (after a failure). */
  showLast(): void {
    const l = this.session.last();
    const i = l ? this.session.queue().indexOf(l.key) : -1;
    if (i >= 0) this.session.go(i);
  }

  /** Can the action in this direction be taken now? */
  can(dir: Swipe): boolean {
    if (dir === 'down') return this.session.index() > 0;
    if (this.skips(dir)) return !this.session.done();
    return this.session.canVerdict(dir);
  }

  /** Take the action of a swipe, button or key: the card flies out that way first. */
  commit(dir: Swipe): void {
    if (this.flying) return;
    if (!this.can(dir)) {
      this.settle();
      return;
    }
    const el = this.card()?.nativeElement;
    if (!el || this.reduceMotion || this.session.done()) {
      this.act(dir);
      this.settle(false);
      return;
    }
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const [x, y] = dir === 'left' ? [-1.2 * w, 0] : dir === 'right' ? [1.2 * w, 0] : dir === 'up' ? [0, -h] : [0, h];
    el.style.transition = MOTION;
    el.style.transform = `translate(${x}px, ${y}px) rotate(${x * 0.02}deg)`;
    this.flying = setTimeout(() => {
      this.flying = null;
      this.act(dir);
      this.settle(false);
    }, MOTION_MS);
  }

  private act(dir: Swipe): void {
    if (this.skips(dir)) this.session.skip();
    else if (dir === 'down') this.session.back();
    else {
      this.session.verdict(dir);
      this.buzz(15);
    }
  }

  undo(): void {
    if (!this.session.canUndo()) return;
    this.session.undo();
    this.buzz([10, 60, 10]);
  }

  private buzz(pattern: number | number[]): void {
    if (this.vibrate) navigator.vibrate?.(pattern);
  }

  /** Show the side view with the aggregate's points or with the selected frames; kept per browser. */
  setSidePoints(s: SidePoints): void {
    this.sidePoints.set(s);
    saveReviewPrefs({ ...loadReviewPrefs(), sidePoints: s });
  }

  fitAll(): void {
    for (const v of this.views()) v.fit();
  }

  end(): void {
    void this.router.navigate(['/review']);
  }

  // --- pointers --------------------------------------------------------------------------------

  /** `area`: where the listener is: the card (card swipe), the views (other modes) or the pad. */
  down(e: PointerEvent, area: 'card' | 'views' | 'pad'): void {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as Element).closest('button, a, input, select, textarea')) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const first = this.tracker.count === 0;
    this.tracker.down(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    if (first) {
      this.view = this.viewAt(e.target);
      if (area === 'pad') this.target = 'pad';
      else if (area === 'card' && !this.view?.zoomedIn()) this.target = 'card';
      else this.target = this.view ? 'view' : null;
      if (this.target === 'card' || this.target === 'pad') this.grab();
    } else if (this.target === 'pad') {
      this.target = null;
      this.settle();
    } else {
      // a second finger: pinch the view (a card drag goes back)
      if (this.target === 'card') this.settle();
      this.view ??= this.views()[0] ?? null;
      this.target = this.view ? 'view' : null;
    }
  }

  move(e: PointerEvent): void {
    const m = this.tracker.move(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    if (!m) return;
    if (this.target === 'view' && this.view) {
      if (m.kind === 'pinch') this.view.zoomAt(m.cx, m.cy, m.factor);
      this.view.panBy(m.stepX, m.stepY);
    } else if (this.target === 'card' || this.target === 'pad') {
      const el = this.card()?.nativeElement;
      if (el) el.style.transform = `translate(${m.dx}px, ${m.dy}px) rotate(${m.dx * 0.02}deg)`;
      const box = this.box();
      const h = box ? swipeHint(m.dx, m.dy, box.width, box.height) : null;
      this.hint.set(h && this.can(h.dir) ? h : null);
    }
  }

  up(e: PointerEvent): void {
    const end = this.tracker.up(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    if (!end) return;
    const target = this.target;
    this.target = null;
    if (end.doubleTap) {
      if (this.view) this.view.fit();
      else this.fitAll();
    }
    if ((target === 'card' || target === 'pad') && !end.multi) {
      const box = this.box();
      const dir = box ? classifySwipe(end.dx, end.dy, end.vx, end.vy, box.width, box.height) : null;
      if (dir) {
        this.hint.set(null);
        this.commit(dir);
        return;
      }
    }
    if (target === 'card' || target === 'pad') this.settle();
  }

  cancel(): void {
    this.tracker.cancel();
    const was = this.target;
    this.target = null;
    if (was === 'card' || was === 'pad') this.settle();
  }

  wheel(e: WheelEvent): void {
    const v = this.viewAt(e.target);
    if (!v) return;
    e.preventDefault();
    v.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
  }

  private viewAt(target: EventTarget | null): ReviewView | null {
    const el = (target as Element | null)?.closest?.('app-review-view');
    return el ? (this.views().find((v) => v.element === el) ?? null) : null;
  }

  /** The area a swipe is measured against. */
  private box(): DOMRect | null {
    const el = (this.target === 'pad' ? this.pad() : this.card())?.nativeElement ?? this.card()?.nativeElement;
    return el?.getBoundingClientRect() ?? null;
  }

  /** The card follows the finger without delay. */
  private grab(): void {
    const el = this.card()?.nativeElement;
    if (el) el.style.transition = 'none';
  }

  /** The card back in its place (animated unless `animate` is false or motion is reduced). */
  private settle(animate = true): void {
    this.hint.set(null);
    const el = this.card()?.nativeElement;
    if (!el) return;
    el.style.transition = animate && !this.reduceMotion ? MOTION : 'none';
    el.style.transform = '';
  }

  // --- keys ------------------------------------------------------------------------------------

  keydown(e: KeyboardEvent): void {
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select, [contenteditable]') || document.querySelector('.modal')) return;
    const k = e.key;
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') {
      e.preventDefault();
      this.undo();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const dir: Record<string, Swipe> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
    if (dir[k]) {
      e.preventDefault();
      if (!e.repeat) this.commit(dir[k]);
    } else if (k === 'Backspace') {
      e.preventDefault();
      this.undo();
    } else if (k === 'f' || k === 'F') {
      this.fitAll();
    } else if ((k === 's' || k === 'S') && this.frames()) {
      this.setSidePoints(this.sidePoints() === 'aggregate' ? 'selected_frames' : 'aggregate');
    } else if (k === 'Escape') {
      this.end();
    }
  }
}
