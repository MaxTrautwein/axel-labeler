import { Component, computed, effect, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { AppState } from '../core/app-state';
import { Icon } from '../core/icon';
import {
  BUILTIN_SCOPES,
  GestureMode,
  ReviewAction,
  ReviewSession,
  Scope,
  customScope,
  findScope,
  loadReviewPrefs,
  orderQueue,
  saveReviewPrefs,
  scopeFilter,
  scopeText,
  VERDICTS,
  VERDICT_TEXT,
  Verdict,
} from '../core/review';
import { VehicleFilter, VehicleStore, facetCounts, filterToParams, matches, sameFilter } from '../core/vehicles';
import { FilterChips } from '../filter-chips/filter-chips';

const MODES: { mode: GestureMode; text: string; hint: string }[] = [
  {
    mode: 'swipe', text: 'Card swipe',
    hint: 'Swipe the card: left and right give the verdicts, up skips (or gives the third verdict), down goes back. Pinch to zoom; zoomed in, one finger pans; double-tap fits again.',
  },
  {
    mode: 'pad', text: 'Swipe pad',
    hint: 'The views pan and zoom with your fingers; a strip at the bottom takes the swipes.',
  },
  { mode: 'buttons', text: 'Buttons only', hint: 'No swipes: the views pan and zoom, the buttons give the verdicts.' },
];

/** Start of the scoped review: what to decide (the scope), on which vehicles, with which gestures. */
@Component({
  selector: 'app-review-start',
  imports: [RouterLink, Icon, FilterChips],
  template: `
    <div class="page">
      <header class="head">
        <h1>Review</h1>
        <a routerLink="/" class="btn btn-outline-secondary"><app-icon name="chevron-left" />Labeling</a>
      </header>
      @if (app.status(); as st) {
        <p class="task-status"><span class="spinner" aria-hidden="true"></span>{{ st.text }} {{ st.progress }}</p>
      }

      <section aria-labelledby="rs-scope">
        <h2 id="rs-scope">Verdicts</h2>
        <p class="muted">Two verdicts at a time, one on each side. A scope with ↑ has a third verdict on swipe up instead of skip.
          “SF prelabel + OK” uses the selected-frames prelabel and accepts it. Scopes with it or with “Not OK” draw the
          selected-frames prelabel on the card, to compare with.</p>
        <div class="opts" role="radiogroup" aria-labelledby="rs-scope">
          @for (s of scopes(); track s.id) {
            <div class="opt" [class.on]="s.id === scopeId()">
              <label>
                <input type="radio" name="rs-scope" [checked]="s.id === scopeId()" (change)="pick(s)" />
                <span>{{ text(s) }}</span>
              </label>
              @if (!s.builtin) {
                <button type="button" class="btn btn-outline-secondary ib ghost" [attr.aria-label]="'Delete scope ' + text(s)"
                  title="Delete this scope" (click)="remove(s)"><app-icon name="trash" /></button>
              }
            </div>
          }
        </div>
        @if (adding()) {
          <div class="new">
            @for (side of sides; track side.key) {
              <fieldset>
                <legend>{{ side.text }}</legend>
                <select class="form-select" [attr.aria-label]="side.text + ': verdict'"
                  (change)="setDraft(side.key, { status: $any($event.target).value })">
                  @for (st of statuses; track st) {
                    <option [value]="st" [selected]="st === draft()[side.key].status">{{ statusText[st] }}</option>
                  }
                </select>
                <input class="form-control" type="text" maxlength="200" placeholder="Comment to add (optional)"
                  [attr.aria-label]="side.text + ': comment to add'" [value]="draft()[side.key].comment"
                  (input)="setDraft(side.key, { comment: $any($event.target).value })" />
              </fieldset>
            }
            <p class="muted small">The new scope reviews the vehicles chosen below by default.</p>
            <div class="row-btns">
              <button type="button" class="btn btn-outline-secondary" (click)="add()">Add scope</button>
              <button type="button" class="btn btn-outline-secondary ghost" (click)="adding.set(false)">Cancel</button>
            </div>
          </div>
        } @else {
          <button type="button" class="btn btn-outline-secondary" (click)="adding.set(true)"><app-icon name="plus" />New scope…</button>
        }
      </section>

      <section aria-labelledby="rs-vehicles">
        <div class="sec-head">
          <h2 id="rs-vehicles">Vehicles</h2>
          @if (isTuned()) {
            <button type="button" class="btn btn-link px-1" title="Choose the vehicles this scope reviews by default"
              (click)="resetFilter()"><app-icon name="rotate-ccw" />Reset to default</button>
          }
        </div>
        <app-filter-chips [filter]="filter()" [counts]="counts()" [options]="vehicles.options()" (filterChange)="setFilter($event)" />
        @if (skipLine(); as line) {
          <div class="skips">
            <p>{{ line }}</p>
            @if (hasSkips()) {
              <button type="button" class="btn btn-link px-1" title="Forget which vehicles you skipped in this scope"
                (click)="forgetSkips()"><app-icon name="rotate-ccw" />Forget skips</button>
            }
          </div>
        }
        <p class="muted small">Each scope keeps the vehicles you last chose for it. The queue is taken when you start, in the
          order of the list, except for the vehicles you skipped: those skipped in other scopes come first, those skipped in
          this one last. Opening a vehicle, and loading the next one ahead, creates its label file and imports its
          prelabel, as in the labeling view.</p>
      </section>

      <section aria-labelledby="rs-gestures">
        <h2 id="rs-gestures">Gestures</h2>
        <div class="opts" role="radiogroup" aria-labelledby="rs-gestures">
          @for (m of modes; track m.mode) {
            <label class="opt" [class.on]="m.mode === mode()">
              <input type="radio" name="rs-mode" [checked]="m.mode === mode()" (change)="mode.set(m.mode)" />
              <span><b>{{ m.text }}</b><br /><span class="muted">{{ m.hint }}</span></span>
            </label>
          }
        </div>
        <label class="check"><input type="checkbox" [checked]="vibrate()" (change)="vibrate.set($any($event.target).checked)" />
          Vibrate on each verdict</label>
      </section>
    </div>

    <footer class="foot">
      <span class="count"><b>{{ fmt(count()) }}</b> {{ count() === 1 ? 'vehicle' : 'vehicles' }}</span>
      <button type="button" class="btn btn-primary" [disabled]="count() === 0" (click)="start()">Start review</button>
    </footer>
  `,
  styles: `
    :host {
      display: flex; flex-direction: column; height: 100%; font-size: 16px; line-height: 24px;
      --chip-h: 40px;
    }
    .page {
      flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 24px;
      width: 100%; max-width: 600px; margin: 0 auto; padding: 16px;
      padding-top: calc(16px + env(safe-area-inset-top, 0px));
    }
    .head { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
    h1 { margin: 0; font-size: 24px; line-height: 32px; }
    h2 { margin: 0 0 8px; font-size: 18px; line-height: 24px; }
    /* a heading with an action at the right, as the filter head of the Table page */
    .sec-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); margin-bottom: var(--space-2); }
    .sec-head h2 { margin: 0; }
    /* the 40px target reaches into the space around the heading, so the row stays as tall as the
       other headings and the chips don't move when the button appears */
    .sec-head .btn { margin-block: calc(-1 * var(--space-2)); }
    section { display: flex; flex-direction: column; gap: 8px; }
    section > p, .new p { margin: 0; }
    .btn { min-height: 40px; --bs-btn-font-size: 16px; }
    .opts { display: flex; flex-direction: column; gap: 8px; }
    .opt {
      display: flex; align-items: center; gap: 8px; padding: 0 4px 0 0; border: 1px solid var(--border-strong);
      border-radius: 8px; background: var(--bg-raised);
    }
    .opt.on { border-color: var(--accent); background: var(--bg-sel); }
    .opt label { flex: 1; }
    .opt label, label.opt { display: flex; align-items: flex-start; gap: 12px; min-height: 48px; padding: 12px; margin: 0; cursor: pointer; }
    .opt input { margin-top: 4px; }
    .new { display: flex; flex-direction: column; gap: 12px; padding: 12px; border: 1px solid var(--border); border-radius: 12px; }
    fieldset { display: flex; flex-direction: column; gap: 8px; }
    legend { float: none; margin: 0; font-size: inherit; font-weight: 700; }
    .form-select, .form-control { min-height: 40px; font-size: 16px; }
    .row-btns { display: flex; gap: 8px; }
    .skips { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .skips p { margin: 0; }
    .check { gap: 12px; min-height: 40px; }
    .foot {
      flex: none; display: flex; align-items: center; justify-content: space-between; gap: 16px;
      padding: 12px 16px calc(12px + env(safe-area-inset-bottom, 0px)); border-top: 1px solid var(--border); background: var(--bg-raised);
    }
    .foot .btn { min-height: 48px; padding: 0 24px; }
    .task-status { margin: 0; }
  `,
})
export class ReviewStart {
  readonly app = inject(AppState);
  readonly vehicles = inject(VehicleStore);
  private readonly session = inject(ReviewSession);
  private readonly router = inject(Router);

  private readonly prefs = loadReviewPrefs();
  readonly custom = signal<Scope[]>(this.prefs.custom);
  readonly scopeId = signal(this.prefs.scope);
  /** Per scope id: the vehicles chosen for it, where they differ from its default. */
  private readonly tuned = signal<Record<string, VehicleFilter>>(this.prefs.filters);
  readonly mode = signal<GestureMode>(this.prefs.mode);
  readonly vibrate = signal(this.prefs.vibrate);

  readonly scopes = computed(() => [...BUILTIN_SCOPES, ...this.custom()]);
  readonly scope = computed(() => findScope(this.scopeId(), this.custom()) ?? BUILTIN_SCOPES[0]);
  readonly filter = computed(() => scopeFilter(this.scope(), this.tuned()));
  /** The vehicles differ from the scope's default (a stored choice may equal a newer default). */
  readonly isTuned = computed(() => {
    const t = this.tuned()[this.scope().id];
    return t !== undefined && !sameFilter(t, this.scope().filter);
  });
  readonly counts = computed(() => facetCounts(this.vehicles.all(), this.filter(), this.vehicles.options()));
  private readonly keys = computed(() => this.vehicles.all().filter((v) => matches(v, this.filter())).map((v) => v.id));
  readonly count = computed(() => this.keys().length);
  /** How the skips order the queue (null: no vehicle of it was skipped). */
  readonly skipLine = computed(() => {
    const { elsewhere, here } = orderQueue(this.keys(), this.scope().id, this.session.skips());
    const n = (x: number) => (x === 1 ? 'the 1 vehicle' : `the ${this.fmt(x)} vehicles`);
    const first = elsewhere ? `First ${n(elsewhere)} you skipped in other scopes` : '';
    const last = here ? `${first ? '; last' : 'Last'} ${n(here)} you skipped in this one` : '';
    return first || last ? `${first}${last}.` : null;
  });
  /** This scope has skips to forget (also of vehicles not chosen now). */
  readonly hasSkips = computed(() => !!this.session.skips()[this.scope().id]);

  readonly adding = signal(false);
  readonly draft = signal<{ left: ReviewAction; right: ReviewAction }>({
    left: { status: 'not_ok', comment: '' }, right: { status: 'ok', comment: '' },
  });
  readonly sides = [{ key: 'left', text: 'Left (swipe left)' }, { key: 'right', text: 'Right (swipe right)' }] as const;
  readonly statuses = VERDICTS;
  readonly statusText = VERDICT_TEXT;
  readonly modes = MODES;
  readonly text = scopeText;
  readonly fmt = (n: number) => n.toLocaleString('en-US');

  constructor() {
    // the counts should be current (others may have reviewed meanwhile)
    void this.vehicles.refresh();
    effect(() => {
      saveReviewPrefs({
        scope: this.scopeId(), filters: this.tuned(), mode: this.mode(), vibrate: this.vibrate(), custom: this.custom(),
        // set on the card
        sidePoints: this.prefs.sidePoints,
      });
    });
  }

  /** A scope brings its vehicles: those last chosen for it, or its default. */
  pick(s: Scope): void {
    this.scopeId.set(s.id);
  }

  /** The vehicles of the chosen scope; back at its default, nothing is kept. */
  setFilter(f: VehicleFilter): void {
    const s = this.scope();
    if (sameFilter(f, s.filter)) this.forget(s.id);
    else this.tuned.update((t) => ({ ...t, [s.id]: f }));
  }

  resetFilter(): void {
    this.forget(this.scope().id);
  }

  private forget(id: string): void {
    this.tuned.update((t) => Object.fromEntries(Object.entries(t).filter(([k]) => k !== id)));
  }

  setDraft(side: 'left' | 'right', p: Partial<ReviewAction>): void {
    this.draft.update((d) => ({ ...d, [side]: { ...d[side], ...p, status: (p.status ?? d[side].status) as Verdict } }));
  }

  add(): void {
    const d = this.draft();
    const s = customScope({ ...d.left, comment: d.left.comment.trim() }, { ...d.right, comment: d.right.comment.trim() }, this.filter());
    this.custom.update((c) => [...c, s]);
    this.scopeId.set(s.id);
    this.adding.set(false);
  }

  forgetSkips(): void {
    this.session.forgetSkips(this.scope().id);
  }

  remove(s: Scope): void {
    this.custom.update((c) => c.filter((x) => x.id !== s.id));
    this.forget(s.id);
    this.session.forgetSkips(s.id);
    if (this.scopeId() === s.id) this.pick(BUILTIN_SCOPES[0]);
  }

  start(): void {
    const scope = this.scope();
    const queryParams: Record<string, string> = { scope: scope.id, mode: this.mode() };
    for (const [k, v] of Object.entries(filterToParams(this.filter()))) if (v) queryParams[k] = v;
    this.session.clear();
    void this.router.navigate(['/review/run'], { queryParams });
  }
}
