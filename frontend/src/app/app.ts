import { Component, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';

import { Api } from './core/api';
import { Icon } from './core/icon';
import { itemCommands, shortId } from './core/keys';
import { AppState, formatDuration } from './core/app-state';
import { ConfirmDialog, ConfirmService, DialogShell } from './core/dialog';
import { EditorStore } from './core/editor';
import { ExportResponse, ImportReport, REVIEW_STATUSES, REVIEW_STATUS_TEXT, ReviewStatus } from './core/models';
import { ImportDialog } from './import-dialog/import-dialog';
import { PHONE_QUERY, mediaSignal } from './core/media';
import { Notify } from './core/notify';
import { SettingsStore } from './core/settings';
import { VehicleStore, filterToParams, prelabelReplaceable } from './core/vehicles';
import { viewCommands } from './core/viewer';
import { ClassGuide } from './review/class-guide';
import { TaskIndicator } from './task-indicator/task-indicator';
import { TaskSteps } from './task-indicator/task-steps';
import { ShortcutsDialog } from './workspace/shortcuts-dialog';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, Icon, DialogShell, ConfirmDialog, ShortcutsDialog, ClassGuide, ImportDialog, TaskIndicator, TaskSteps],
  host: {
    '(window:beforeunload)': 'beforeUnload($event)',
    '(document:pointerdown)': 'outsideMore($event)',
    '(document:keydown.escape)': 'escapeMore()',
  },
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  readonly app = inject(AppState);
  readonly notify = inject(Notify);
  private readonly api = inject(Api);
  private readonly vehicles = inject(VehicleStore);
  readonly ed = inject(EditorStore);
  private readonly router = inject(Router);
  private readonly confirm = inject(ConfirmService);

  /** A long task runs (the backend holds its lock): no button starts another one. */
  readonly busy = computed(() => this.app.running());
  readonly statuses = REVIEW_STATUSES;
  readonly statusText = REVIEW_STATUS_TEXT;
  /** The review statuses to export, in the order of `statuses`. */
  readonly exportStatuses = signal<ReviewStatus[]>(['ok']);
  /** This tab's export job (until its outcome is acknowledged). */
  private readonly exportJob = computed(() => {
    const job = this.app.job();
    return job?.kind === 'export' ? job : null;
  });
  /** This tab waits for its export (it runs in the API): the dialog is only hidden, not closed. */
  readonly exporting = computed(() => this.app.busy() === 'export');
  /** What the export dialog shows: the options, the progress, the result or why it failed. */
  readonly exportScreen = computed<'options' | 'progress' | 'result' | 'failed'>(() => {
    if (this.exporting()) return 'progress';
    const job = this.exportJob();
    return job?.state === 'done' ? 'result' : job?.state === 'failed' ? 'failed' : 'options';
  });
  readonly exportResult = computed(() => {
    const job = this.exportJob();
    return job?.state === 'done' ? (job.result as ExportResponse) : null;
  });
  readonly exportError = computed(() => (this.exportJob()?.state === 'failed' ? this.exportJob()?.error : null) ?? null);
  readonly shortId = shortId;
  readonly skipReason: Record<string, string> = {
    stale_pcd: 'the PCD changed since it was labeled',
    missing_pcd: 'the PCD is missing',
    invalid: 'the label file is invalid',
  };

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );
  readonly onSettings = computed(() => this.url().startsWith('/settings'));
  readonly onTable = computed(() => this.url().startsWith('/table'));
  readonly onViewer = computed(() => /^\/view(\/|\?|$)/.test(this.url()));
  /** A phone-sized screen: the top bar puts its tasks into the More menu. */
  readonly onPhoneScreen = mediaSignal(PHONE_QUERY);
  /** The phone screens (review, edit, class; the viewer on a phone): they have their own header instead of the top bar. */
  readonly onPhone = computed(() => /^\/(review|edit|class)(\/|\?|$)/.test(this.url()) || (this.onViewer() && this.onPhoneScreen()));
  /** The More menu of the top bar (phone screens) is open. */
  readonly moreOpen = signal(false);
  private readonly moreWrap = viewChild<ElementRef<HTMLElement>>('moreWrap');
  private readonly moreBtn = viewChild<ElementRef<HTMLElement>>('moreBtn');
  /** Back to the open vehicle with the current list filter (the workspace reads the filter from the URL). */
  readonly labelingLink = computed(() => {
    const id = this.ed.id();
    const frame = this.ed.frame();
    const queryParams: Record<string, string> = {};
    for (const [k, v] of Object.entries(filterToParams(this.vehicles.filter()))) if (v) queryParams[k] = v;
    const commands = id ? itemCommands(id, frame) : ['/'];
    return { commands, queryParams };
  });
  /** The viewer with the vehicle open in the labeling view and the list filter. */
  readonly viewerLink = computed(() => {
    const id = this.ed.id();
    const queryParams: Record<string, string> = {};
    for (const [k, v] of Object.entries(filterToParams(this.vehicles.filter()))) if (v) queryParams[k] = v;
    return { commands: id ? viewCommands(id, this.ed.frame()) : ['/view'], queryParams };
  });

  readonly problems = computed(() => {
    const err = this.app.healthError();
    // while a job of this tab can't be asked about, its chip says so
    if (err) return this.app.jobLost() ? [] : [`The API is not reachable: ${err}`];
    const h = this.app.health();
    if (!h) return [];
    const out: string[] = [];
    // during the startup the index is being built: nothing is counted yet
    const counted = h.activity?.task !== 'startup';
    if (!h.pcd_dir) out.push('The PCD folder is missing. Is the share mounted?');
    else if (counted && h.day_folders === 0) out.push('The PCD folder has no YYYY-MM-DD day folders. Mount the folder above them.');
    else if (counted && h.pcd_count === 0) out.push('The day folders of the PCD folder have no PCD files.');
    if (!h.labels_dir_writable) out.push('The labels folder is not writable. Check its owner (UID/GID).');
    if (h.prelabel_dir === false) out.push('The prelabel folder is missing.');
    if (h.export_dir_writable === false) out.push('The export folder is not writable. Check its owner (UID/GID).');
    return out;
  });

  constructor() {
    inject(SettingsStore); // applies the theme on every page
    void this.app.init();
    // the tab was reloaded while it waited for a job: wait on (the chip shows it)
    this.app.resumeJob();
    // an import changed label files: the open item may be one of them (the list is read again by AppState)
    let seen = '';
    effect(() => {
      const job = this.app.job();
      if (job?.kind !== 'import' || job.state !== 'done' || job.id === seen) return;
      seen = job.id;
      const r = job.result as ImportReport;
      untracked(() => {
        if (this.ed.id() !== null && r.labels + r.reviews > 0) void this.ed.reloadFromDisk();
      });
    });
    // the open export dialog shows another screen (its buttons are gone): the focus goes to the new one's
    effect(() => {
      this.exportScreen();
      if (untracked(() => this.app.exportOpen())) {
        setTimeout(() => document.querySelector<HTMLElement>('#ex-dialog [data-autofocus]')?.focus());
      }
    });
  }

  /** `The last rescan took 1 min 40 s.` (empty if none ran yet). */
  private lastRescan(): string {
    const s = this.app.health()?.last_rescan_s;
    return s == null ? '' : `The last rescan took ${formatDuration(s)}.`;
  }

  async rescan(): Promise<void> {
    const ok = await this.confirm.ask({
      title: 'Rescan the share?',
      text: `Reads the PCD, label and prelabel folders again. Opening and saving wait until it is done. ${this.lastRescan()}`,
      confirm: 'Rescan',
    });
    if (!ok) return;
    await this.app.track('rescan', () => this.vehicles.refresh(true));
  }

  async importPrelabels(): Promise<void> {
    const replace = signal(false);
    const n = this.vehicles.all().filter(prelabelReplaceable).length.toLocaleString('en-US');
    const ok = await this.confirm.ask({
      title: 'Import all prelabels?',
      text:
        'Creates a label file for every vehicle and frame that has a prelabel but no label yet. Existing label files ' +
        'stay as they are, unless you tick the box: a label file nothing was done to by hand (unreviewed, axles as ' +
        'imported, no comment, GT mark or uncertainty check) whose prelabel file changed is then made anew from it. ' +
        `It starts with a rescan, during which opening and saving wait. ${this.lastRescan()}`,
      confirm: 'Import',
      check: { label: `Also replace changed prelabels in untouched label files (${n} at the last rescan)`, value: replace },
    });
    if (!ok) return;
    // the counts and the first failures show in the task indicator
    await this.app.runJob('import_prelabels', () => this.api.importPrelabels(replace()));
  }

  async runExport(): Promise<void> {
    if (!(await this.ed.save())) return;
    await this.app.runJob('export', () => this.api.startExport(this.exportStatuses()));
  }

  /** The export failed: back to its options, to try again. */
  retryExport(): void {
    this.app.dismissJob();
  }

  toggleExportStatus(status: ReviewStatus, on: boolean): void {
    const chosen = new Set(this.exportStatuses());
    if (on) chosen.add(status);
    else chosen.delete(status);
    this.exportStatuses.set(this.statuses.filter((s) => chosen.has(s)));
  }

  beforeUnload(e: BeforeUnloadEvent): void {
    if (this.ed.dirty()) e.preventDefault();
  }

  /** Copy the export folder; without clipboard access (plain http) select it for Ctrl+C. */
  async copyPath(el: HTMLElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(el.textContent ?? '');
      this.notify.info('Path copied');
    } catch {
      getSelection()?.selectAllChildren(el);
      this.notify.info('Press Ctrl+C to copy the selected path');
    }
  }

  /** While the export runs, the dialog is only hidden (the chip shows the export); else its outcome has been seen. */
  closeExport(): void {
    this.app.exportOpen.set(false);
    if (!this.exporting() && this.exportJob()) this.app.dismissJob();
  }

  /** Close the More menu; the focus goes back to its button (so a dialog opened from the menu returns it there). */
  closeMore(): void {
    this.moreOpen.set(false);
    this.moreBtn()?.nativeElement.focus();
  }

  /** Close the More menu on a press elsewhere. */
  outsideMore(e: Event): void {
    if (this.moreOpen() && !this.moreWrap()?.nativeElement.contains(e.target as Node)) this.moreOpen.set(false);
  }

  escapeMore(): void {
    if (this.moreOpen()) this.closeMore();
  }
}
