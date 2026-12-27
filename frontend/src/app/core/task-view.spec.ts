import { Activity, ExportResponse, ImportReport, ImportResult, Job } from './models';
import { activityMeta, activityNumbers, formatDuration, formatEta, jobSummary, taskView } from './task-view';

const act = (a: Partial<Activity> & Pick<Activity, 'task'>): Activity => ({
  step: 'copying label files', done: 1200, total: 5000, seconds: 72, steps: [], step_index: null, eta_s: null, ...a,
});
const job = (j: Partial<Job> & Pick<Job, 'kind' | 'state'>): Job => ({ id: 'j1', result: null, error: null, ...j });
const none = { activity: null, busy: null, own: null, job: null, lost: false };

const exported = (count: number, skipped: number): ExportResponse =>
  ({ folder: '/mnt/share/export/20000101-120000', manifest: { count, skipped: new Array(skipped).fill({}) } }) as unknown as ExportResponse;

describe('task texts', () => {
  it('formats durations', () => {
    expect(formatDuration(0.4)).toBe('0 s');
    expect(formatDuration(59.4)).toBe('59 s');
    expect(formatDuration(60)).toBe('1 min');
    expect(formatDuration(100.2)).toBe('1 min 40 s');
    expect(formatDuration(3599)).toBe('59 min 59 s');
    expect(formatDuration(3600)).toBe('1 h');
    expect(formatDuration(7530)).toBe('2 h 5 min');
  });

  it('rounds the time left to minutes', () => {
    expect(formatEta(29)).toBe('< 1 min');
    expect(formatEta(31)).toBe('~1 min');
    expect(formatEta(14 * 60 + 10)).toBe('~14 min');
    expect(formatEta(3600)).toBe('~1 h');
    expect(formatEta(2 * 3600 + 5 * 60)).toBe('~2 h 5 min');
  });

  it('gives the count, the time left, or the time so far', () => {
    const a = act({ task: 'export' });
    expect(activityNumbers(a)).toBe('1,200 / 5,000');
    expect(activityNumbers({ ...a, eta_s: 180 })).toBe('1,200 / 5,000 · ~3 min');
    expect(activityNumbers({ ...a, total: 0 })).toBe('1 min 12 s');
    expect(activityMeta(a)).toBe('1 min 12 s so far');
    expect(activityMeta({ ...a, eta_s: 180 })).toBe('1 min 12 s so far · ~3 min left in this step');
  });

  it('sums up a job that is done', () => {
    expect(jobSummary(job({ kind: 'export', state: 'done', result: exported(654, 3) }))).toBe('654 files · 3 skipped');
    expect(jobSummary(job({ kind: 'export', state: 'done', result: exported(1, 0) }))).toBe('1 file');
    const report: ImportReport = { labels: 120, reviews: 4, skipped: [] };
    expect(jobSummary(job({ kind: 'import', state: 'done', result: report }))).toBe('124 taken over');
    const counts: ImportResult = { imported: 1234, replaced: 2, updated_left: 0, failed: [{ id: 'k', frame_index: null, error: 'x' }] };
    expect(jobSummary(job({ kind: 'import_prelabels', state: 'done', result: counts }))).toBe('1,234 imported · 2 replaced · 1 failed');
    expect(jobSummary(job({ kind: 'export', state: 'failed' }))).toBe('');
  });
});

describe('taskView', () => {
  it('shows nothing while nothing runs', () => {
    expect(taskView(none)).toBeNull();
  });

  it('shows a job of this tab with its progress', () => {
    const v = taskView({ ...none, busy: 'export', own: 'export', job: job({ kind: 'export', state: 'running' }), activity: act({ task: 'export', eta_s: 180 }) })!;
    expect([v.state, v.title, v.short, v.detail, v.numbers, v.owner]).toEqual([
      'running', 'Exporting', 'Exporting', 'copying label files', '1,200 / 5,000 · ~3 min', 'export',
    ]);
    expect(v.notes).toEqual(['Opening and saving wait until it is done.']);
    expect(v.announce).toBe('Exporting: copying label files');
  });

  it('shows a job of this tab before its progress is known', () => {
    const v = taskView({ ...none, busy: 'import', own: 'import' })!;
    expect([v.state, v.title, v.detail, v.numbers, v.activity]).toEqual(['running', 'Importing', '', '', null]);
  });

  it('says when the job cannot be asked about', () => {
    const v = taskView({ ...none, busy: 'export', job: job({ kind: 'export', state: 'running' }), activity: act({ task: 'export' }), lost: true })!;
    expect([v.state, v.title, v.short, v.detail, v.numbers]).toEqual(['lost', 'Connection lost', 'Offline', 'the export goes on', '']);
    expect(v.notes[0]).toBe('The export goes on on the server. This page asks again until it gets through.');
    expect(v.activity?.step).toBe('copying label files'); // the last known progress
  });

  it('tells a task of another tab, and the startup, apart', () => {
    const other = taskView({ ...none, activity: act({ task: 'rescan', step: 'reading label files' }) })!;
    expect([other.state, other.title, other.short, other.owner]).toEqual(['elsewhere', 'Rescanning (another tab)', 'Rescanning', null]);
    expect(other.notes).toContain('Started in another tab or on another device. Its result shows there.');
    const startup = taskView({ ...none, activity: act({ task: 'startup' }) })!;
    expect([startup.state, startup.title]).toEqual(['elsewhere', 'Starting up']);
    expect(startup.notes).toContain('The server builds its index after a start.');
  });

  it('keeps a task of this tab whose request was lost as its own', () => {
    const v = taskView({ ...none, own: 'rescan', activity: act({ task: 'rescan' }) })!;
    expect([v.state, v.title]).toEqual(['running', 'Rescanning']);
  });

  it('shows the outcome until it is acknowledged, after a task that runs', () => {
    const done = job({ kind: 'export', state: 'done', result: exported(654, 0) });
    const v = taskView({ ...none, job: done })!;
    expect([v.state, v.title, v.short, v.detail, v.owner]).toEqual(['done', 'Export done', 'Export done', '654 files', 'export']);
    expect(v.announce).toBe('Export done: 654 files');
    // the export's own last progress is not a task that runs
    expect(taskView({ ...none, job: done, activity: act({ task: 'export' }) })!.state).toBe('done');
    // another tab's rescan comes first: saving waits for it
    expect(taskView({ ...none, job: done, activity: act({ task: 'rescan' }) })!.state).toBe('elsewhere');
  });

  it('shows why a job failed', () => {
    const v = taskView({ ...none, job: job({ kind: 'import_prelabels', state: 'failed', error: 'the share is gone' }) })!;
    expect([v.state, v.title, v.detail, v.owner]).toEqual(['failed', 'Prelabel import failed', 'the share is gone', null]);
  });
});
