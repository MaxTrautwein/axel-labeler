import { Component, computed, effect, inject, output, signal, untracked } from '@angular/core';

import { Api, errorMessage } from '../core/api';
import { AppState, formatDuration } from '../core/app-state';
import { DialogShell } from '../core/dialog';
import { EditorStore } from '../core/editor';
import { Icon } from '../core/icon';
import { shortId } from '../core/keys';
import { ExportInfo, ImportReport, ImportSkipReason, REVIEW_STATUS_TEXT, ReviewStatus } from '../core/models';
import { VehicleStore } from '../core/vehicles';
import { TaskSteps } from '../task-indicator/task-steps';

/** Why an exported item was skipped, in the order they are listed. */
const REASONS: Record<ImportSkipReason, string> = {
  already_labeled: 'already reviewed or edited here (kept as it is)',
  pcd_changed: 'the PCD changed (only Bad data carries over to a new PCD)',
  missing_pcd: 'no such PCD in its day folder here',
  day_unknown: 'the export does not say its day (an old export whose PCD folder is not named YYYY-MM-DD)',
  invalid: 'the exported label file is missing or invalid',
};
/** Items listed per reason; the rest are counted. */
const SHOWN = 20;

/** Takes an earlier export over into the current labels folder (e.g. after switching to fresh folders). */
@Component({
  selector: 'app-import-dialog',
  imports: [DialogShell, Icon, TaskSteps],
  template: `
    <app-dialog id="im-dialog" labelledBy="im-title" [dismissable]="!importing()" (close)="close()">
      <div class="modal-header">
        <h2 id="im-title" class="dlg-title">Import an export</h2>
        <button type="button" class="btn btn-sm btn-outline-secondary ib ghost" [attr.aria-label]="importing() ? 'Hide' : 'Close'"
          [title]="importing() ? 'Hide: the import goes on' : ''" (click)="close()"><app-icon name="x" /></button>
      </div>
      @switch (screen()) {
        @case ('result') {
          @let r = report()!;
          <div class="modal-body">
            <div class="c-alert c-alert--success" role="status">
              <app-icon name="check" [size]="20" [stroke]="2.5" />
              <div class="c-alert__body">
                <span class="c-alert__title">{{ r.labels }} label {{ r.labels === 1 ? 'file' : 'files' }} and {{ r.reviews }} bad-data
                  {{ r.reviews === 1 ? 'review' : 'reviews' }} taken over</span>
                Label files with an unchanged PCD came over whole; on a changed PCD only Bad data came over.
              </div>
            </div>
            @if (r.skipped.length) {
              <div class="c-alert c-alert--info">
                <app-icon name="info" [size]="20" />
                <div class="c-alert__body">
                  <span class="c-alert__title">{{ r.skipped.length }} {{ r.skipped.length === 1 ? 'item' : 'items' }} skipped</span>
                  @for (g of groups(); track g.reason) {
                    <details>
                      <summary>{{ g.count }} × {{ g.text }}</summary>
                      <ul class="skipped">
                        @for (s of g.items; track $index) {
                          <li>{{ s.day ?? '' }} <code>{{ s.vehicle_id.slice(0, 8) }}</code>{{ s.frame_index === null ? '' : ' frame ' + s.frame_index }}</li>
                        }
                        @if (g.count > g.items.length) {
                          <li>and {{ g.count - g.items.length }} more</li>
                        }
                      </ul>
                    </details>
                  }
                </div>
              </div>
            }
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-sm btn-primary" data-autofocus (click)="close()">Done</button>
          </div>
        }
        @case ('progress') {
          @let a = app.activity();
          <div class="modal-body">
            @if (app.jobLost()) {
              <div class="c-alert c-alert--warning" role="status">
                <app-icon name="alert-triangle" [size]="20" />
                <div class="c-alert__body">
                  <span class="c-alert__title">Connection lost</span>
                  The import goes on on the server. This page asks again until it gets through.
                </div>
              </div>
            }
            @if (a?.task === 'import') {
              <app-task-steps [activity]="a!" />
            } @else {
              <p class="wait-line"><span class="spinner" aria-hidden="true"></span>Starting the import…</p>
            }
            <p class="small muted">Opening and saving wait until it is done. Hide lets it run on; the status at the top shows how
              far it is and its result.</p>
          </div>
          <div class="modal-footer">
            <!-- nothing cancels a running import -->
            <button type="button" class="btn btn-sm btn-outline-secondary" data-autofocus (click)="close()">Hide</button>
          </div>
        }
        @case ('failed') {
          <div class="modal-body">
            <div class="c-alert c-alert--danger" role="alert">
              <app-icon name="alert-circle" [size]="20" />
              <div class="c-alert__body"><span class="c-alert__title">Import failed</span>{{ error() ?? 'Unknown error.' }}</div>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-sm btn-outline-secondary" (click)="close()">Close</button>
            <button type="button" class="btn btn-sm btn-primary" data-autofocus (click)="retry()">Try again</button>
          </div>
        }
        @default {
          <div class="modal-body">
            <p>Takes the label files of an earlier export over into the current labels folder, for example after switching to
              fresh folders. Each item goes to its day folder (<code>YYYY-MM-DD</code>) and is matched by vehicle and frame.</p>
            <ul class="rules">
              <li>Unchanged PCD: the whole label file comes over (axles and review).</li>
              <li>Changed PCD: only <b>Bad data</b> comes over, as the review of the new labels.</li>
              <li>Nothing already reviewed or edited here is overwritten.</li>
            </ul>
            <p class="small muted mb-0">It starts with a rescan{{ lastRescan() }}. Opening and saving wait until the import is done.</p>
            <div class="field">
              <label for="im-export" class="fw-bold">Export</label>
              @if (exports(); as list) {
                @if (list.length) {
                  <select id="im-export" class="form-select form-select-sm" data-autofocus aria-describedby="im-export-hint"
                    (change)="chosen.set($any($event.target).value)">
                    @for (e of list; track e.name) {
                      <option [value]="e.name" [selected]="e.name === chosen()">{{ describe(e) }}</option>
                    }
                  </select>
                } @else {
                  <p class="muted">The export folder holds no exports. Copy an export folder into it to import it.</p>
                }
              } @else if (loadError(); as err) {
                <div class="c-alert c-alert--danger" role="alert">
                  <app-icon name="alert-circle" [size]="20" />
                  <div class="c-alert__body"><span class="c-alert__title">The exports could not be listed</span>{{ err }}</div>
                </div>
              } @else {
                <p class="muted">Loading…</p>
              }
              <span id="im-export-hint" class="small muted">Day folders here: {{ daysText() }}</span>
            </div>
            @if (ed.dirty()) {
              <div class="c-alert c-alert--info">
                <app-icon name="info" [size]="20" />
                <div class="c-alert__body">Your unsaved changes to {{ shortId(ed.id() ?? '') }} are saved first.</div>
              </div>
            }
            @if (busy()) {
              <p class="wait-line small"><span class="spinner" aria-hidden="true"></span>{{ app.view()?.title ?? 'A task runs' }}.
                Import can start once it is done.</p>
            }
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-sm btn-outline-secondary" (click)="close()">Cancel</button>
            <button type="button" class="btn btn-sm btn-primary" (click)="run()" [disabled]="busy() || !chosen()">
              <app-icon name="upload" />Import
            </button>
          </div>
        }
      }
    </app-dialog>
  `,
  styles: `
    .field { display: flex; flex-direction: column; gap: 4px; }
    /* the rules belong to the intro: 8 px instead of the body's 16 px gap; indent as the skipped lists */
    .rules { margin: -8px 0 0; padding-left: 18px; }
    .skipped { margin: 4px 0 0; padding-left: 18px; }
    /* 24 px click target */
    summary { padding: 2px 0; cursor: pointer; }
  `,
})
export class ImportDialog {
  readonly closed = output<void>();
  readonly ed = inject(EditorStore);
  readonly app = inject(AppState);
  private readonly api = inject(Api);
  private readonly vehicles = inject(VehicleStore);
  readonly shortId = shortId;
  /** The day folders of the vehicle list. */
  readonly daysText = computed(() => {
    const days = [...new Set(this.vehicles.all().map((v) => v.day))].sort();
    if (days.length === 0) return 'none';
    return days.length <= 3 ? days.join(', ') : `${days.length} (${days[0]} … ${days[days.length - 1]})`;
  });

