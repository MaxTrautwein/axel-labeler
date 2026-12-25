import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';

import { EditorStore } from '../core/editor';
import { Icon } from '../core/icon';
import { SETTABLE_CLASSES, classShort } from '../core/vehicles';

/**
 * The vehicle class: the weighing station's, a proposal (from `<uuid>.vehicle-class.json`) and a
 * person's decision. A decision is saved at once, on its own; the labels and the review stay.
 */
@Component({
  selector: 'app-class-panel',
  imports: [DatePipe, Icon],
  template: `
    <section class="panel" aria-labelledby="cls-h">
      <header class="panel-head">
        <h3 id="cls-h">Vehicle class</h3>
        @if (badge(); as b) { <span class="c-badge c-badge--{{ b.tone }}" [title]="b.title">{{ b.text }}</span> }
      </header>
      @if (ed.summary(); as s) {
        <span>
          <b>{{ ed.vehicleClass() ?? 'Unknown' }}</b>
          @if (s.vehicle_class_set === null) {
            <span class="muted"> · weighing station</span>
          } @else if (s.vehicle_class_set === s.vehicle_class) {
            <span class="muted"> · weighing station's, confirmed</span>
          } @else {
            <span class="muted"> · weighing station: {{ s.vehicle_class ?? 'none' }}</span>
          }
        </span>
        @if (s.vehicle_class_set !== null) {
          <span class="small muted">
            {{ s.vehicle_class_by === 'prelabeler' ? 'Proposal accepted' : 'Set by hand' }}
            @if (review()?.at; as at) { · {{ at | date: 'short' }} }
            @if (s.vehicle_class_reason) { · “{{ s.vehicle_class_reason }}” }
          </span>
        }
        @if (proposal(); as p) {
          <div class="c-alert c-alert--{{ p.open ? 'info' : 'neutral' }}" role="status">
            <app-icon name="info" [size]="20" />
            <div class="c-alert__body">
              <span class="c-alert__title">Proposal: {{ p.cls }}{{ p.open ? '' : p.inEffect ? ' (in effect)' : ' (decided)' }}</span>
              @if (p.reason) { “{{ p.reason }}” }
              <span class="small muted d-block">{{ p.tool }}</span>
              @if (aggregate() && p.open) {
                <div class="c-alert__actions">
                  <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="ed.classSaving()" (click)="accept(p.cls)"
                    title="The proposal is right: set it as the vehicle class">
                    <app-icon name="check" />Accept {{ short(p.cls) }}
                  </button>
                  @if (ed.vehicleClass(); as cur) {
                    <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="ed.classSaving()" (click)="set(cur)"
                      title="The class in effect is right: keep it (the proposal is no longer open)">
                      Keep {{ short(cur) }}
                    </button>
                  }
                </div>
              }
            </div>
          </div>
        }
        @if (aggregate()) {
          <div class="cbtns" role="group" aria-label="Set the vehicle class">
            @for (c of classes; track c) {
              <button type="button" class="btn btn-sm btn-outline-secondary" [attr.aria-pressed]="ed.vehicleClass() === c"
                [disabled]="ed.classSaving()" [title]="titleOf(c)" (click)="set(c)">{{ short(c) }}</button>
            }
          </div>
          <div class="d-flex flex-wrap align-items-center gap-2">
            <label for="cls-reason" class="small muted">Reason</label>
            <input id="cls-reason" #reasonBox class="form-control form-control-sm reason" placeholder="Why (optional)" autocomplete="off"
              [value]="reason()" (input)="reason.set(reasonBox.value)" (keydown.escape)="reasonBox.blur()" />
            @if (confirmOther(); as k) {
              <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="ed.classSaving()" (click)="set(k)"
                [title]="'Confirm the weighing station\\'s class ' + k">Confirm {{ k }}</button>
            }
            @if (s.vehicle_class_set !== null) {
              <button type="button" class="btn btn-sm btn-outline-secondary" [disabled]="ed.classSaving()" (click)="remove()"
                title="Take the decision back: the weighing station's class is in effect again">Remove</button>
            }
          </div>
          <span class="small muted">Saved at once; the labels and the review stay as they are.</span>
        } @else {
          <span class="small muted">The class is set on the vehicle (the aggregate).</span>
        }
      }
    </section>
  `,
  styles: `
    .cbtns { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; }
    .cbtns .btn { --bs-btn-padding-x: 4px; }
    .cbtns .btn[aria-pressed='true'] {
      --bs-btn-bg: var(--bg-sel); --bs-btn-hover-bg: var(--bg-sel);
      --bs-btn-border-color: var(--accent); --bs-btn-hover-border-color: var(--accent);
    }
    .reason { flex: 1 1 140px; width: auto; }
    .d-block { display: block; }
  `,
})
export class ClassPanel {
  readonly ed = inject(EditorStore);
  readonly classes = SETTABLE_CLASSES;
  /** The reason typed for the next decision (cleared once it is saved). */
  readonly reason = signal('');

  readonly aggregate = computed(() => this.ed.frame() === null && this.ed.doc() !== null);
  readonly review = computed(() => this.ed.doc()?.vehicle_class_review ?? null);

  /** The proposal as shown: of the opened aggregate (the file), else of the summary. */
  readonly proposal = computed(() => {
    const s = this.ed.summary();
    const p = this.ed.classProposal();
    const cls = p?.vehicle_class ?? s?.vehicle_class_proposal ?? null;
    if (!s || cls === null) return null;
    const tool = p ? [p.tool.name, p.tool.version, p.score != null ? `score ${p.score}` : null].filter(Boolean).join(' · ') : '';
    return {
      cls,
      reason: p?.reason ?? s.vehicle_class_proposal_reason,
      tool,
      open: s.vehicle_class_proposal_open,
      inEffect: cls === this.ed.vehicleClass(),
    };
  });

  readonly badge = computed((): { text: string; tone: string; title: string } | null => {
    const s = this.ed.summary();
    if (!s) return null;
    if (s.vehicle_class_proposal_open) return { text: 'Proposal open', tone: 'info', title: 'A proposal differs from the class in effect' };
    if (s.vehicle_class_set !== null && s.vehicle_class_set !== s.vehicle_class) {
      return { text: 'Corrected', tone: 'warning', title: `The weighing station said ${s.vehicle_class ?? 'none'}` };
    }
    if (s.vehicle_class_set !== null) return { text: 'Confirmed', tone: 'success', title: "The weighing station's class was confirmed" };
    return null;
  });

  /** The weighing station's class if no class button stands for it (e.g. Sonstige) and it is not confirmed yet. */
  readonly confirmOther = computed(() => {
    const s = this.ed.summary();
    const db = s?.vehicle_class ?? null;
    return db !== null && !(SETTABLE_CLASSES as readonly string[]).includes(db) && s!.vehicle_class_set !== db ? db : null;
  });

  short(c: string): string {
    return classShort(c);
  }

  titleOf(c: string): string {
    const db = this.ed.summary()?.vehicle_class;
    return c === db ? `${c}: keep the weighing station's class` : `Set the class to ${c}`;
  }

  async set(c: string): Promise<void> {
    if (await this.ed.setVehicleClass({ vehicle_class: c, reason: this.reason().trim() })) this.reason.set('');
  }

  async accept(c: string): Promise<void> {
    await this.ed.setVehicleClass({ vehicle_class: c, accept_proposal: true });
  }

  async remove(): Promise<void> {
    await this.ed.setVehicleClass({ vehicle_class: null });
  }
}
