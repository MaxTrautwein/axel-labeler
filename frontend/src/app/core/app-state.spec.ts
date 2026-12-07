import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import { Api } from './api';
import { AppState, activityProgress, activityText, formatDuration } from './app-state';
import { Activity, Health } from './models';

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
  });

  it('says what runs and how far it is', () => {
    const a: Activity = { task: 'rescan', step: 'reading label files', done: 1200, total: 5000, seconds: 12 };
    expect(activityText(a)).toBe('Rescanning · reading label files');
    expect(activityProgress(a)).toBe('1,200 / 5,000 · 12 s');
    expect(activityProgress({ ...a, total: 0 })).toBe('12 s');
  });
});

describe('AppState.track', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is busy while the work runs and polls its progress', async () => {
    const running: Activity = { task: 'rescan', step: 'checking label files', done: 3, total: 9, seconds: 2 };
    let current: Activity | null = running;
    const api = { health: vi.fn(async () => health(current)) };
    TestBed.configureTestingModule({ providers: [{ provide: Api, useValue: api }] });
    const app = TestBed.inject(AppState);
    let finish!: () => void;
    const done = app.track('rescan', () => new Promise<void>((resolve) => (finish = resolve)));
    expect(app.busy()).toBe('rescan');
    expect(app.status()).toEqual({ text: 'Rescanning…', progress: '' });
    await vi.advanceTimersByTimeAsync(600);
    expect(app.status()).toEqual({ text: 'Rescanning · checking label files', progress: '3 / 9 · 2 s' });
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
    let current: Activity | null = { task: 'startup', step: 'reading prelabel files', done: 120, total: 1465, seconds: 12 };
    const api = { health: vi.fn(async () => health(current)), config: vi.fn(async () => ({})) };
    TestBed.configureTestingModule({ providers: [{ provide: Api, useValue: api }] });
    const app = TestBed.inject(AppState);
    await app.init();
    expect(app.busy()).toBeNull();
    expect(app.running()).toBe(true);
    expect(app.status()).toEqual({ text: 'Starting up · reading prelabel files', progress: '120 / 1,465 · 12 s' });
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
