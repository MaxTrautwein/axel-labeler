import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import { Api } from './api';
import { AppState, activityProgress, activitySteps, activityText, formatDuration, formatEta } from './app-state';
import { Activity, Health } from './models';

/** A step of a task without a plan of steps. */
const act = (a: Pick<Activity, 'task' | 'step' | 'done' | 'total' | 'seconds'>): Activity => ({
  ...a, steps: [], step_index: null, eta_s: null,
});

const health = (activity: Activity | null): Health => ({
  ok: true, version: '', pcd_dir: true, day_folders: 1, pcd_count: 1, labels_dir_writable: true, prelabel_dir: null,
  export_dir_writable: null, activity, last_rescan_s: 1.5,
});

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

  it('says what runs and how far it is', () => {
    const a = act({ task: 'rescan', step: 'reading label files', done: 1200, total: 5000, seconds: 12 });
    expect(activityText(a)).toBe('Rescanning · reading label files');
    expect(activityProgress(a)).toBe('1,200 / 5,000 · 12 s');
    expect(activityProgress({ ...a, total: 0 })).toBe('12 s');
    expect(activitySteps(a)).toBe('');
  });

  it('numbers the step, tells the time left and lists the steps', () => {
    const a: Activity = {
      task: 'import_prelabels', step: 'importing prelabels', done: 1200, total: 9000, seconds: 192,
      steps: ['listing PCD folders', 'checking label files', 'importing prelabels'], step_index: 2, eta_s: 840,
    };
    expect(activityText(a)).toBe('Importing prelabels · importing prelabels');
    expect(activityProgress(a)).toBe('step 3/3 · 1,200 / 9,000 · 3 min 12 s · ~14 min left');
    expect(activitySteps({ ...a, step_index: 1 }).split('\n')).toEqual([
      '✓ listing PCD folders',
      '▸ checking label files',
      '· importing prelabels',
      '',
      'The time left is for the running step, at its speed so far.',
    ]);
    // a step outside the plan: no number, no list
    expect(activityProgress({ ...a, step_index: null, eta_s: null })).toBe('1,200 / 9,000 · 3 min 12 s');
    expect(activitySteps({ ...a, step_index: null })).toBe('');
  });
});

describe('AppState.track', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is busy while the work runs and polls its progress', async () => {
    const running = act({ task: 'rescan', step: 'checking label files', done: 3, total: 9, seconds: 2 });
    let current: Activity | null = running;
    const api = { health: vi.fn(async () => health(current)) };
    TestBed.configureTestingModule({ providers: [{ provide: Api, useValue: api }] });
    const app = TestBed.inject(AppState);
    let finish!: () => void;
    const done = app.track('rescan', () => new Promise<void>((resolve) => (finish = resolve)));
    expect(app.busy()).toBe('rescan');
    expect(app.status()).toEqual({ text: 'Rescanning…', progress: '', steps: '' });
    await vi.advanceTimersByTimeAsync(600);
    expect(app.status()).toEqual({ text: 'Rescanning · checking label files', progress: '3 / 9 · 2 s', steps: '' });
    await vi.advanceTimersByTimeAsync(2000);
    const polls = api.health.mock.calls.length;
    expect(polls).toBeGreaterThanOrEqual(3);
    current = null;
    finish();
    await done;
    expect(app.busy()).toBeNull();
    expect(app.status()).toBeNull();
    expect(app.health()?.activity).toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.health.mock.calls.length).toBe(polls + 1); // the final check, then no more polls
  });

  it('follows a task the backend reports (its startup) until it ends', async () => {
    let current: Activity | null = act({ task: 'startup', step: 'reading prelabel files', done: 120, total: 1465, seconds: 12 });
    const api = { health: vi.fn(async () => health(current)), config: vi.fn(async () => ({})) };
    TestBed.configureTestingModule({ providers: [{ provide: Api, useValue: api }] });
    const app = TestBed.inject(AppState);
    await app.init();
    expect(app.busy()).toBeNull();
    expect(app.running()).toBe(true);
    expect(app.status()).toEqual({ text: 'Starting up · reading prelabel files', progress: '120 / 1,465 · 12 s', steps: '' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(api.health.mock.calls.length).toBe(4);
    current = null;
    await vi.advanceTimersByTimeAsync(1000);
    expect(app.running()).toBe(false);
    expect(app.status()).toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.health.mock.calls.length).toBe(5);
  });
});
