import { Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, viewChild } from '@angular/core';

import { AppState } from '../core/app-state';
import { Icon, IconName } from '../core/icon';
import { shortId } from '../core/keys';
import { ExportResponse, ImportResult } from '../core/models';
import { TaskSteps } from './task-steps';

/** Failures of a prelabel import listed in the popover; the rest are counted. */
const FAILED_SHOWN = 3;
let instances = 0;

/**
 * The one place that tells about a long task of the server: a chip with a non-modal popover (its
 * steps, the time so far, what waits for it, its outcome). `bar`: the desktop top bar, where it is
 * also the spacer before the buttons; `header`: the phone headers and the phone top bar (the short
 * word only; the popover spans the header, which must be positioned); `line`: the phone start pages.
 */
@Component({
  selector: 'app-task-indicator',
  imports: [Icon, TaskSteps],
  host: {
    '[class.v-bar]': "variant() === 'bar'",
    '[class.v-header]': "variant() === 'header'",
    '[class.v-line]': "variant() === 'line'",
    '[class.empty]': '!view()',
    '(document:pointerdown)': 'outside($event)',
  },
  template: `
    @if (view(); as v) {
      <button #chip type="button" class="task-chip" [attr.data-state]="v.state" aria-haspopup="dialog"
        [attr.aria-expanded]="open()" [attr.aria-controls]="open() ? id : null" (click)="toggle()">
        @if (icon(); as name) { <app-icon class="ic" [name]="name" [stroke]="2.5" /> } @else { <span class="spinner" aria-hidden="true"></span> }
        @if (variant() === 'header') {
          <span class="t">{{ v.short }}</span>
        } @else {
          <span class="t">{{ v.title }}</span>
          @if (v.detail) { <span class="d"><span aria-hidden="true">· </span>{{ v.detail }}</span> }
          @if (v.numbers) { <span class="n">{{ v.numbers }}</span> }
        }
      </button>
      @if (open()) {
        <div class="pop task-pop" [id]="id" role="dialog" [attr.aria-labelledby]="id + '-t'" [attr.data-state]="v.state">
          <div class="head">
            @if (icon(); as name) { <app-icon class="ic" [name]="name" [stroke]="2.5" /> } @else { <span class="spinner" aria-hidden="true"></span> }
            <h3 class="title" [id]="id + '-t'">{{ v.title }}</h3>
          </div>
          @if (v.state === 'done' || v.state === 'failed') { <p>{{ v.detail }}</p> }
          @for (note of v.notes; track $index) { <p class="note">{{ note }}</p> }
          @if (v.activity && v.state !== 'done' && v.state !== 'failed') { <app-task-steps [activity]="v.activity" /> }
          @if (v.state === 'done') {
            @if (folder(); as f) { <code class="path small">{{ f }}</code> }
            @if (prelabels(); as r) {
              @if (r.updated_left) {
                <p class="note">{{ fmt(r.updated_left) }} {{ r.updated_left === 1 ? 'vehicle keeps' : 'vehicles keep' }} an older
                  prelabel (reviewed or edited). The <b>New prelabel</b> filter finds them.</p>
              }
              @if (r.failed.length) {
                <ul class="fails small">
                  @for (f of r.failed.slice(0, failedShown); track $index) {
                    <li><code>{{ shortId(f.id) }}</code>{{ f.frame_index === null ? '' : ' frame ' + f.frame_index }}: {{ f.error }}</li>
                  }
                  @if (r.failed.length > failedShown) { <li>and {{ fmt(r.failed.length - failedShown) }} more</li> }
                </ul>
              }
            }
          }
          @let owner = v.owner;
          @switch (v.state) {
            @case ('done') {
              <div class="acts">
                <button type="button" class="btn btn-sm btn-outline-secondary" (click)="dismiss()">Dismiss</button>
                @if (owner) { <button type="button" class="btn btn-sm btn-primary" (click)="show(owner)">Show result</button> }
              </div>
            }
            @case ('failed') {
              <div class="acts">
                <button type="button" class="btn btn-sm btn-outline-secondary" (click)="dismiss()">Dismiss</button>
                @if (owner) { <button type="button" class="btn btn-sm btn-primary" (click)="retry(owner)">Try again…</button> }
              </div>
            }
            @default {
              @if (owner && !shown(owner)) {
                <div class="acts">
                  <button type="button" class="btn btn-sm btn-outline-secondary" (click)="show(owner)">
                    {{ owner === 'export' ? 'Show export' : 'Show import' }}</button>
                </div>
              }
            }
          }
        </div>
      }
    }
  `,
  styles: `
    :host { display: flex; align-items: center; min-width: 0; }
    /* the spacer before the top bar's buttons: it takes the room left and gives it up first */
    :host(.v-bar) { position: relative; flex: 1 1 0; justify-content: flex-end; }
    /* no box of its own: the chip is the header's flex item, the popover hangs from the header */
    :host(.v-header) { display: contents; }
    :host(.v-line) { position: relative; display: block; }
    :host(.empty:not(.v-bar)) { display: none; }

    .task-chip {
      --edge: var(--border-strong);
      display: inline-flex; align-items: center; gap: var(--space-2); min-width: 0; max-width: 100%;
      height: var(--control-h); padding: 0 var(--space-3); border: 1px solid var(--edge); border-radius: var(--radius-md);
      background: var(--bg-raised); color: var(--fg); font-size: 14px; line-height: 20px; white-space: nowrap;
      transition: background-color 150ms, border-color 150ms;
    }
    .task-chip:hover, .task-chip[aria-expanded='true'] { box-shadow: inset 0 0 0 1px var(--edge); }
    .task-chip[data-state='lost'] { --edge: var(--warn); background: var(--warn-soft); }
    .task-chip[data-state='done'] { --edge: var(--good); background: var(--good-soft); }
    .task-chip[data-state='failed'] { --edge: var(--bad); background: var(--bad-soft); }
    .t { flex: none; font-weight: 700; }
    .d { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--muted); }
    .n { flex: none; font-family: var(--mono); font-size: 12px; font-variant-numeric: tabular-nums; }
    :host(.v-header) .task-chip { flex: 0 1 auto; max-width: 40%; height: var(--touch-min); }
    :host(.v-header) .t { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    :host(.v-line) .task-chip { width: 100%; height: var(--touch-min); font-size: inherit; line-height: inherit; }
    :host(.v-line) .n { font-size: 14px; }
    /* the state's icon takes the tone (chip and popover); running has the spinner */
    [data-state='lost'] .ic { color: var(--warn); }
    [data-state='done'] .ic { color: var(--good); }
    [data-state='failed'] .ic { color: var(--bad); }

    .task-pop { width: 320px; max-width: calc(100vw - 2 * var(--space-2)); max-height: 70vh; max-height: 70dvh; overflow-y: auto; font-size: 14px; line-height: 20px; }
    :host(.v-bar) .task-pop { right: 0; }
    :host(.v-header) .task-pop { top: calc(100% + var(--space-1)); left: var(--pop-inset, 0); right: var(--pop-inset, 0); width: auto; max-width: none; }
    :host(.v-line) .task-pop { left: 0; right: 0; width: auto; }
    .task-pop p { margin: 0; }
    .head { display: flex; align-items: center; gap: var(--space-2); }
    .title { margin: 0; font-size: 14px; line-height: 20px; }
    .note { color: var(--muted); }
    /* the lost line is the news, the lock line under it is not */
    [data-state='lost'] .note:first-of-type { color: var(--fg); }
    .path { display: block; padding: var(--space-1) var(--space-2); border-radius: var(--radius-sm); background: var(--bg-hover); word-break: break-all; }
    .fails { margin: 0; padding-left: 18px; }
    .acts { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-2); }
    @media (pointer: coarse) { .acts .btn { min-height: var(--touch-min); } }
    @media (prefers-reduced-motion: reduce) { .task-chip { transition: none; } }
  `,
})
export class TaskIndicator {
  readonly app = inject(AppState);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly variant = input<'bar' | 'header' | 'line'>('bar');

