import { Component, computed, input, output } from '@angular/core';

import { DialogShell } from '../core/dialog';
import { Icon } from '../core/icon';
import { AxelVehicleClass, VehicleClassEdit, VehicleSummary } from '../core/models';
import { SETTABLE_CLASSES, classShort, effectiveClass } from '../core/vehicles';

/** A class decision as the sheet picks it: the edit for the API, and its name in the bar. */
export interface ClassPick {
  edit: VehicleClassEdit;
  text: string;
}

/**
 * The vehicle class on a phone card: accept the open proposal, or tap any class (also the one in
 * effect, to confirm it). Saved at once; the labels and the review stay.
 */
@Component({
  selector: 'app-class-sheet',
  imports: [DialogShell, Icon],
  template: `
    <app-dialog labelledBy="cs-title" describedBy="cs-text" (close)="close.emit()">
      <div class="modal-body">
        <div class="head">
          <h2 id="cs-title" class="dlg-title">Vehicle class</h2>
          <p id="cs-text" class="muted">
            <span class="mono">{{ vehicle() }}</span> · {{ current() ?? 'Unknown' }}{{ dbNote() }}
          </p>
        </div>
        @if (proposal(); as p) {
          <div class="c-alert c-alert--info">
            <app-icon name="info" [size]="20" />
            <div class="c-alert__body">
              <span class="c-alert__title">Proposal: {{ p.vehicle_class }}</span>
              @if (p.reason) { “{{ p.reason }}” }
              <div class="c-alert__actions">
                <button type="button" class="btn btn-primary" data-autofocus (click)="accept(p.vehicle_class)">
                  <app-icon name="check" />Accept {{ short(p.vehicle_class) }}
                </button>
              </div>
            </div>
          </div>
        }
        <div class="grid" role="group" aria-label="Set the vehicle class">
          @for (c of classes; track c) {
            <button type="button" class="btn btn-outline-secondary" [attr.aria-pressed]="current() === c"
              [title]="c === summary().vehicle_class ? c + ': keep the weighing station\\'s class' : 'Set the class to ' + c"
              (click)="set(c)">{{ short(c) }}</button>
          }
        </div>
        <div class="more">
          @if (confirmOther(); as k) {
            <button type="button" class="btn btn-outline-secondary" (click)="set(k)">Confirm {{ k }}</button>
          }
          @if (summary().vehicle_class_set !== null) {
            <button type="button" class="btn btn-outline-secondary" (click)="remove()"
              title="The weighing station's class is in effect again">Remove decision</button>
          }
        </div>
        <p class="muted small">Saved at once; the labels and the review stay as they are.</p>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-outline-secondary" (click)="close.emit()">Cancel</button>
      </div>
    </app-dialog>
  `,
  styles: `
    .head { display: flex; flex-direction: column; gap: 4px; }
    .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
    .grid .btn { --bs-btn-padding-x: 4px; }
    .grid .btn[aria-pressed='true'] {
      --bs-btn-bg: var(--bg-sel); --bs-btn-hover-bg: var(--bg-sel);
      --bs-btn-border-color: var(--accent); --bs-btn-hover-border-color: var(--accent);
    }
    .more { display: flex; flex-wrap: wrap; gap: 6px; }
    .more:empty { display: none; }
    .btn { min-height: 40px; }
    @media (max-width: 576px) {
      .modal-body { padding: 16px; }
      .modal-footer { padding: 12px 16px; }
    }
    /* a phone on its side: little height */
    @media (orientation: landscape) and (max-height: 500px) {
      .modal-body { padding: 12px 16px; gap: 12px; }
      .modal-footer { padding: 8px 16px; }
      .grid { grid-template-columns: repeat(8, minmax(0, 1fr)); }
      .btn { min-height: 36px; }
    }
  `,
})
export class ClassSheet {
  /** The open vehicle, as shown (short id). */
  readonly vehicle = input.required<string>();
  readonly summary = input.required<VehicleSummary>();
  /** The vehicle's proposal file, offered while the proposal is open. */
  readonly proposalFile = input<AxelVehicleClass | null>(null);
  readonly pick = output<ClassPick>();
  readonly close = output<void>();

  readonly classes = SETTABLE_CLASSES;
  readonly current = computed(() => effectiveClass(this.summary()));
  readonly proposal = computed(() => {
    const p = this.proposalFile();
    const s = this.summary();
    return p && s.vehicle_class_proposal_open && p.vehicle_class === s.vehicle_class_proposal ? p : null;
  });
  readonly dbNote = computed(() => {
    const s = this.summary();
    if (s.vehicle_class_set === null) return ' (weighing station)';
    return s.vehicle_class_set === s.vehicle_class ? " (weighing station's, confirmed)" : ` (weighing station: ${s.vehicle_class ?? 'none'})`;
  });
  /** The weighing station's class if no class button stands for it (e.g. Sonstige) and it is not confirmed yet. */
  readonly confirmOther = computed(() => {
    const s = this.summary();
    const db = s.vehicle_class;
    return db !== null && !(SETTABLE_CLASSES as readonly string[]).includes(db) && s.vehicle_class_set !== db ? db : null;
  });

  short(c: string): string {
    return classShort(c);
  }

  set(c: string): void {
    this.pick.emit({ edit: { vehicle_class: c }, text: `Class ${classShort(c)}` });
  }

  accept(c: string): void {
    this.pick.emit({ edit: { vehicle_class: c, accept_proposal: true }, text: `Accept ${classShort(c)}` });
  }

  remove(): void {
    this.pick.emit({ edit: { vehicle_class: null }, text: 'Class decision removed' });
  }
}
