import { Component, computed, effect, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { AppState } from '../core/app-state';
import { EDIT_SCOPES, EditScope, EditSession, findEditScope, loadEditPrefs, loadVibrate, saveEditPrefs, saveVibrate } from '../core/edit';
import { Icon } from '../core/icon';
import { orderQueue, scopeFilter } from '../core/review';
import { VehicleFilter, VehicleStore, facetCounts, filterToParams, matches, sameFilter } from '../core/vehicles';
import { FilterChips } from '../filter-chips/filter-chips';
import { PhoneTabs } from '../review/phone-tabs';

/** Start of the phone edit: what to fix (the scope) and on which vehicles. */
@Component({
  selector: 'app-edit-start',
  imports: [Icon, FilterChips, PhoneTabs],
  template: `
    <div class="page">
      <app-phone-tabs />
      @if (app.status(); as st) {
        <p class="task-status"><span class="spinner" aria-hidden="true"></span>{{ st.text }} {{ st.progress }}</p>
      }

      <section aria-labelledby="es-scope">
        <h2 id="es-scope">What to fix</h2>
        <div class="opts" role="radiogroup" aria-labelledby="es-scope">
          @for (s of scopes; track s.id) {
            <label class="opt" [class.on]="s.id === scopeId()">
              <input type="radio" name="es-scope" [checked]="s.id === scopeId()" (change)="scopeId.set(s.id)" />
              <span><b>{{ s.name }}</b><br /><span class="muted">{{ s.hint }}</span></span>
            </label>
          }
        </div>
        <p class="muted small">The scope sets how the axles move at first; the card can switch between moving all of them
          and one. Each vehicle ends with <b>Save + OK</b>, <b>Save</b> (the edits without a verdict: Unreviewed),
          <b>Bad data</b> (with a comment) or <b>Skip</b>. Save + OK also records that the axles were checked for
          uncertain ones.</p>
      </section>

      <section aria-labelledby="es-vehicles">
        <div class="sec-head">
          <h2 id="es-vehicles">Vehicles</h2>
          @if (isTuned()) {
            <button type="button" class="btn btn-link px-1" title="Choose the vehicles this scope edits by default"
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
          order of the list, except for the vehicles you skipped: those skipped in the other scope come first, those skipped
          in this one last. Opening a vehicle creates its label file and
          imports its prelabel, as in the labeling view.</p>
      </section>

      <section aria-label="Options">
        <label class="check"><input type="checkbox" [checked]="axisLock()" (change)="axisLock.set($any($event.target).checked)" />
          <span>Keep a drag to one direction<br /><span class="muted small">Along the vehicle, or up and down: whichever the
            drag starts in. Off: a drag moves the axles freely.</span></span></label>
        <label class="check"><input type="checkbox" [checked]="vibrate()" (change)="setVibrate($any($event.target).checked)" />
          Vibrate on each save</label>
      </section>
    </div>

    <footer class="foot">
      <span class="count"><b>{{ fmt(count()) }}</b> {{ count() === 1 ? 'vehicle' : 'vehicles' }}</span>
      <button type="button" class="btn btn-primary" [disabled]="count() === 0" (click)="start()">Start editing</button>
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
    h2 { margin: 0 0 8px; font-size: 18px; line-height: 24px; }
    .sec-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); margin-bottom: var(--space-2); }
    .sec-head h2 { margin: 0; }
    .sec-head .btn { margin-block: calc(-1 * var(--space-2)); }
    section { display: flex; flex-direction: column; gap: 8px; }
    section > p { margin: 0; }
    .btn { min-height: 40px; --bs-btn-font-size: 16px; }
    .opts { display: flex; flex-direction: column; gap: 8px; }
    .opt {
      display: flex; align-items: flex-start; gap: 12px; min-height: 48px; padding: 12px; margin: 0; cursor: pointer;
      border: 1px solid var(--border-strong); border-radius: 8px; background: var(--bg-raised);
    }
    .opt.on { border-color: var(--accent); background: var(--bg-sel); }
    .opt input { margin-top: 4px; }
    .skips { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .skips p { margin: 0; }
    .check { display: flex; align-items: center; gap: 12px; min-height: 40px; margin: 0; }
    .check:has(br) { align-items: flex-start; }
    .check:has(br) input { margin-top: 4px; }
    .foot {
      flex: none; display: flex; align-items: center; justify-content: space-between; gap: 16px;
      padding: 12px 16px calc(12px + env(safe-area-inset-bottom, 0px)); border-top: 1px solid var(--border); background: var(--bg-raised);
    }
    .foot .btn { min-height: 48px; padding: 0 24px; }
    .task-status { margin: 0; }
  `,
})
export class EditStart {
  readonly app = inject(AppState);
  readonly vehicles = inject(VehicleStore);
  private readonly session = inject(EditSession);
  private readonly router = inject(Router);

  private readonly prefs = loadEditPrefs();
  readonly scopes = EDIT_SCOPES;
  readonly scopeId = signal(this.prefs.scope);
  /** Per scope id: the vehicles chosen for it, where they differ from its default. */
  private readonly tuned = signal<Record<string, VehicleFilter>>(this.prefs.filters);
  readonly vibrate = signal(loadVibrate());
  readonly axisLock = signal(this.prefs.axisLock);

  readonly scope = computed<EditScope>(() => findEditScope(this.scopeId()) ?? EDIT_SCOPES[0]);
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
    const first = elsewhere ? `First ${n(elsewhere)} you skipped in the other scope` : '';
    const last = here ? `${first ? '; last' : 'Last'} ${n(here)} you skipped in this one` : '';
    return first || last ? `${first}${last}.` : null;
  });
  /** This scope has skips to forget (also of vehicles not chosen now). */
  readonly hasSkips = computed(() => !!this.session.skips()[this.scope().id]);
  readonly fmt = (n: number) => n.toLocaleString('en-US');

  constructor() {
    // the counts should be current (others may have edited meanwhile)
    void this.vehicles.refresh();
    effect(() => saveEditPrefs({ scope: this.scopeId(), filters: this.tuned(), axisLock: this.axisLock() }));
  }

  /** The vehicles of the chosen scope; back at its default, nothing is kept. */
  setFilter(f: VehicleFilter): void {
    const s = this.scope();
    if (sameFilter(f, s.filter)) this.resetFilter();
    else this.tuned.update((t) => ({ ...t, [s.id]: f }));
  }

  resetFilter(): void {
    const id = this.scope().id;
    this.tuned.update((t) => Object.fromEntries(Object.entries(t).filter(([k]) => k !== id)));
  }

  forgetSkips(): void {
    this.session.forgetSkips(this.scope().id);
  }

  setVibrate(on: boolean): void {
    this.vibrate.set(on);
    saveVibrate(on);
  }

  start(): void {
    const queryParams: Record<string, string> = { scope: this.scope().id };
    for (const [k, v] of Object.entries(filterToParams(this.filter()))) if (v) queryParams[k] = v;
    this.session.clear();
    void this.router.navigate(['/edit/run'], { queryParams });
  }
}
