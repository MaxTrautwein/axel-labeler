import { Component, computed, input, output } from '@angular/core';

import { Icon } from '../core/icon';
import { AxelVehicleClass, VehicleClassEdit, VehicleSummary } from '../core/models';
import { SETTABLE_CLASSES, classShort, effectiveClass } from '../core/vehicles';

/** A class decision as the picker gives it: the edit for the API, and its name in the bar. */
export interface ClassPick {
  edit: VehicleClassEdit;
  text: string;
}

/**
 * The class choice of a vehicle: accept the open proposal, or tap any class (the one in effect too,
 * to confirm it; the weighing station's is tagged DB), confirm a DB class no button stands for, or
 * remove the decision. The class sheet of the phone cards and the class view use it; the
 * columns of the grid follow `--cp-cols` (default 4), the button height `--cp-btn-h`.
 */
@Component({
  selector: 'app-class-picker',
  imports: [Icon],
  template: `
    @if (proposal(); as p) {
      <div class="c-alert c-alert--info prop">
        <app-icon name="info" [size]="20" />
        <div class="c-alert__body">
          <span class="c-alert__title">Proposal: {{ p.vehicle_class }}</span>
          @if (p.reason) { <span class="why" [title]="p.reason">“{{ p.reason }}”</span> }
        </div>
        <button type="button" class="btn btn-primary accept" data-autofocus (click)="accept(p.vehicle_class)"
          [title]="'Accept the proposal ' + p.vehicle_class + (keys() ? ' (Enter)' : '')">
          <app-icon name="check" />Accept {{ short(p.vehicle_class) }}@if (keys()) {<kbd aria-hidden="true">Enter</kbd>}
        </button>
      </div>
    }
    <div class="grid" role="group" aria-label="Set the vehicle class">
      @for (c of classes; track c; let i = $index) {
        @let db = c === summary()?.vehicle_class;
        <button type="button" class="btn btn-outline-secondary" [attr.aria-pressed]="current() === c" [disabled]="!summary()"
          [attr.aria-label]="c + (db ? ', the weighing station\\'s class' : '')"
          [title]="(db ? c + ': keep the weighing station\\'s class' : 'Set the class to ' + c) + (keys() ? ' (' + (i + 1) + ')' : '')"
          (click)="set(c)">
          <span class="name">{{ short(c) }}</span>
          @if (db) { <span class="db" aria-hidden="true">DB</span> }
          @if (keys()) { <kbd aria-hidden="true">{{ i + 1 }}</kbd> }
        </button>
      }
    </div>
    @if (confirmOther() || decided()) {
      <div class="more">
        @if (confirmOther(); as k) {
          <button type="button" class="btn btn-outline-secondary" (click)="set(k)"
            title="Keep the weighing station's class">Confirm {{ k }}</button>
        }
        @if (decided()) {
          <button type="button" class="btn btn-outline-secondary" (click)="remove()"
            title="The weighing station's class is in effect again">Remove decision</button>
        }
      </div>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: var(--cp-gap, 12px); min-width: 0; }
    .btn { min-height: var(--cp-btn-h, 40px); }
    /* Accept goes under the reason where the row is narrow */
    .prop { flex-wrap: wrap; align-items: center; gap: 8px 12px; }
    .prop .c-alert__body { flex: 1 1 180px; display: flex; flex-direction: column; }
    /* the reason: two lines at most */
    .why { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
    .accept { flex: 1 0 auto; }
    .accept kbd { background: transparent; color: inherit; border-color: currentColor; }
    .grid { display: grid; grid-template-columns: repeat(var(--cp-cols, 4), minmax(0, 1fr)); gap: 6px; }
    .grid .btn {
      --bs-btn-padding-x: 4px; position: relative;
      display: inline-flex; align-items: center; justify-content: center; gap: 4px;
    }
    .grid .btn[aria-pressed='true'] {
      --bs-btn-bg: var(--bg-sel); --bs-btn-hover-bg: var(--bg-sel);
      --bs-btn-border-color: var(--accent); --bs-btn-hover-border-color: var(--accent);
    }
    .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .db {
      flex: none; padding: 0 4px; border-radius: 4px; background: var(--bg-hover); color: var(--muted);
      font-size: 11px; line-height: 16px; font-weight: 700;
    }
    kbd { display: none; }
    /* a mouse: the keys are worth a hint */
    @media (hover: hover) and (pointer: fine) { kbd { display: inline; } }
    .more { display: flex; flex-wrap: wrap; gap: 6px; }
  `,
})
export class ClassPicker {
  /** The vehicle (null: not loaded yet; the buttons are disabled). */
  readonly summary = input.required<VehicleSummary | null>();
  /** The vehicle's proposal file, offered while the proposal is open. */
  readonly proposalFile = input<AxelVehicleClass | null>(null);
  /** Show the keys (1–8, Enter) on the buttons: the class view takes them. */
  readonly keys = input(false);
  readonly pick = output<ClassPick>();

  readonly classes = SETTABLE_CLASSES;
  readonly current = computed(() => {
    const s = this.summary();
    return s ? effectiveClass(s) : null;
  });
  readonly decided = computed(() => (this.summary()?.vehicle_class_set ?? null) !== null);
  /** The open proposal, if the file read is the one the summary knows. */
  readonly proposal = computed(() => {
    const p = this.proposalFile();
    const s = this.summary();
    return p && s?.vehicle_class_proposal_open && p.vehicle_class === s.vehicle_class_proposal ? p : null;
  });
  /** The weighing station's class if no class button stands for it (e.g. Sonstige) and it is not confirmed yet. */
  readonly confirmOther = computed(() => {
    const s = this.summary();
    const db = s?.vehicle_class ?? null;
    return s && db !== null && !(SETTABLE_CLASSES as readonly string[]).includes(db) && s.vehicle_class_set !== db ? db : null;
  });

  short(c: string): string {
    return classShort(c);
  }

  set(c: string): void {
    this.pick.emit({ edit: { vehicle_class: c }, text: `Class ${classShort(c)}` });
  }

  /** The class of the n-th button (1-based; keys 1–8). */
  setNth(n: number): void {
    const c = this.classes[n - 1];
    if (c) this.set(c);
  }

  accept(c: string): void {
    this.pick.emit({ edit: { vehicle_class: c, accept_proposal: true }, text: `Accept ${classShort(c)}` });
  }

  /** Accept the open proposal (key Enter); false if there is none. */
  acceptOpen(): boolean {
    const p = this.proposal();
    if (p) this.accept(p.vehicle_class);
    return !!p;
  }

  remove(): void {
    this.pick.emit({ edit: { vehicle_class: null }, text: 'Class decision removed' });
  }
}
