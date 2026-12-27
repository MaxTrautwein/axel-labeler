import { Component, DestroyRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { AppState } from '../core/app-state';
import { CLASS_SCOPE, ClassSession, classSignature } from '../core/class';
import { colorize } from '../core/colors';
import { loadVibrate } from '../core/edit';
import { EditorStore } from '../core/editor';
import { PointerTracker } from '../core/gestures';
import { compareGt, gtGuideFront } from '../core/gt';
import { Icon } from '../core/icon';
import { shortId } from '../core/keys';
import { LastAction, SidePoints, cardPoints, loadReviewPrefs, orderQueue, saveReviewPrefs } from '../core/review';
import { SettingsStore } from '../core/settings';
import { VehicleFilter, VehicleStore, filterFromParams, keepChoice, matches } from '../core/vehicles';
import { CardInfo } from '../review/card-info';
import { ClassPick, ClassPicker } from '../review/class-picker';
import { ReviewView } from '../review/review-view';
import { TaskIndicator } from '../task-indicator/task-indicator';

/** A class counts once the open vehicle has been shown this long (ms), as a save in the phone edit: a double tap never decides on the next one unseen. */
const PICK_GUARD_MS = 600;

/**
 * The phone class view: one vehicle at a time with its side view, and the class picker always on
 * screen. A tap on a class saves the decision and opens the next vehicle; Undo takes it back and
 * returns. The side view pinches, pans and fits (double tap) as on the review card; no swipes.
 */
@Component({
  selector: 'app-class-run',
  imports: [RouterLink, Icon, ReviewView, CardInfo, ClassPicker, TaskIndicator],
  templateUrl: './class-run.html',
  styleUrl: './class-run.css',
  host: {
    '(window:keydown)': 'keydown($event)',
    '(contextmenu)': '$event.preventDefault()',
    '(click)': 'clicked($event)',
  },
})
export class ClassRun {
  readonly session = inject(ClassSession);
  readonly app = inject(AppState);
  private readonly settings = inject(SettingsStore);
  private readonly vehicles = inject(VehicleStore);
  private readonly ed = inject(EditorStore);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  /** The queue is set up. */
  readonly ready = signal(false);
  /** The points the side view shows, as chosen (the review's choice, stored per browser). */
  readonly sidePoints = signal<SidePoints>(loadReviewPrefs().sidePoints);
  private readonly vibrate = loadVibrate();

  private readonly view = viewChild(ReviewView);
  private readonly picker = viewChild(ClassPicker);

  // --- the open item ---------------------------------------------------------------------------

  readonly key = this.session.key;
  readonly doc = computed(() => this.session.current()?.doc ?? null);
  /** The open item's summary (null: not loaded yet): the picker needs it. */
  readonly summary = computed(() => this.session.current()?.summary ?? null);
  readonly proposal = computed(() => this.session.current()?.proposal ?? null);
  /** What Keep (Enter) does on the open vehicle (null: no class to keep, or not loaded yet). */
  readonly keepIt = computed(() => keepChoice(this.summary()));
  readonly clouds = this.session.currentClouds;
  readonly noFrames = computed(() => this.clouds() !== null && !this.clouds()?.frames);
  readonly sideShown = computed<SidePoints>(() => (this.noFrames() ? 'aggregate' : this.sidePoints()));
  readonly shown = computed(() => cardPoints(this.clouds(), this.sidePoints()));
  readonly loading = computed(() => !this.session.done() && (!this.doc() || !this.clouds()) && this.session.item()?.kind !== 'error');
  readonly error = computed(() => {
    const it = this.session.item();
    return it?.kind === 'error' ? it.message : null;
  });
  /** Front to back. */
  readonly axles = computed(() => [...(this.doc()?.axles ?? [])].sort((a, b) => b.y - a.y));
  readonly guide = computed(() => {
    if (this.doc()?.ground_truth_incorrect) return null;
    const gt = compareGt(
      this.doc()?.ground_truth?.axle_space,
      this.axles().filter((a) => a.type === 'axle').map((a) => a.y),
      this.app.config().gt_tolerance_m,
    );
    return gtGuideFront(this.axles(), gt.values);
  });
  readonly colors = computed(() => {
    const s = this.settings.colorSpec();
    const c = this.clouds();
    const pts = this.shown().overviewDense ? (c?.frames?.points ?? null) : (c?.aggregate ?? null);
    return colorize(pts, s.colorBy, s.scale).index;
  });
  /** The open item was skipped here before. */
  readonly skipInfo = computed<{ text: string; title: string } | null>(() => {
    const k = this.key();
    const n = k === null ? 0 : (this.session.skips()[CLASS_SCOPE.id]?.[k] ?? 0);
    return n ? { text: `Skipped ${n}×`, title: `Skipped ${n}× in the class view` } : null;
  });

  readonly total = computed(() => this.session.queue().length);
  readonly position = computed(() => Math.min(this.session.index() + 1, this.total()));
  readonly percent = computed(() => (this.total() ? (100 * this.session.index()) / this.total() : 0));
  readonly shortId = shortId;

  private readonly tracker = new PointerTracker();
  /** The vehicle last shown whole (its label file and points), and since when (performance.now). */
  private shownKey: string | null = null;
  private shownAt = 0;

  constructor() {
    const q = this.route.snapshot.queryParamMap;
    const filter = filterFromParams((k) => q.get(k));
    const signature = classSignature(filter);
    const at = q.get('at');
    if (this.session.resume(signature, at)) this.ready.set(true);
    else void this.setup(signature, filter, at);

    // the URL follows the open item, so a reload (a discarded tab) comes back to it
    effect(() => {
      const k = this.session.key();
      if (!this.ready()) return;
      untracked(() => {
        void this.router.navigate([], { queryParams: { at: k }, queryParamsHandling: 'merge', replaceUrl: true });
      });
    });

    // when the open vehicle is shown whole (see pick)
    effect(() => {
      const key = this.key();
      if (key === null || this.loading() || this.error()) return;
      untracked(() => {
        if (key === this.shownKey) return;
        this.shownKey = key;
        this.shownAt = performance.now();
      });
    });

    inject(DestroyRef).onDestroy(() => {
      // the labeling view holds an older copy of a vehicle the class view wrote: read it again
      void this.session.idle().then(() => {
        const id = this.ed.id();
        if (id && this.ed.frame() === null && this.session.wrote.has(id) && !this.ed.dirty()) void this.ed.reloadFromDisk();
      });
    });
  }

  private async setup(signature: string, filter: VehicleFilter, at: string | null): Promise<void> {
    if (this.vehicles.all().length === 0) await this.vehicles.refresh();
    const keys = this.vehicles.all().filter((v) => matches(v, filter)).map((v) => v.id);
    this.session.begin(signature, { ...CLASS_SCOPE, filter }, orderQueue(keys, CLASS_SCOPE.id, this.session.skips()).keys, at);
    this.ready.set(true);
  }

  /** A class from the picker: saved (only the decision), then the next vehicle. */
  pick(p: ClassPick): void {
    if (!this.session.current() || this.tooSoon()) return;
    this.session.pick(p.edit, p.text);
    this.buzz(15);
  }

  /** Keep the class in effect and open the next vehicle; a decided one only goes on (nothing written). */
  keep(): void {
    const k = this.keepIt();
    if (!k || !this.session.current() || this.tooSoon()) return;
    if (k.save) {
      this.session.pick({ vehicle_class: k.cls }, k.text);
      this.buzz(15);
    } else {
      this.session.go(this.session.index() + 1);
    }
  }

  openGuide(): void {
    this.app.classGuideOpen.set(true);
  }

  /**
   * A button clicked with a pointer gives its focus up: Enter means Keep, not that button again
   * (keyboard focus and Tab + Enter work as ever).
   */
  clicked(e: MouseEvent): void {
    const f = document.activeElement;
    if (e.detail > 0 && f instanceof HTMLElement && f.closest('button, a')) f.blur();
  }

  private tooSoon(): boolean {
    return this.loading() || this.key() !== this.shownKey || performance.now() - this.shownAt < PICK_GUARD_MS;
  }

  skip(): void {
    this.session.skip();
  }

  back(): void {
    this.session.back();
  }

  undo(): void {
    if (!this.session.canUndo()) return;
    this.session.undo();
    this.buzz([10, 60, 10]);
  }

  lastText(l: LastAction): string {
    const what = `${l.text} · ${shortId(l.key)}`;
    if (l.state === 'failed') return `Not saved: ${what}`;
    if (l.undo) return l.state === 'saving' ? `Undoing ${what}` : `Undone: ${what}`;
    return l.state === 'saving' ? `Saving ${what}` : `Saved ${what}`;
  }

  /** Go to the item of the last action (after a failure). */
  showLast(): void {
    const l = this.session.last();
    const i = l ? this.session.queue().indexOf(l.key) : -1;
    if (i >= 0) this.session.go(i);
  }

  /** Show the side view with the aggregate's points or with the selected frames; kept per browser. */
  setSidePoints(s: SidePoints): void {
    this.sidePoints.set(s);
    saveReviewPrefs({ ...loadReviewPrefs(), sidePoints: s });
  }

  end(): void {
    void this.router.navigate(['/class']);
  }

  private buzz(pattern: number | number[]): void {
    if (this.vibrate) navigator.vibrate?.(pattern);
  }

  // --- the side view: pinch, pan, double tap, wheel --------------------------------------------

  down(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as Element).closest('button, a, input, select, textarea')) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.tracker.down(e.pointerId, e.clientX, e.clientY, e.timeStamp);
  }

  move(e: PointerEvent): void {
    const m = this.tracker.move(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    const v = this.view();
    if (!m || !v) return;
    if (m.kind === 'pinch') v.zoomAt(m.cx, m.cy, m.factor);
    v.panBy(m.stepX, m.stepY);
  }

  up(e: PointerEvent): void {
    const end = this.tracker.up(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    if (end?.doubleTap) this.view()?.fit();
  }

  cancel(): void {
    this.tracker.cancel();
  }

  wheel(e: WheelEvent): void {
    const v = this.view();
    if (!v) return;
    e.preventDefault();
    v.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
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
    if (k >= '1' && k <= '8') {
      e.preventDefault();
      if (!e.repeat && this.session.current()) this.picker()?.setNth(Number(k));
    } else if (k === 'Enter') {
      // a button focused by the keyboard takes Enter itself
      if (t.closest('button, a')) return;
      e.preventDefault();
      if (!e.repeat) this.keep();
    } else if (k === 'a' || k === 'A') {
      e.preventDefault();
      if (!e.repeat && this.session.current()) this.picker()?.acceptOpen();
    } else if (k === '?') {
      e.preventDefault();
      this.openGuide();
    } else if (k === 'ArrowRight' || k === 'PageDown') {
      e.preventDefault();
      if (!e.repeat) this.skip();
    } else if (k === 'ArrowLeft' || k === 'PageUp') {
      e.preventDefault();
      if (!e.repeat) this.back();
    } else if (k === 'Backspace') {
      e.preventDefault();
      this.undo();
    } else if (k === 'f' || k === 'F') {
      this.view()?.fit();
    } else if ((k === 's' || k === 'S') && !this.noFrames()) {
      this.setSidePoints(this.sidePoints() === 'aggregate' ? 'selected_frames' : 'aggregate');
    } else if (k === 'Escape') {
      this.end();
    }
  }
}
