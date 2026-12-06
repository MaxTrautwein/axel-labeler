import { DatePipe } from '@angular/common';
import { Component, computed, inject } from '@angular/core';

import { AppState } from '../core/app-state';
import { MATCH_REACH_M, compareAxles } from '../core/compare';
import { EditorStore } from '../core/editor';
import { compareGt } from '../core/gt';
import { AxleType, GtState } from '../core/models';
import { SettingsStore } from '../core/settings';

const GT_TEXT: Record<GtState, string> = {
  missing: 'no GT',
  invalid: 'invalid',
  count_mismatch: 'count ≠',
  gap_mismatch: 'gap ≠',
  match: 'match',
};

type Axles = readonly { type: AxleType; y: number }[];

interface SummaryRow {
  name: string;
  title: string;
  axles: string;
  gt: GtState;
}

/**
 * The prelabel of selected_frames.pcd (aggregate only), compared with the aggregate's labels and its
 * own prelabel. Read-only: it is never imported.
 */
@Component({
  selector: 'app-compare-panel',
  imports: [DatePipe],
  template: `
    @if (ed.selectedPrelabel(); as sf) {
      <section class="card card-body p-2">
        <header class="panel-head">
          <h3 title="Prelabel of selected_frames.pcd, the selected single frames in one cloud (compared only, never imported)">
            Selected-frames prelabel
          </h3>
          <label class="form-check small mb-0">
            <input type="checkbox" class="form-check-input" [checked]="settings.view().showSelectedPrelabel"
              (change)="settings.patchView({ showSelectedPrelabel: !settings.view().showSelectedPrelabel })" />
            overlay <kbd>⇧P</kbd>
          </label>
        </header>
        <div class="small muted">
          {{ sf.tool.name }} {{ sf.tool.version ?? '' }} · created {{ sf.created_at | date: 'short' }}
        </div>
        <table class="table table-sm small mb-1">
          <thead><tr><th></th><th>axles</th><th>GT</th></tr></thead>
          <tbody>
            @for (r of summary(); track r.name) {
              <tr [title]="r.title">
                <td>{{ r.name }}</td>
                <td>{{ r.axles }}</td>
                <td><span class="gt-{{ r.gt }}">{{ gtText[r.gt] }}</span></td>
              </tr>
            }
          </tbody>
        </table>
        <table class="table table-sm small mb-0 axles">
          <thead>
            <tr title="SF prelabel axle − the nearest label axle along y (within {{ reachCm }} cm), cm">
              <th>SF</th><th>y m</th><th>Δy</th><th>Δz</th><th>Δr</th>
            </tr>
          </thead>
          <tbody>
            @for (r of cmp().rows; track r.index; let i = $index) {
              <tr [class.pick]="r.label" (click)="r.label && ed.select(r.label.key)"
                [title]="r.label ? 'Click: select the matched label axle' : 'No label axle within ' + reachCm + ' cm'">
                <td>{{ i + 1 }}{{ r.axle.type === 'lift_axle' ? ' L' : '' }}</td>
                <td>{{ r.axle.y.toFixed(3) }}</td>
                @if (r.label) {
                  <td><span [class.warn]="far(r.dy)">{{ cm(r.dy) }}</span></td>
                  <td><span [class.warn]="far(r.dz)">{{ cm(r.dz) }}</span></td>
                  <td><span [class.warn]="far(r.dr)">{{ cm(r.dr) }}</span></td>
                } @else {
                  <td colspan="3"><span class="warn">no match</span></td>
                }
              </tr>
            }
            @for (a of cmp().onlyInLabels; track a.key) {
              <tr>
                <td class="muted">–</td><td>{{ a.y.toFixed(3) }}</td><td colspan="3"><span class="muted">only in the labels</span></td>
              </tr>
            }
          </tbody>
        </table>
      </section>
    }
  `,
  styles: `
    .axles td, .axles th { font-family: var(--mono); text-align: right; }
    .axles td:first-child, .axles th:first-child { text-align: left; }
    .axles td[colspan] { text-align: left; }
    tr.pick { cursor: pointer; }
  `,
})
export class ComparePanel {
  readonly ed = inject(EditorStore);
  readonly settings = inject(SettingsStore);
  private readonly app = inject(AppState);
  readonly gtText = GT_TEXT;
  readonly reachCm = MATCH_REACH_M * 100;

  readonly cmp = computed(() => compareAxles(this.ed.selectedPrelabelAxles(), this.ed.axles()));

  /** Labels, the aggregate's prelabel and the SF prelabel against the aggregate's ground truth. */
  readonly summary = computed((): SummaryRow[] => {
    const axleSpace = this.ed.doc()?.ground_truth?.axle_space ?? this.ed.selectedPrelabel()?.ground_truth?.axle_space;
    const tol = this.app.config().gt_tolerance_m;
    const row = (name: string, title: string, axles: Axles): SummaryRow => ({
      name,
      title,
      axles: axleText(axles),
      gt: compareGt(axleSpace, axles.filter((a) => a.type === 'axle').map((a) => a.y), tol).state,
    });
    const rows = [row('labels', 'the current axles of the aggregate', this.ed.axles())];
    if (this.ed.doc()?.prelabel) rows.push(row('prelabel', "the aggregate's imported prelabel", this.ed.prelabelAxles()));
    rows.push(row('SF prelabel', 'the prelabel of selected_frames.pcd', this.ed.selectedPrelabelAxles()));
    return rows;
  });

  cm(m: number | null): string {
    if (m === null) return '–';
    const v = m * 100;
    return (v > 0 ? '+' : '') + v.toFixed(1);
  }

  /** More than the GT tolerance off. */
  far(m: number | null): boolean {
    return m !== null && Math.abs(m) > this.app.config().gt_tolerance_m;
  }
}

function axleText(axles: Axles): string {
  const lift = axles.filter((a) => a.type === 'lift_axle').length;
  return `${axles.length - lift}` + (lift > 0 ? ` + ${lift} lift` : '');
}