  /** What the chip shows (nothing while the startup page stands in for the pages). */
  readonly view = computed(() => (this.app.startupPage() ? null : this.app.chip()));
  readonly open = signal(false);
  readonly id = `task-pop-${++instances}`;
  readonly shortId = shortId;
  readonly failedShown = FAILED_SHOWN;
  readonly fmt = (v: number) => v.toLocaleString('en-US');
  private readonly chip = viewChild<ElementRef<HTMLElement>>('chip');
  /** The icon of the state (null: running, the spinner). */
  readonly icon = computed<IconName | null>(() => {
    const state = this.view()?.state;
    return state === 'lost' ? 'alert-triangle' : state === 'done' ? 'check' : state === 'failed' ? 'alert-circle' : null;
  });

  /** The folder of a finished export of this tab. */
  readonly folder = computed(() => {
    const job = this.app.job();
    return job?.state === 'done' && job.kind === 'export' ? ((job.result as ExportResponse | null)?.folder ?? null) : null;
  });
  /** The outcome of a finished prelabel import of this tab (it has no dialog: the popover shows it). */
  readonly prelabels = computed(() => {
    const job = this.app.job();
    return job?.state === 'done' && job.kind === 'import_prelabels' ? (job.result as ImportResult | null) : null;
  });

  constructor() {
    // the chip went away (the task ended, its outcome was seen): so does the popover
    effect(() => {
      if (!this.view()) this.open.set(false);
    });
    // Escape closes the popover only: on the phone pages it would end the session otherwise (their
    // keys are window listeners, so this one listens before them, in the capture phase)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !this.open() || (document.activeElement as HTMLElement | null)?.closest('app-dialog')) return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    };
    window.addEventListener('keydown', onKey, true);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('keydown', onKey, true));
  }

  toggle(): void {
    this.open.update((o) => !o);
  }

  /** Close the popover; the focus goes back to the chip. */
  close(): void {
    this.open.set(false);
    this.chip()?.nativeElement.focus();
  }

  outside(e: Event): void {
    if (this.open() && !this.host.nativeElement.contains(e.target as Node)) this.open.set(false);
  }

  shown(owner: 'export' | 'import'): boolean {
    return owner === 'export' ? this.app.exportOpen() : this.app.importOpen();
  }

  /** Open the task's dialog (its progress or its result); the dialog gives the focus back to the chip. */
  show(owner: 'export' | 'import'): void {
    this.close();
    (owner === 'export' ? this.app.exportOpen : this.app.importOpen).set(true);
  }

  /** Back to the options of the failed export or import. */
  retry(owner: 'export' | 'import'): void {
    this.app.dismissJob();
    this.show(owner);
  }

  dismiss(): void {
    this.open.set(false);
    this.app.dismissJob();
  }
}
