import { Injectable, computed, inject, signal } from '@angular/core';

import { Api, errorMessage } from './api';
import { Activity, AppConfig, Health, TaskName } from './models';

/** How often the health (and the progress of a running task) is asked for while a task runs. */
const POLL_MS = 1000;

const TASK_TEXT: Record<TaskName, string> = {
  startup: 'Starting up',
  rescan: 'Rescanning',
  import_prelabels: 'Importing prelabels',
  import: 'Importing',
  export: 'Exporting',
};

/** `12 s`, `1 min 40 s`. */
export function formatDuration(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  const rest = s % 60;
  return `${Math.floor(s / 60)} min` + (rest ? ` ${rest} s` : '');
}

export function taskText(task: TaskName): string {
  return TASK_TEXT[task] ?? task;
}

/** What runs: `Rescanning · reading label files`. */
export function activityText(a: Activity): string {
  return [taskText(a.task), a.step].filter(Boolean).join(' · ');
}

/** How far it is: `1,200 / 5,000 · 12 s` (no count while a step has none). */
export function activityProgress(a: Activity): string {
  const n = (v: number) => v.toLocaleString('en-US');
  const count = a.total > 0 ? `${n(a.done)} / ${n(a.total)} · ` : '';
  return count + formatDuration(a.seconds);
}

@Injectable({ providedIn: 'root' })
export class AppState {
  private readonly api = inject(Api);
  readonly config = signal<AppConfig>({
    version: '',
    gt_tolerance_m: 0.1,
    max_depth_m: 0.8,
    prelabel_enabled: false,
    export_enabled: false,
  });
  readonly health = signal<Health | null>(null);
  readonly healthError = signal<string | null>(null);
  /** The keyboard shortcut sheet is open (top bar button, or ? in the workspace). */
  readonly shortcutsOpen = signal(false);
  /**
   * The long task this tab started (rescan, import, export). It holds the lock of the backend, so
   * the buttons that start another one are off until it is done.
   */
  readonly busy = signal<TaskName | null>(null);
  /** A long task runs: one of this tab, or one the backend reports (its startup, another tab's). */
  readonly running = computed(() => this.busy() !== null || !!this.health()?.activity);
  /** While a task runs: what runs and how far it is, from the polled health. */
  readonly status = computed(() => {
    const a = this.health()?.activity;
    if (a) return { text: activityText(a), progress: activityProgress(a) };
    const task = this.busy();
    return task ? { text: `${taskText(task)}…`, progress: '' } : null;
  });
  /** Only the answer to the latest health request counts (polls may overlap the final check). */
  private healthSeq = 0;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;

  async init(): Promise<void> {
    try {
      this.config.set(await this.api.config());
    } catch {
      // health check below reports the problem
    }
    await this.checkHealth();
  }

  async checkHealth(): Promise<void> {
    const seq = ++this.healthSeq;
    try {
      const health = await this.api.health();
      if (seq !== this.healthSeq) return;
      this.health.set(health);
      this.healthError.set(null);
    } catch (err) {
      if (seq !== this.healthSeq) return;
      this.health.set(null);
      this.healthError.set(errorMessage(err));
    }
    this.poll(POLL_MS);
  }

  /** Ask for the health again in `ms` while a task runs, so its progress stays current. */
  private poll(ms: number): void {
    clearTimeout(this.pollTimer);
    this.pollTimer = this.running() ? setTimeout(() => void this.checkHealth(), ms) : undefined;
  }

  /** Run a long task: `busy` meanwhile, and the health (with its progress) is polled. */
  async track<T>(task: TaskName, work: () => Promise<T>): Promise<T> {
    this.busy.set(task);
    this.poll(POLL_MS / 2);
    try {
      return await work();
    } finally {
      this.busy.set(null);
      await this.checkHealth();
    }
  }
}
