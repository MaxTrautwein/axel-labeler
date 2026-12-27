import { Injectable, computed, inject, signal } from '@angular/core';

import { Api, errorMessage, isNotFound } from './api';
import { forgetJob, saveJob, savedJob, waitForJob } from './jobs';
import { Activity, AppConfig, Health, Job, JobKind, TaskName } from './models';
import { TaskView, taskView } from './task-view';
import { VehicleStore } from './vehicles';

export { formatDuration, formatEta, taskText } from './task-view';

/** How often the health (and the progress of a running task) is asked for while a task runs. */
const POLL_MS = 1000;
/** A job counts as lost (the chip says so) once it could not be asked about for this long. */
export const LOST_MS = 2000;
/** A request that takes this long may wait for a task of another tab: the health is checked. */
export const SLOW_REQUEST_MS = 1500;
/** Health checks for slow requests, while nothing is known to run, are at least this far apart. */
const SLOW_CHECK_GAP_MS = 5000;
/** The tasks after which the vehicle list is read again (they rescan, or change label files). */
const LIST_CHANGING: ReadonlySet<TaskName> = new Set(['startup', 'rescan', 'import_prelabels', 'import', 'export']);

@Injectable({ providedIn: 'root' })
export class AppState {
  private readonly api = inject(Api);
  private readonly vehicles = inject(VehicleStore);
  readonly config = signal<AppConfig>({
    version: '',
    gt_tolerance_m: 0.1,
    max_depth_m: 0.8,
    prelabel_enabled: false,
    export_enabled: false,
  });
  readonly health = signal<Health | null>(null);
  readonly healthError = signal<string | null>(null);
  /** The first health check has been answered (or failed): the pages may load the vehicle list. */
  readonly checked = signal(false);
  /** The keyboard shortcut sheet is open (top bar button, or ? in the workspace). */
  readonly shortcutsOpen = signal(false);
  /** The guide on choosing the vehicle class (TLS 8+1) is open (class view, class sheet, class panel). */
  readonly classGuideOpen = signal(false);
  /** The export dialog is open (Export…, or the task indicator's Show export / Show result). */
  readonly exportOpen = signal(false);
  /** The dialog that imports an export is open. */
  readonly importOpen = signal(false);
  /**
   * The long task this tab started (rescan, import, export). It holds the lock of the backend, so
   * the buttons that start another one are off until it is done.
   */
  readonly busy = signal<TaskName | null>(null);
  /**
   * The task the API reports, as last known: kept while the API can't be reached during a task of
   * this tab (the chip shows its last progress), else cleared with the health.
   */
  readonly activity = signal<Activity | null>(null);
  /** A long task runs: one of this tab, or one the backend reports (its startup, another tab's). */
  readonly running = computed(() => this.busy() !== null || !!this.health()?.activity);
  /** This tab's job (export, import, prelabel import) until it is acknowledged (Dismiss, or its dialog closed). */
  readonly job = signal<Job | null>(null);
  /** This tab's running job could not be asked about for `LOST_MS` (it goes on in the API). */
  readonly jobLost = signal(false);
  /** The task this tab started last: its progress is not another tab's, even after its request was lost. */
  private readonly own = signal<TaskName | null>(null);
  /** What the task indicator shows. */
  readonly view = computed<TaskView | null>(() =>
    taskView({ activity: this.activity(), busy: this.busy(), own: this.own(), job: this.job(), lost: this.jobLost() }),
  );
  /** The chip: the view, but not the outcome of a job whose dialog is open (the dialog shows it). */
  readonly chip = computed(() => {
    const v = this.view();
    if (!v || (v.state !== 'done' && v.state !== 'failed')) return v;
    const shown = (v.owner === 'export' && this.exportOpen()) || (v.owner === 'import' && this.importOpen());
    return shown ? null : v;
  });
  /** The API builds its index after a start and the list is not loaded: the startup page stands in for the pages. */
  readonly startupPage = computed(() => {
    const a = this.activity();
    return a?.task === 'startup' && a.seconds >= 1 && this.vehicles.all().length === 0;
  });
  /** Only the answer to the latest health request counts (polls may overlap the final check). */
  private healthSeq = 0;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private lostTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the latest health check was sent. */
  private checkedAt = 0;
  /** When a health check that saw the running task was sent (the task had not ended then). */
  private seenAt = 0;

