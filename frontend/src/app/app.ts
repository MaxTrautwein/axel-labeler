import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';

import { Api, errorMessage } from './core/api';
import { Icon } from './core/icon';
import { itemCommands, shortId } from './core/keys';
import { AppState } from './core/app-state';
import { ConfirmDialog, DialogShell } from './core/dialog';
import { EditorStore } from './core/editor';
import { ExportResponse, REVIEW_STATUSES, REVIEW_STATUS_TEXT, ReviewStatus } from './core/models';
import { ImportDialog } from './import-dialog/import-dialog';
import { Notify } from './core/notify';
import { SettingsStore } from './core/settings';
import { VehicleStore, filterToParams } from './core/vehicles';
import { ShortcutsDialog } from './workspace/shortcuts-dialog';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, Icon, DialogShell, ConfirmDialog, ShortcutsDialog, ImportDialog],
  host: {
    '(window:beforeunload)': 'beforeUnload($event)',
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

  readonly busy = signal(false);
  readonly exportOpen = signal(false);
  readonly importOpen = signal(false);
  readonly statuses = REVIEW_STATUSES;
  readonly statusText = REVIEW_STATUS_TEXT;
  /** The review statuses to export, in the order of `statuses`. */
  readonly exportStatuses = signal<ReviewStatus[]>(['ok']);
  readonly exportResult = signal<ExportResponse | null>(null);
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
  /** Back to the open vehicle with the current list filter (the workspace reads the filter from the URL). */
  readonly labelingLink = computed(() => {
    const id = this.ed.id();
    const frame = this.ed.frame();
    const queryParams: Record<string, string> = {};
    for (const [k, v] of Object.entries(filterToParams(this.vehicles.filter()))) if (v) queryParams[k] = v;
    const commands = id ? itemCommands(id, frame) : ['/'];
    return { commands, queryParams };
  });

  readonly problems = computed(() => {
    const err = this.app.healthError();
    if (err) return [`The API is not reachable: ${err}`];
    const h = this.app.health();
    if (!h) return [];
    const out: string[] = [];
    if (!h.pcd_dir) out.push('The PCD folder is missing. Is the share mounted?');
    else if (h.day_folders === 0) out.push('The PCD folder has no YYYY-MM-DD day folders. Mount the folder above them.');
    else if (h.pcd_count === 0) out.push('The day folders of the PCD folder have no PCD files.');
    if (!h.labels_dir_writable) out.push('The labels folder is not writable. Check its owner (UID/GID).');
    if (h.prelabel_dir === false) out.push('The prelabel folder is missing.');
    if (h.export_dir_writable === false) out.push('The export folder is not writable. Check its owner (UID/GID).');
    return out;
  });

  constructor() {
    inject(SettingsStore); // applies the theme on every page
    void this.app.init();
  }

  async rescan(): Promise<void> {
    await this.vehicles.refresh(true);
    await this.app.checkHealth();
  }

  async importPrelabels(): Promise<void> {
    this.busy.set(true);
    try {
      const r = await this.api.importPrelabels();
      this.notify.info(`Imported ${r.imported} prelabel(s)` + (r.failed.length ? `, ${r.failed.length} failed` : ''));
      for (const f of r.failed.slice(0, 3)) {
        const frame = f.frame_index === null ? '' : ` frame ${f.frame_index}`;
        this.notify.error(`${shortId(f.id)}${frame}: ${f.error}`);
      }
      await this.vehicles.refresh();
    } catch (err) {
      this.notify.error(`Import failed: ${errorMessage(err)}`);
    } finally {
      this.busy.set(false);
    }
  }

  async runExport(): Promise<void> {
    if (!(await this.ed.save())) return;
    this.busy.set(true);
    try {
      this.exportResult.set(await this.api.export(this.exportStatuses()));
      setTimeout(() => document.getElementById('ex-done')?.focus()); // the Export button is gone
    } catch (err) {
      this.notify.error(`Export failed: ${errorMessage(err)}`);
    } finally {
      this.busy.set(false);
    }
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

  closeExport(): void {
    this.exportOpen.set(false);
    this.exportResult.set(null);
  }
}