  readonly exports = signal<ExportInfo[] | null>(null);
  readonly loadError = signal<string | null>(null);
  readonly chosen = signal('');
  /** A long task runs (this import, or another one): Import waits. */
  readonly busy = computed(() => this.app.running());
  /** ` (the last one took 1 min 40 s)`. */
  readonly lastRescan = computed(() => {
    const s = this.app.health()?.last_rescan_s;
    return s == null ? '' : ` (the last one took ${formatDuration(s)})`;
  });
  /** This tab's import job (until its outcome is acknowledged). */
  private readonly importJob = computed(() => {
    const job = this.app.job();
    return job?.kind === 'import' ? job : null;
  });
  /** This tab waits for its import (it runs in the API): the dialog is only hidden, not closed. */
  readonly importing = computed(() => this.app.busy() === 'import');
  /** What the dialog shows: the options, the progress, the report or why it failed. */
  readonly screen = computed<'options' | 'progress' | 'result' | 'failed'>(() => {
    if (this.importing()) return 'progress';
    const job = this.importJob();
    return job?.state === 'done' ? 'result' : job?.state === 'failed' ? 'failed' : 'options';
  });
  readonly report = computed(() => {
    const job = this.importJob();
    return job?.state === 'done' ? (job.result as ImportReport) : null;
  });
  readonly error = computed(() => (this.importJob()?.state === 'failed' ? this.importJob()?.error : null) ?? null);
  /** The skipped items per reason. */
  readonly groups = computed(() => {
    const skipped = this.report()?.skipped ?? [];
    return (Object.keys(REASONS) as ImportSkipReason[])
      .map((reason) => {
        const all = skipped.filter((s) => s.reason === reason);
        return { reason, text: REASONS[reason], count: all.length, items: all.slice(0, SHOWN) };
      })
      .filter((g) => g.count > 0);
  });