  constructor() {
    // a phone unlocked, a tab back in front: a task may have started or ended meanwhile
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void this.checkHealth();
    });
  }

  async init(): Promise<void> {
    const config = this.api.config().then(
      (c) => this.config.set(c),
      () => undefined, // the health check reports the problem
    );
    await Promise.all([config, this.checkHealth()]);
  }

  async checkHealth(): Promise<void> {
    const seq = ++this.healthSeq;
    const sentAt = (this.checkedAt = Date.now());
    try {
      const health = await this.api.health();
      if (seq !== this.healthSeq) return;
      this.health.set(health);
      this.healthError.set(null);
      this.setActivity(health.activity, sentAt);
    } catch (err) {
      if (seq !== this.healthSeq) return;
      this.health.set(null);
      this.healthError.set(errorMessage(err));
      if (this.busy() === null) this.setActivity(null, sentAt);
    } finally {
      if (seq === this.healthSeq) this.checked.set(true);
    }
    this.poll(POLL_MS);
  }

  /**
   * A request has waited `SLOW_REQUEST_MS`: it may wait for a task this tab knows nothing of
   * (another tab's, the server's), so the health is asked for, and then polled while that runs.
   */
  noticeSlowRequest(): void {
    if (this.running() || Date.now() - this.checkedAt < SLOW_CHECK_GAP_MS) return;
    void this.checkHealth();
  }

  private setActivity(next: Activity | null, sentAt: number): void {
    const prev = this.activity();
    if (next) this.seenAt = sentAt;
    this.activity.set(next);
    if (prev && next?.task !== prev.task) this.ended(prev.task);
  }

  /**
   * The task `task` has ended. Unless this tab has read the vehicle list since (its rescan answers
   * with it), the list is read again: another tab's import, this tab's job, a rescan whose request
   * was lost. An empty list is left to the pages, which load it.
   */
  private ended(task: TaskName): void {
    if (this.own() === task && this.busy() !== task) this.own.set(null);
    if (!LIST_CHANGING.has(task) || this.vehicles.all().length === 0 || this.vehicles.loadedAt > this.seenAt) return;
    void this.vehicles.refresh();
  }

  /** Ask for the health again in `ms` while a task runs, so its progress stays current. */
  private poll(ms: number): void {
    clearTimeout(this.pollTimer);
    this.pollTimer = this.running() ? setTimeout(() => void this.checkHealth(), ms) : undefined;
  }

  /** Run a long task: `busy` meanwhile, and the health (with its progress) is polled. */
  async track<T>(task: TaskName, work: () => Promise<T>): Promise<T> {
    this.busy.set(task);
    this.own.set(task);
    this.poll(POLL_MS / 2);
    try {
      return await work();
    } finally {
      this.busy.set(null);
      await this.checkHealth();
      if (this.activity()?.task !== task && this.own() === task) this.own.set(null);
    }
  }

  /**
   * Start the job `kind` with `start` (its POST) and wait for it to end: `job` tells how it goes, and
   * keeps the outcome until it is acknowledged. The wait outlives a reload (`resumeJob`).
   */
  async runJob(kind: JobKind, start: () => Promise<Job>): Promise<void> {
    this.job.set(null);
    await this.track(kind, async () => {
      let job: Job;
      try {
        job = await start();
      } catch (err) {
        this.job.set({ id: '', kind, state: 'failed', result: null, error: errorMessage(err) });
        return;
      }
      saveJob(job);
      this.job.set(job);
      await this.waitJob(job.id, kind);
    });
  }

  /** The tab was reloaded while it waited for a job: wait on (no dialog opens; the chip shows it). */
  resumeJob(): void {
    const saved = savedJob();
    if (!saved || this.busy()) return;
    this.job.set({ id: saved.id, kind: saved.kind, state: 'running', result: null, error: null });
    void this.track(saved.kind, () => this.waitJob(saved.id, saved.kind));
  }

  /** The outcome of the job has been seen: the chip goes away. A running job stays. */
  dismissJob(): void {
    if (this.job()?.state !== 'running') this.job.set(null);
  }

  private async waitJob(id: string, kind: JobKind): Promise<void> {
    try {
      this.job.set(await waitForJob(() => this.api.job(id), (lost) => this.setLost(lost)));
    } catch (err) {
      const why = isNotFound(err)
        ? 'The API does not know it any more (did it restart?).' + (kind === 'export' ? ' A finished export is listed under Import….' : '')
        : errorMessage(err);
      this.job.set({ id, kind, state: 'failed', result: null, error: why });
    } finally {
      this.setLost(false);
      forgetJob();
    }
  }

  /** A poll of the job got through or not; the chip says "lost" only after `LOST_MS` without one. */
  private setLost(lost: boolean): void {
    if (!lost) {
      clearTimeout(this.lostTimer);
      this.lostTimer = undefined;
      this.jobLost.set(false);
    } else if (this.lostTimer === undefined && !this.jobLost()) {
      this.lostTimer = setTimeout(() => {
        this.lostTimer = undefined;
        this.jobLost.set(true);
      }, LOST_MS);
    }
  }
}
