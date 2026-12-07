import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';

import { AppState } from '../core/app-state';
import { MATCH_REACH_M, compareAxles } from '../core/compare';
import { ConfirmService } from '../core/dialog';
import { EditorStore } from '../core/editor';
import { GT_WORD, compareGt } from '../core/gt';
import { Icon } from '../core/icon';
import { AxleType, GtState } from '../core/models';
import { SettingsStore } from '../core/settings';
import { shortId } from '../core/keys';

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
  imports: [DatePipe, Icon],
  template: `
    @if (ed.selectedPrelabel(); as sf) {
      <section class="panel" aria-labelledby="sf-h">
        <header class="panel-head">
          <h3 id="sf-h" title="Prelabel of selected_frames.pcd, the selected single frames in one cloud (compared only, never imported)">
            <button type="button" class="disc" [attr.aria-expanded]="open()" aria-controls="sf-body" (click)="open.set(!open())">
              <app-icon [name]="open() ? 'chevron-down' : 'chevron-right'" /><span class="t">Selected-frames prelabel</span><span class="sum">{{ headline() }}</span>
            </button>
          </h3>
          <label class="check small" title="Show the selected-frames prelabel on the side view (Shift+P)">
            <input type="checkbox" [checked]="settings.view().showSelectedPrelabel"
              (change)="settings.patchView({ showSelectedPrelabel: !settings.view().showSelectedPrelabel })" />
            Overlay <kbd>Shift P</kbd>
          </label>
        </header>
        @if (open()) {
          <div id="sf-body" class="body">
            <span class="small muted">{{ sf.tool.name }} {{ sf.tool.version ?? '' }} · created {{ sf.created_at | date: 'short' }}</span>
            <div>
              @if (ed.prelabelSource() === 'selected_frames') {
                <span class="c-badge c-badge--info" title="The aggregate's prelabel is this one (switch back in the prelabel panel)">In use as the prelabel</span>
              } @else {
                <button type="button" class="btn btn-sm btn-outline-secondary" (click)="use()" [disabled]="ed.saving()"
                  title="Import this prelabel as the aggregate's prelabel and replace the axles by it (the label file records it as the prelabel)">
                  Use as the prelabel
                </button>
              }
            </div>
            <table class="table table-sm">
              <thead><tr><th scope="col">Compared</th><th scope="col" class="num">Axles</th><th scope="col">Ground truth</th></tr></thead>
              <tbody>
                @for (r of summary(); track r.name) {
                  <tr [title]="r.title">
                    <th scope="row" class="fw-normal">{{ r.name }}</th>
                    <td class="num">{{ r.axles }}</td>
                    <td><span class="c-badge c-badge--{{ gtWord[r.gt].tone }}">{{ gtWord[r.gt].text }}</span></td>
                  </tr>
                }
              </tbody>
            </table>
            <table class="table table-sm">
              <thead>
                <tr title="Selected-frames prelabel axle − the nearest label axle along y (within {{ reachCm }} cm), cm">
                  <th scope="col">Axle</th><th scope="col" class="num">y m</th><th scope="col" class="num">Δy</th>
                  <th scope="col" class="num">Δz</th><th scope="col" class="num">Δr</th>
                </tr>
              </thead>
              <tbody>
                @for (r of cmp().rows; track r.index; let i = $index) {
                  <tr [class.pick]="r.label" (click)="r.label && ed.select(r.label.key)"
                    [title]="r.label ? 'Click: select the matched label axle' : 'No label axle within ' + reachCm + ' cm'">
                    <th scope="row" class="fw-normal">{{ i + 1 }}{{ r.axle.type === 'lift_axle' ? ' lift' : '' }}</th>
                    <td class="num">{{ r.axle.y.toFixed(3) }}</td>
                    @if (r.label) {
                      @for (d of [r.dy, r.dz, r.dr]; track $index) {
                        <td class="num">
                          @if (far(d)) {
                            <span class="st warn" title="More than the GT tolerance off"><app-icon name="alert-triangle" [size]="12" />{{ cm(d) }}</span>
                          } @else {
                            {{ cm(d) }}
                          }
                        </td>
                      }
                    } @else {
                      <td colspan="3"><span class="st warn"><app-icon name="alert-triangle" [size]="12" />No match</span></td>
                    }
                  </tr>
                }
                @for (a of cmp().onlyInLabels; track a.key) {
                  <tr>
                    <th scope="row" class="fw-normal muted">–</th><td class="num">{{ a.y.toFixed(3) }}</td>
                    <td colspan="3"><span class="muted">Only in the labels</span></td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </section>
    }
  `,
  styles: `
    .body { display: flex; flex-direction: column; gap: 8px; }
    tr.pick { cursor: pointer; }
    .st { font-weight: 400; }
  `,
})
export class ComparePanel {
  readonly ed = inject(EditorStore);
  readonly settings = inject(SettingsStore);
  private readonly app = inject(AppState);
  private readonly confirm = inject(ConfirmService);
  readonly gtWord = GT_WORD;
  /** Folded by default. */
  readonly open = signal(false);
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
    const rows = [row('Labels', 'The current axles of the aggregate', this.ed.axles())];
    const source = this.ed.prelabelSource();
    if (source === 'own') rows.push(row('Prelabel', "The aggregate's imported prelabel", this.ed.prelabelAxles()));
    if (source === 'selected_frames') {
      rows.push(row('Prelabel (selected frames)', 'The imported prelabel, from selected_frames.pcd', this.ed.prelabelAxles()));
    } else {
      rows.push(row('Selected-frames prelabel', 'The prelabel of selected_frames.pcd', this.ed.selectedPrelabelAxles()));
    }
    return rows;
  });

  /** One line for the folded panel: how the selected-frames prelabel fits the ground truth. */
  readonly headline = computed(() => {
    const rows = this.summary();
    const sf = rows[rows.length - 1];
    const gt = GT_WORD[sf.gt].text;
    const text = sf.gt === 'match' ? 'GT match' : sf.gt === 'missing' || sf.gt === 'invalid' ? gt : `GT ${gt.toLowerCase()}`;
    return this.ed.prelabelSource() === 'selected_frames' ? `In use · ${text}` : text;
  });

  /** Make the selected-frames prelabel the aggregate's prelabel (replaces the axles). */
  async use(): Promise<void> {
    const n = this.ed.selectedPrelabelAxles().length;
    if (await confirmReplace(this.ed, this.confirm, 'the selected-frames prelabel', n)) void this.ed.reimport(false, 'selected_frames');
  }

  cm(m: number | null): string {
    if (m === null) return '–';
    const v = Math.round(m * 1000) / 10; // cm, 1 decimal; no sign for rounding noise
    return (v > 0 ? '+' : '') + (v === 0 ? 0 : v).toFixed(1).replace('-', '−');
  }

  /** More than the GT tolerance off. */
  far(m: number | null): boolean {
    return m !== null && Math.abs(m) > this.app.config().gt_tolerance_m;
  }
}

/**
 * Ask before replacing edited axles by a prelabel (the label file is rewritten: no undo).
 * `proposals`: the prelabel's axle count, if known.
 */
export async function confirmReplace(ed: EditorStore, confirm: ConfirmService, what: string, proposals: number | null): Promise<boolean> {
  if (ed.summary()?.label_state !== 'edited' && !ed.dirty()) return true;
  const id = shortId(ed.id() ?? '');
  const n = ed.axles().length;
  const edited = n === 1 ? `The axle of ${id} was edited by hand.` : `The ${n} axles of ${id} were edited by hand.`;
  const props = proposals === null ? '' : ` with its ${proposals} proposal${proposals === 1 ? '' : 's'}`;
  return confirm.ask({
    title: 'Replace the edited axles?',
    text: `${edited} Using ${what} rewrites the label file${props}. You can't undo this with Ctrl+Z.`,
    cancel: 'Keep my axles',
    confirm: 'Replace axles',
    danger: true,
  });
}

function axleText(axles: Axles): string {
  const lift = axles.filter((a) => a.type === 'lift_axle').length;
  return `${axles.length - lift}` + (lift > 0 ? ` + ${lift} lift` : '');
}
