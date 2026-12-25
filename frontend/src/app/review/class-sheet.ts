import { Component, computed, input, output } from '@angular/core';

import { DialogShell } from '../core/dialog';
import { AxelVehicleClass, VehicleSummary } from '../core/models';
import { effectiveClass } from '../core/vehicles';
import { ClassPick, ClassPicker } from './class-picker';

/**
 * The vehicle class on a phone card: the class picker in a dialog. Saved at once; the labels and the
 * review stay.
 */
@Component({
  selector: 'app-class-sheet',
  imports: [DialogShell, ClassPicker],
  template: `
    <app-dialog labelledBy="cs-title" describedBy="cs-text" (close)="close.emit()">
      <div class="modal-body">
        <div class="head">
          <h2 id="cs-title" class="dlg-title">Vehicle class</h2>
          <p id="cs-text" class="muted">
            <span class="mono">{{ vehicle() }}</span> · {{ current() ?? 'Unknown' }}{{ dbNote() }}
          </p>
        </div>
        <app-class-picker [summary]="summary()" [proposalFile]="proposalFile()" (pick)="pick.emit($event)" />
        <p class="muted small">Saved at once; the labels and the review stay as they are.</p>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-outline-secondary" (click)="close.emit()">Cancel</button>
      </div>
    </app-dialog>
  `,
  styles: `
    .head { display: flex; flex-direction: column; gap: 4px; }
    .btn { min-height: 40px; }
    @media (max-width: 576px) {
      .modal-body { padding: 16px; }
      .modal-footer { padding: 12px 16px; }
    }
    /* a phone on its side: little height */
    @media (orientation: landscape) and (max-height: 500px) {
      .modal-body { padding: 12px 16px; gap: 12px; }
      .modal-footer { padding: 8px 16px; }
      app-class-picker { --cp-cols: 8; --cp-btn-h: 36px; }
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

  readonly current = computed(() => effectiveClass(this.summary()));
  readonly dbNote = computed(() => {
    const s = this.summary();
    if (s.vehicle_class_set === null) return ' (weighing station)';
    return s.vehicle_class_set === s.vehicle_class ? " (weighing station's, confirmed)" : ` (weighing station: ${s.vehicle_class ?? 'none'})`;
  });
}
