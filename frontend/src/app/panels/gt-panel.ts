import { Component, computed, inject } from '@angular/core';

import { AppState } from '../core/app-state';
import { EditorStore } from '../core/editor';
import { GT_WORD } from '../core/gt';
import { Icon } from '../core/icon';

@Component({
  selector: 'app-gt-panel',
  imports: [Icon],
  template: `
    <section class="panel" aria-labelledby="gt-h">
      <header class="panel-head">
        <h3 id="gt-h">Ground truth</h3>
        <span class="c-badge c-badge--{{ badge().tone }}">{{ badge().text }}</span>
      </header>
      @if (ed.doc()?.ground_truth; as gt) {
        <span class="small muted">
          {{ gt.source ?? 'Unknown source' }}{{ gt.weighing_data_id != null ? ' · record ' + gt.weighing_data_id : '' }} ·
          <span class="mono" title="Verbatim database value">axle_space {{ gt.axle_space ?? 'null' }}</span>
        </span>
        @if (ed.gtMarkShown(); as m) {
          <div class="c-alert c-alert--warning" role="status">
            <app-icon name="alert-triangle" [size]="20" />
            <div class="c-alert__body">
              <span class="c-alert__title">Marked incorrect{{ m.by === 'prelabeler' ? ' by the prelabeler' : '' }}{{ m.pending ? ' (saved with the labels)' : '' }}</span>
              @if (m.reason) { “{{ m.reason }}” }
              The axle spacing does not fit this vehicle: the gaps and the guide are for reference only.
              @if (ed.frame() !== null) { It is set on the vehicle (the aggregate). }
            </div>
          </div>
        }
        @if (ed.frame() === null && gt.axle_space != null) {
          <div class="d-flex flex-wrap align-items-center gap-3">
            @if (ed.gtMarkShown()) {
              <button type="button" class="btn btn-sm btn-outline-secondary" (click)="ed.markGt(false)"
                title="The axle spacing is right after all">Remove mark</button>
            } @else {
              <button type="button" class="btn btn-sm btn-outline-secondary" (click)="ed.markGt(true)"
                title="The weighing-station axle spacing does not describe this vehicle. Labels that follow a prelabel made with it become Not OK.">
                <app-icon name="alert-triangle" />Mark GT incorrect
              </button>
            }
          </div>
        }
        @if (ed.gt().values; as values) {
          <span>Regular axles: <b>{{ regularCount() }}</b> labeled, <b>{{ values.length }}</b> in the GT</span>
          @if (ed.gt().rows.length) {
            <table class="table table-sm">
              <thead>
                <tr><th scope="col">Gap</th><th scope="col" class="num">GT m</th><th scope="col" class="num">Labeled m</th>
                  <th scope="col" class="num">Δ cm</th><th scope="col">Status</th></tr>
              </thead>
              <tbody>
                @for (r of ed.gt().rows; track r.index) {
                  <tr>
                    <th scope="row" class="fw-normal">{{ r.index + 1 }}–{{ r.index + 2 }}</th>
                    <td class="num">{{ r.gtM?.toFixed(3) ?? '–' }}</td>
                    <td class="num">{{ r.measuredM?.toFixed(3) ?? '–' }}</td>
                    <td class="num">{{ r.deltaM !== null ? cm(r.deltaM) : '–' }}</td>
                    <td>
                      @if (r.ok === true) {
                        <span class="st good"><app-icon name="check" [size]="14" [stroke]="2.5" />OK</span>
                      } @else if (r.ok === false) {
                        <span class="st bad"><app-icon name="x" [size]="14" [stroke]="2.5" />Off</span>
                      } @else {
                        <span class="muted">–</span>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          }
          <div class="d-flex flex-wrap align-items-center gap-3">
            <button type="button" class="btn btn-sm btn-outline-secondary" (click)="ed.fillFromGt()"
              title="Move or create regular axles at the GT spacing, anchored like the guide (the selected axle, else the front-most)">
              Fill from GT
            </button>
            <label class="check" title="Moving a regular axle moves the other regular axles along at the GT spacing">
              <input type="checkbox" [checked]="ed.followGt()" (change)="ed.followGt.set(!ed.followGt())" />
              Follow GT
            </label>
            <span class="small muted">Tolerance ±{{ (app.config().gt_tolerance_m * 100).toFixed(0) }} cm</span>
          </div>
        } @else if (gt.axle_space != null) {
          <div class="c-alert c-alert--warning">
            <app-icon name="alert-triangle" [size]="20" />
            <div class="c-alert__body">axle_space can't be read: it should be centimetres separated by ';'.</div>
          </div>
        }
      } @else {
        <p class="muted">No ground truth for this vehicle (no prelabel file, or no weighing record). Labeling works without it.</p>
      }
    </section>
  `,
})
export class GtPanel {
  readonly ed = inject(EditorStore);
  readonly app = inject(AppState);
  readonly regularCount = computed(() => this.ed.axles().filter((a) => a.type === 'axle').length);
  /** "Match · 4 of 4 gaps", "Gap off", ... */
  readonly badge = computed(() => {
    const g = this.ed.gt();
    if (this.ed.gtMarkShown()) return GT_WORD.incorrect;
    const w = GT_WORD[g.state];
    const ok = g.rows.filter((r) => r.ok === true).length;
    return g.state === 'match' && g.rows.length ? { ...w, text: `${w.text} · ${ok} of ${g.rows.length} gaps` } : w;
  });

  /** Signed cm with one decimal (true minus sign). */
  cm(m: number): string {
    const v = Math.round(m * 1000) / 10;
    return (v > 0 ? '+' : '') + (v === 0 ? 0 : v).toFixed(1).replace('-', '−');
  }
}