  constructor() {
    void this.load();
    // the dialog shows another screen (its buttons are gone): the focus goes to the new one's
    effect(() => {
      this.screen();
      untracked(() => setTimeout(() => document.querySelector<HTMLElement>('#im-dialog [data-autofocus]')?.focus()));
    });
  }

  private async load(): Promise<void> {
    try {
      const list = await this.api.exports();
      this.exports.set(list);
      this.chosen.set(list[0]?.name ?? '');
    } catch (err) {
      this.loadError.set(errorMessage(err));
    }
  }

  describe(e: ExportInfo): string {
    const statuses = e.review_status.map((s) => REVIEW_STATUS_TEXT[s as ReviewStatus] ?? s).join(', ');
    const days = e.days.length ? e.days.join(', ') : 'day unknown';
    return `${e.name} · ${days} · ${statuses} · ${e.count} ${e.count === 1 ? 'file' : 'files'}`;
  }

  async run(): Promise<void> {
    if (!(await this.ed.save())) return;
    // the list is read again when it ends (AppState), and the open item if it changed (App)
    await this.app.runJob('import', () => this.api.importExport(this.chosen()));
  }

  /** The import failed: back to its options, to try again. */
  retry(): void {
    this.app.dismissJob();
  }

  /** While the import runs, the dialog is only hidden (the chip shows the import); else its outcome has been seen. */
  close(): void {
    if (!this.importing() && this.importJob()) this.app.dismissJob();
    this.closed.emit();
  }
}
