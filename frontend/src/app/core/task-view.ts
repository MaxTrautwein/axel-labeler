import { Activity, ExportResponse, ImportReport, ImportResult, Job, JobKind, TaskName } from './models';

/**
 * What the task indicator shows: a task of this tab (`running`, `lost` when its job can't be asked
 * about, then `done` / `failed` until acknowledged), or one of another tab or of the server itself
 * (`elsewhere`, progress only).
 */
export type TaskState = 'running' | 'elsewhere' | 'lost' | 'done' | 'failed';

export interface TaskView {
  state: TaskState;
  task: TaskName;
  /** The bold words: `Exporting`, `Export done`, `Connection lost`, `Rescanning (another tab)`. */
  title: string;
  /** The word on a phone chip: `Exporting`, `Offline`, `Export done`. */
  short: string;
  /** After the title: the step, the summary (`654 files · 3 skipped`), the error or the lost line. */
  detail: string;
  /** Running: `1,200 / 5,000 · ~3 min`, the count alone, or the elapsed time; else empty. */
  numbers: string;
  /** The progress of the task (null: none reported yet, or it has ended). */
  activity: Activity | null;
  /** Plain lines for the popover: what waits for the task, where it runs, the lost line. */
  notes: string[];
  /** `1 min 12 s so far · ~3 min left in this step` (empty: no progress). */
  meta: string;
  /** The dialog that shows its options and result (export, import), if it has one. */
  owner: 'export' | 'import' | null;
  /** For the live region: the task and step, or the outcome; never the counts. */
  announce: string;
}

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

const SHORT: Record<TaskName, string> = {
  startup: 'Starting up',
  rescan: 'Rescanning',
  import_prelabels: 'Importing',
  import: 'Importing',
  export: 'Exporting',
  bulk_edit: 'Editing',
};
const DONE: Record<JobKind, string> = { export: 'Export done', import: 'Import done', import_prelabels: 'Prelabels imported' };
const FAILED: Record<JobKind, string> = { export: 'Export failed', import: 'Import failed', import_prelabels: 'Prelabel import failed' };
const NOUN: Record<JobKind, string> = { export: 'export', import: 'import', import_prelabels: 'prelabel import' };
/** The tasks that hold the index for their whole run (the prelabel import: during its rescan). */
const LOCK_NOTE: Partial<Record<TaskName, string>> = {
  startup: 'Opening and saving wait until it is done.',
  rescan: 'Opening and saving wait until it is done.',
  export: 'Opening and saving wait until it is done.',
  import: 'Opening and saving wait until it is done.',
  import_prelabels: 'Opening and saving wait while it rescans.',
};

const n = (v: number) => v.toLocaleString('en-US');
const plural = (count: number, one: string, many: string) => `${n(count)} ${count === 1 ? one : many}`;

/** The chip's numbers: `1,200 / 5,000 · ~3 min`, `1,200 / 5,000`, or the elapsed `1 min 12 s`. */
export function activityNumbers(a: Activity): string {
  if (a.total <= 0) return formatDuration(a.seconds);
  const count = `${n(a.done)} / ${n(a.total)}`;
  return a.eta_s === null ? count : `${count} · ${formatEta(a.eta_s)}`;
}

/** `1 min 12 s so far · ~3 min left in this step` (the time left is the running step's only). */
export function activityMeta(a: Activity): string {
  const left = a.eta_s === null ? '' : ` · ${formatEta(a.eta_s)} left in this step`;
  return `${formatDuration(a.seconds)} so far${left}`;
}

/** The one-line outcome of a job that is done: `654 files · 3 skipped`, `124 taken over`, `1,234 imported`. */
export function jobSummary(job: Job): string {
  if (!job.result) return '';
  if (job.kind === 'export') {
    const m = (job.result as ExportResponse).manifest;
    return plural(m.count, 'file', 'files') + (m.skipped.length ? ` · ${n(m.skipped.length)} skipped` : '');
  }
  if (job.kind === 'import') {
    const r = job.result as ImportReport;
    return `${n(r.labels + r.reviews)} taken over` + (r.skipped.length ? ` · ${n(r.skipped.length)} skipped` : '');
  }
  const r = job.result as ImportResult;
  const parts = [`${n(r.imported)} imported`];
  if (r.replaced) parts.push(`${n(r.replaced)} replaced`);
  if (r.failed.length) parts.push(`${n(r.failed.length)} failed`);
  return parts.join(' · ');
}

export interface TaskInput {
  /** The task the API reports (the longest-running one). */
  activity: Activity | null;
  /** The long task this tab runs (its request or its job is still waited for). */
  busy: TaskName | null;
  /** The task this tab started last; its activity may outlive a request that was lost. */
  own: TaskName | null;
  /** This tab's job, until it is acknowledged. */
  job: Job | null;
  /** The job can't be asked about (for a while). */
  lost: boolean;
}

/** What the indicator shows (null: nothing runs and nothing waits to be seen). */
export function taskView({ activity, busy, own, job, lost }: TaskInput): TaskView | null {
  // a running task first: saving waits for it. An ended job's own last progress is not one.
  const a = job && job.state !== 'running' && activity?.task === job.kind ? null : activity;
  if (job && job.state === 'running') return running(job.kind, a?.task === job.kind ? a : null, lost ? 'lost' : 'running');
  if (busy) return running(busy, a?.task === busy ? a : null, 'running');
  if (a) return running(a.task, a, a.task === own ? 'running' : 'elsewhere');
  if (job) return ended(job);
  return null;
}

function running(task: TaskName, a: Activity | null, state: 'running' | 'elsewhere' | 'lost'): TaskView {
  const owner = task === 'export' || task === 'import' ? task : null;
  const notes: string[] = [];
  const lock = LOCK_NOTE[task];
  if (lock) notes.push(lock);
  let title = taskText(task);
  let short = SHORT[task];
  let detail = a?.step ?? '';
  if (state === 'elsewhere') {
    if (task === 'startup') {
      notes.push('The server builds its index after a start.');
    } else {
      title += ' (another tab)';
      notes.push('Started in another tab or on another device. Its result shows there.');
    }
  } else if (state === 'lost') {
    const noun = NOUN[task as JobKind] ?? 'task';
    title = 'Connection lost';
    short = 'Offline';
    detail = `the ${noun} goes on`;
    notes.unshift(`The ${noun} goes on on the server. This page asks again until it gets through.`);
  }
  return {
    state,
    task,
    title,
    short,
    detail,
    numbers: a && state !== 'lost' ? activityNumbers(a) : '',
    activity: a,
    notes,
    meta: a ? activityMeta(a) : '',
    owner: state === 'elsewhere' ? null : owner,
    announce: state === 'lost' ? `Connection lost: the ${NOUN[task as JobKind] ?? 'task'} goes on` : [taskText(task), a?.step].filter(Boolean).join(': '),
  };
}

function ended(job: Job): TaskView {
  const done = job.state === 'done';
  const title = done ? DONE[job.kind] : FAILED[job.kind];
  const detail = done ? jobSummary(job) : (job.error ?? 'unknown error');
  return {
    state: done ? 'done' : 'failed',
    task: job.kind,
    title,
    short: title,
    detail,
    numbers: '',
    activity: null,
    notes: [],
    meta: '',
    owner: job.kind === 'import_prelabels' ? null : job.kind,
    announce: `${title}: ${detail}`,
  };
}
