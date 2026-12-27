import { Component, computed, effect, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { AppState } from '../core/app-state';
import { CLASS_SCOPE, ClassSession, loadClassPrefs, saveClassPrefs } from '../core/class';
import { loadVibrate, saveVibrate } from '../core/edit';
import { Icon } from '../core/icon';
import { orderQueue } from '../core/review';
import { VehicleFilter, VehicleStore, facetCounts, filterToParams, matches, sameFilter } from '../core/vehicles';
import { FilterChips } from '../filter-chips/filter-chips';
import { PhoneTabs } from '../review/phone-tabs';

/** Start of the phone class view: on which vehicles to decide the class. */
@Component({
  selector: 'app-class-start',
  imports: [Icon, FilterChips, PhoneTabs],
  template: `
    <div class="page">
      <app-phone-tabs />
      @if (app.status(); as st) {
        <p class="task-status"><span class="spinner" aria-hidden="true"></span>{{ st.text }} {{ st.progress }}</p>
      }

      <section aria-labelledby="cs-what">
        <h2 id="cs-what">Vehicle class</h2>
        <p class="muted">One vehicle at a time, with its side view. A tap saves the class and opens the next vehicle:
          <b>Keep</b> for the weighing station's class (tagged <b>DB</b>), another class to correct it, or <b>Accept</b> for
          an open proposal. <b>Undo</b> takes it back.</p>
        <p class="muted small">Only the class decision is saved: the axles, the review and its comment stay as they are.</p>
        <button type="button" class="btn btn-link px-0 guide" (click)="app.classGuideOpen.set(true)">
          <app-icon name="help-circle" [size]="20" />How to choose the class</button>
      </section>

      <section aria-labelledby="cs-vehicles">
        <div class="sec-head">
          <h2 id="cs-vehicles">Vehicles</h2>
          @if (filter() !== null) {
            <button type="button" class="btn btn-link px-1" title="Back to the vehicles nobody decided on yet"
              (click)="resetFilter()"><app-icon name="rotate-ccw" />Reset to default</button>
          }
        </div>
        <app-filter-chips [filter]="shown()" [counts]="counts()" [options]="vehicles.options()" (filterChange)="setFilter($event)" />
        @if (skipLine(); as line) {
          <div class="skips">
            <p>{{ line }}</p>
            @if (hasSkips()) {
              <button type="button" class="btn btn-link px-1" title="Forget which vehicles you skipped here"
                (click)="forgetSkips()"><app-icon name="rotate-ccw" />Forget skips</button>
            }
          </div>
        }
        <p class="muted small">By default the vehicles nobody decided on yet (<b>Not decided</b>); add <b>Proposal = DB</b> for
          those quick to confirm. The choice is kept per browser. The queue is taken when you start, in the order of the list; the vehicles you skipped here come last.
          Opening a vehicle creates its label file and imports its prelabel, as in the labeling view.</p>
      </section>

      <section aria-label="Options">
        <label class="check"><input type="checkbox" [checked]="vibrate()" (change)="setVibrate($any($event.target).checked)" />
          Vibrate on each class</label>
      </section>
    </div>

    <footer class="foot">
      <span class="count"><b>{{ fmt(count()) }}</b> {{ count() === 1 ? 'vehicle' : 'vehicles' }}</span>
      <button type="button" class="btn btn-primary" [disabled]="count() === 0" (click)="start()">Start</button>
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
    .guide { align-self: flex-start; }
    .skips { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .skips p { margin: 0; }
    .check { display: flex; align-items: center; gap: 12px; min-height: 40px; margin: 0; }
    .foot {
      flex: none; display: flex; align-items: center; justify-content: space-between; gap: 16px;
      padding: 12px 16px calc(12px + env(safe-area-inset-bottom, 0px)); border-top: 1px solid var(--border); background: var(--bg-raised);
    }
    .foot .btn { min-height: 48px; padding: 0 24px; }
    .task-status { margin: 0; }
  `,
})
export class ClassStart {
  readonly app = inject(AppState);
  readonly vehicles = inject(VehicleStore);
  private readonly session = inject(ClassSession);
  private readonly router = inject(Router);

  /** The vehicles chosen, where they differ from the default (null: the default). */
  readonly filter = signal<VehicleFilter | null>(loadClassPrefs().filter);
  readonly shown = computed(() => this.filter() ?? CLASS_SCOPE.filter);
  readonly vibrate = signal(loadVibrate());

  readonly counts = computed(() => facetCounts(this.vehicles.all(), this.shown(), this.vehicles.options()));
  private readonly keys = computed(() => this.vehicles.all().filter((v) => matches(v, this.shown())).map((v) => v.id));
  readonly count = computed(() => this.keys().length);
  /** How the skips order the queue (null: no vehicle of it was skipped here). */
  readonly skipLine = computed(() => {
    const { here } = orderQueue(this.keys(), CLASS_SCOPE.id, this.session.skips());
    if (!here) return null;
    return `Last ${here === 1 ? 'the 1 vehicle' : `the ${this.fmt(here)} vehicles`} you skipped here.`;
  });
  /** There are skips to forget (also of vehicles not chosen now). */
  readonly hasSkips = computed(() => !!this.session.skips()[CLASS_SCOPE.id]);
  readonly fmt = (n: number) => n.toLocaleString('en-US');

  constructor() {
    // the counts should be current (others may have decided meanwhile)
    void this.vehicles.refresh();
    effect(() => saveClassPrefs({ filter: this.filter() }));
  }

  /** The vehicles to decide on; back at the default, nothing is kept. */
  setFilter(f: VehicleFilter): void {
    this.filter.set(sameFilter(f, CLASS_SCOPE.filter) ? null : f);
  }

  resetFilter(): void {
    this.filter.set(null);
  }

  forgetSkips(): void {
    this.session.forgetSkips(CLASS_SCOPE.id);
  }

  setVibrate(on: boolean): void {
    this.vibrate.set(on);
    saveVibrate(on);
  }

  start(): void {
    const queryParams: Record<string, string> = {};
    for (const [k, v] of Object.entries(filterToParams(this.shown()))) if (v) queryParams[k] = v;
    this.session.clear();
    void this.router.navigate(['/class/run'], { queryParams });
  }
}
