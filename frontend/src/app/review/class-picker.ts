import { Component, computed, input, output } from '@angular/core';

import { Icon } from '../core/icon';
import { AxelVehicleClass, VehicleClassEdit, VehicleSummary } from '../core/models';
import { SETTABLE_CLASSES, classHint, classShort } from '../core/vehicles';

/** A class decision as the picker gives it: the edit for the API, and its name in the bar. */
export interface ClassPick {
  edit: VehicleClassEdit;
  text: string;
}

/**
 * The class choice of a vehicle: accept the open proposal, or tap any class (the weighing
 * station's is tagged DB; a pressed one is the class a person decided on), or remove the decision.
 * Keeping the class in effect is the caller's Keep button (`keepChoice`). The class sheet of the
 * phone cards and the class view use it. The grid comes last and stays at the bottom of the host
 * (proposal and decision grow upwards, so the buttons do not move); its columns follow `--cp-cols`
 * (default 4), the button height `--cp-btn-h`, the lines of the proposal's reason `--cp-why-lines`.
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
        <button type="button" class="btn btn-outline-secondary accept" (click)="accept(p.vehicle_class)"
          [title]="'Accept the proposal ' + p.vehicle_class + ': ' + hint(p.vehicle_class) + (keys() ? ' (A)' : '')">
          <app-icon name="check" />Accept {{ short(p.vehicle_class) }}@if (keys()) {<kbd aria-hidden="true">A</kbd>}
        </button>
      </div>
    }
    @if (decision(); as d) {
      <div class="more">
        <span class="dec">Decided: <b>{{ d.set }}</b>{{ d.note }}</span>
        <button type="button" class="btn btn-outline-secondary" (click)="remove()"
          title="Take the decision back: the weighing station's class is in effect again">Remove decision</button>
      </div>
    }
    <div class="grid" role="group" aria-label="Set the vehicle class">
      @for (c of classes; track c; let i = $index) {
        @let db = c === summary()?.vehicle_class;
        <button type="button" class="btn btn-outline-secondary" [attr.aria-pressed]="decided() === c" [disabled]="!summary()"
          [attr.aria-label]="c + (db ? ', the weighing station\\'s class' : '')" [title]="titleOf(c, db, i + 1)"
          (click)="set(c)">
          <span class="lbl"><span class="name">{{ short(c) }}</span>@if (db) {<span class="db" aria-hidden="true">DB</span>}</span>
          @if (keys()) { <kbd aria-hidden="true">{{ i + 1 }}</kbd> }
        </button>
      }
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: var(--cp-gap, 12px); min-width: 0; }
    /* a taller host (a column): the free space goes above, the grid stays at the bottom */
    :host > :first-child { margin-top: auto; }
    .btn { min-height: var(--cp-btn-h, 40px); }
    /* Accept goes under the reason where the row is narrow */
    .prop { flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); }
    .prop .c-alert__body { flex: 1 1 180px; display: flex; flex-direction: column; }
    /* the reason: two lines at most */
    .why {
      display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: var(--cp-why-lines, 2); line-clamp: var(--cp-why-lines, 2);
      overflow: hidden; overflow-wrap: anywhere;
    }
    .accept { flex: 1 0 auto; }
    .grid { display: grid; grid-template-columns: repeat(var(--cp-cols, 4), minmax(0, 1fr)); gap: 6px; }
    /* each class button is a container: what it shows depends on its width (see below) */
    .grid .btn {
      --bs-btn-padding-x: var(--space-1); --bs-btn-padding-y: 0; position: relative; container-type: inline-size;
      display: inline-flex; align-items: center; justify-content: center; gap: var(--space-1);
    }
    .grid .btn[aria-pressed='true'] {
      --bs-btn-bg: var(--bg-sel); --bs-btn-hover-bg: var(--bg-sel);
      --bs-btn-border-color: var(--accent); --bs-btn-hover-border-color: var(--accent);
    }
    .lbl { display: inline-flex; align-items: center; justify-content: center; gap: var(--space-1); min-width: 0; max-width: 100%; }
    .name { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
    .db {
      flex: none; padding: 0 var(--space-1); border-radius: var(--radius-sm); background: var(--bg-hover); color: var(--muted);
      font-size: 12px; line-height: 16px; font-weight: 700;
    }
    /* a narrow button (phones): the DB tag under the name, so the name is never cut ("Phantom DB": about 95 px) */
    @container (max-width: 99px) {
      .lbl { flex-direction: column; gap: 0; }
      .db { line-height: 14px; }
    }
    kbd { display: none; }
    /* a mouse: the keys are worth a hint; on a class button only where the name and its DB tag still
       fit next to it ("Phantom DB 8": about 115 px); the keys work all the same, in the order shown */
    @media (hover: hover) and (pointer: fine) {
      .accept kbd { display: inline; }
      @container (min-width: 120px) { .grid kbd { display: inline; } }
    }
    .more { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px var(--space-2); }
    .dec { min-width: 0; font-size: 14px; line-height: 20px; }
  `,
})
export class ClassPicker {
  /** The vehicle (null: not loaded yet; the buttons are disabled). */
  readonly summary = input.required<VehicleSummary | null>();
  /** The vehicle's proposal file, offered while the proposal is open. */
  readonly proposalFile = input<AxelVehicleClass | null>(null);
  /** Show the keys (1–8, A) on the buttons: the class view takes them. */
  readonly keys = input(false);
  readonly pick = output<ClassPick>();

  readonly classes = SETTABLE_CLASSES;
  /** The class a person decided on (the pressed button; null: nobody decided yet). */
  readonly decided = computed(() => this.summary()?.vehicle_class_set ?? null);
  /** `Decided: Lkw+A (DB: Lkw)`, or `Decided: Lkw, the DB class`. */
  readonly decision = computed(() => {
    const s = this.summary();
    const set = s?.vehicle_class_set ?? null;
    if (!s || set === null) return null;
    const note = set === s.vehicle_class ? ', the DB class' : ` (DB: ${classShort(s.vehicle_class) || 'none'})`;
    return { set: classShort(set), note };
  });
  /** The open proposal, if the file read is the one the summary knows. */
  readonly proposal = computed(() => {
    const p = this.proposalFile();
    const s = this.summary();
    return p && s?.vehicle_class_proposal_open && p.vehicle_class === s.vehicle_class_proposal ? p : null;
  });

  short(c: string): string {
    return classShort(c);
  }

  hint(c: string): string {
    return classHint(c);
  }

  titleOf(c: string, db: boolean, n: number): string {
    const what = db ? `${c}: keep the weighing station's class — ${classHint(c)}` : `Set the class to ${c}: ${classHint(c)}`;
    return what + (this.keys() ? ` (${n})` : '');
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

  /** Accept the open proposal (key A); false if there is none. */
  acceptOpen(): boolean {
    const p = this.proposal();
    if (p) this.accept(p.vehicle_class);
    return !!p;
  }

  remove(): void {
    this.pick.emit({ edit: { vehicle_class: null }, text: 'Class decision removed' });
  }
}
