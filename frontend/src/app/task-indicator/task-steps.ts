import { Component, computed, input } from '@angular/core';

import { Icon } from '../core/icon';
import { Activity } from '../core/models';
import { activityMeta } from '../core/task-view';

interface StepRow {
  name: string;
  state: 'passed' | 'now' | 'next';
}

const n = (v: number) => v.toLocaleString('en-US');

/**
 * The steps of a long task: passed (✓, muted), the running one (›, bold, its count and a bar under
 * it) and the ones to come (dashed circle), then the time so far. Each step restarts its count, so
 * the bar is the running step's only. Used in the task popover, the dialogs and the startup page.
 */
@Component({
  selector: 'app-task-steps',
  imports: [Icon],
  template: `
    <ol class="steps">
      @for (s of rows(); track $index) {
        <li [class]="s.state" [attr.aria-current]="s.state === 'now' ? 'step' : null">
          @switch (s.state) {
            @case ('passed') { <app-icon name="check" [stroke]="2.5" /><span class="visually-hidden">Done: </span> }
            @case ('now') { <app-icon name="chevron-right" [stroke]="2.5" /><span class="visually-hidden">Now: </span> }
            @default { <app-icon name="circle-dashed" /><span class="visually-hidden">To come: </span> }
          }
          <span class="name">{{ s.name }}</span>
          @if (s.state === 'now' && count(); as c) {
            <span class="cnt">{{ c }}</span>
            <div class="pbar" role="progressbar" [attr.aria-label]="s.name" aria-valuemin="0" [attr.aria-valuemax]="activity().total"
              [attr.aria-valuenow]="activity().done" [attr.aria-valuetext]="valueText()"><span [style.width.%]="percent()"></span></div>
          }
        </li>
      }
    </ol>
    <p class="meta">{{ meta() }}</p>
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: var(--space-2); }
    .steps { display: flex; flex-direction: column; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
    li { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; align-items: center; column-gap: var(--space-2); }
    li app-icon { color: var(--muted); }
    li.passed { color: var(--muted); }
    li.now { font-weight: 700; }
    li.now app-icon { color: var(--accent); }
    /* the API's step names are lower case ("reading label files"): sentence case in a list */
    .name::first-letter { text-transform: uppercase; }
    .cnt { font-family: var(--mono); font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .pbar { grid-column: 2 / -1; margin-top: var(--space-1); }
    .meta { margin: 0; font-size: 12px; line-height: 16px; color: var(--muted); }
  `,
})
export class TaskSteps {
  readonly activity = input.required<Activity>();

  readonly rows = computed<StepRow[]>(() => {
    const a = this.activity();
    const i = a.step_index;
    if (i === null || a.steps.length === 0) return a.step ? [{ name: a.step, state: 'now' }] : [];
    return a.steps.map((name, k) => ({ name, state: k < i ? 'passed' : k === i ? 'now' : 'next' }));
  });
  /** The running step's count, `1,200 / 5,000` (empty: it has none). */
  readonly count = computed(() => {
    const a = this.activity();
    return a.total > 0 ? `${n(a.done)} / ${n(a.total)}` : '';
  });
  readonly valueText = computed(() => {
    const a = this.activity();
    return `${n(a.done)} of ${n(a.total)}`;
  });
  readonly percent = computed(() => {
    const a = this.activity();
    return a.total > 0 ? Math.min(100, (100 * a.done) / a.total) : 0;
  });
  readonly meta = computed(() => activityMeta(this.activity()));
}
