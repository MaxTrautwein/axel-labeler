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
  bulk_edit: 'Editing vehicles',
};

/** `12 s`, `1 min 40 s`, `2 h 5 min`. */
export function formatDuration(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min` + (s % 60 ? ` ${s % 60} s` : '');
  const min = Math.floor(s / 60) % 60;
  return `${Math.floor(s / 3600)} h` + (min ? ` ${min} min` : '');
}

/** A rough time left, in minutes: `< 1 min`, `~14 min`, `~2 h 5 min`. */
export function formatEta(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 1) return '< 1 min';
  return '~' + (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h` + (m % 60 ? ` ${m % 60} min` : ''));
}

export function taskText(task: TaskName): string {
  return TASK_TEXT[task] ?? task;
}

/** What runs: `Rescanning · reading label files`. */
export function activityText(a: Activity): string {
  return [taskText(a.task), a.step].filter(Boolean).join(' · ');
}

/**
 * How far it is: `step 6/10 · 1,200 / 5,000 · 12 s · ~3 min left` (the step's number if the task
 * has several, no count while a step has none). Unlike the text, it is never cut short.
 */
export function activityProgress(a: Activity): string {
  const n = (v: number) => v.toLocaleString('en-US');
  const step = a.step_index !== null && a.steps.length > 1 ? `step ${a.step_index + 1}/${a.steps.length} · ` : '';
  const count = a.total > 0 ? `${n(a.done)} / ${n(a.total)} · ` : '';
  const left = a.eta_s !== null ? ` · ${formatEta(a.eta_s)} left` : '';
  return step + count + formatDuration(a.seconds) + left;
}

/** The steps of the task, one per line (✓ passed, ▸ running, · to come), for a tooltip. */
export function activitySteps(a: Activity): string {
  const i = a.step_index;
  if (i === null || a.steps.length < 2) return '';
  const lines = a.steps.map((s, k) => `${k < i ? '✓' : k === i ? '▸' : '·'} ${s}`);
  return [...lines, '', 'The time left is for the running step, at its speed so far.'].join('\n');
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
  /** The guide on choosing the vehicle class (TLS 8+1) is open (class view, class sheet, class panel). */
  readonly classGuideOpen = signal(false);
  /**
   * The long task this tab started (rescan, import, export). It holds the lock of the backend, so
   * the buttons that start another one are off until it is done.
   */
  readonly busy = signal<TaskName | null>(null);
  /** A long task runs: one of this tab, or one the backend reports (its startup, another tab's). */
  readonly running = computed(() => this.busy() !== null || !!this.health()?.activity);
  /** While a task runs: what runs, how far it is and its steps, from the polled health. */
  readonly status = computed(() => {
    const a = this.health()?.activity;
    if (a) return { text: activityText(a), progress: activityProgress(a), steps: activitySteps(a) };
    const task = this.busy();
    return task ? { text: `${taskText(task)}…`, progress: '', steps: '' } : null;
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
