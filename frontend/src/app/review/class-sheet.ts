import { Component, computed, inject, input, output } from '@angular/core';

import { AppState } from '../core/app-state';
import { DialogShell } from '../core/dialog';
import { Icon } from '../core/icon';
import { AxelVehicleClass, VehicleSummary } from '../core/models';
import { WEIGHT_TITLE, effectiveClass, keepChoice, weightHint, weightText } from '../core/vehicles';
import { ClassPick, ClassPicker } from './class-picker';

/**
 * The vehicle class on a phone card: the class picker in a dialog, Keep (the class in effect) in
 * the footer. Saved at once; the labels and the review stay.
 */
@Component({
  selector: 'app-class-sheet',
  imports: [DialogShell, Icon, ClassPicker],
  template: `
    <app-dialog labelledBy="cs-title" describedBy="cs-text" (close)="close.emit()">
      <div class="modal-body">
        <div class="head">
          <div class="title-row">
            <h2 id="cs-title" class="dlg-title">Vehicle class</h2>
            <button type="button" class="btn btn-outline-secondary ib ghost help" aria-label="How to choose the class"
              title="How to choose the class" (click)="app.classGuideOpen.set(true)"><app-icon name="help-circle" [size]="20" /></button>
          </div>
          <p id="cs-text" class="muted">
            <span class="mono">{{ vehicle() }}</span> · {{ current() ?? 'Unknown' }}{{ dbNote() }}@if (weight()) {
              · <span class="wt" [title]="weightTitle">{{ weight() }}</span>
            }
          </p>
          @if (hint(); as h) {
            <p class="hint"><app-icon name="alert-triangle" class="warn" [size]="16" [stroke]="2.5" /><span>{{ h.text }}</span></p>
          }
        </div>
        <app-class-picker [summary]="summary()" [proposalFile]="proposalFile()" (pick)="pick.emit($event)" />
        <p class="muted small">Saved at once; the labels and the review stay as they are.</p>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-outline-secondary" [attr.data-autofocus]="keep() ? null : ''" (click)="close.emit()">Cancel</button>
        @if (keep(); as k) {
          <button type="button" class="btn btn-primary" data-autofocus [title]="k.title" (click)="keepIt(k.cls, k.text)">
            <app-icon name="check" />{{ k.label }}
          </button>
        }
      </div>
    </app-dialog>
  `,
  styles: `
    .head { display: flex; flex-direction: column; gap: var(--space-1); }
    .title-row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
    /* a finger's target, without making the title row taller */
    .help { width: var(--touch-min); margin-block: -6px; margin-right: calc(-1 * var(--space-2)); color: var(--muted); }
    .help:hover { color: var(--fg); }
    .wt { font-variant-numeric: tabular-nums; }
    .hint { display: flex; align-items: flex-start; gap: 6px; font-size: 14px; line-height: 20px; }
    .hint app-icon { flex: none; margin-top: 2px; }
    .btn { min-height: var(--touch-min); }
    @media (max-width: 576px) {
      .modal-body { padding: var(--space-4); }
      .modal-footer { padding: var(--space-3) var(--space-4); }
    }
    /* a phone on its side: little height */
    @media (orientation: landscape) and (max-height: 500px) {
      .modal-body { padding: var(--space-3) var(--space-4); gap: var(--space-3); }
      .modal-footer { padding: var(--space-2) var(--space-4); }
      /* 4 columns: the dialog is 500 px at most, 8 would cut the names */
      app-class-picker { --cp-cols: 4; --cp-btn-h: 36px; --cp-why-lines: 1; }
      .btn { min-height: 36px; }
      .help { margin-block: -4px; }
    }
  `,
})
export class ClassSheet {
  readonly app = inject(AppState);

  /** The open vehicle, as shown (short id). */
  readonly vehicle = input.required<string>();
  readonly summary = input.required<VehicleSummary>();
  /** The vehicle's proposal file, offered while the proposal is open. */
  readonly proposalFile = input<AxelVehicleClass | null>(null);
  readonly pick = output<ClassPick>();
  readonly close = output<void>();

  readonly weightTitle = WEIGHT_TITLE;
  readonly current = computed(() => effectiveClass(this.summary()));
  readonly dbNote = computed(() => {
    const s = this.summary();
    if (s.vehicle_class_set === null) return ' (weighing station)';
    return s.vehicle_class_set === s.vehicle_class ? " (weighing station's, confirmed)" : ` (weighing station: ${s.vehicle_class ?? 'none'})`;
  });
  /** Keep the class in effect, when that saves something (a decided vehicle without an open proposal: Cancel). */
  readonly keep = computed(() => {
    const k = keepChoice(this.summary());
    return k?.save ? k : null;
  });
  readonly weight = computed(() => weightText(this.summary().total_weight));
  readonly hint = computed(() => weightHint(this.summary().total_weight, this.current()));

  keepIt(cls: string, text: string): void {
    this.pick.emit({ edit: { vehicle_class: cls }, text });
  }
}
