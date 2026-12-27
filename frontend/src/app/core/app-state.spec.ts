import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import { Api } from './api';
import { AppState } from './app-state';
import { JOB_KEY, saveJob } from './jobs';
import { Activity, Health, ImportReport, Job, VehicleSummary } from './models';
import { VehicleStore } from './vehicles';

/** A step of a task without a plan of steps. */
const act = (a: Pick<Activity, 'task' | 'step' | 'done' | 'total' | 'seconds'>): Activity => ({
  ...a, steps: [], step_index: null, eta_s: null,
});

const health = (activity: Activity | null): Health => ({
  ok: true, version: '', pcd_dir: true, day_folders: 1, pcd_count: 1, labels_dir_writable: true, prelabel_dir: null,
  export_dir_writable: null, activity, last_rescan_s: 1.5,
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
    expect(app.view()).toMatchObject({ state: 'running', title: 'Rescanning', detail: '' });
    await vi.advanceTimersByTimeAsync(600);
    expect(app.view()).toMatchObject({ state: 'running', detail: 'checking label files', numbers: '3 / 9' });
    await vi.advanceTimersByTimeAsync(2000);
    const polls = api.health.mock.calls.length;
    expect(polls).toBeGreaterThanOrEqual(3);
    current = null;
    finish();
    await done;
    expect(app.busy()).toBeNull();
    expect(app.view()).toBeNull();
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
    expect(app.view()).toMatchObject({ state: 'elsewhere', title: 'Starting up', detail: 'reading prelabel files' });
    expect(app.startupPage()).toBe(true); // the list is not loaded yet
    await vi.advanceTimersByTimeAsync(3000);
    expect(api.health.mock.calls.length).toBe(4);
    current = null;
    await vi.advanceTimersByTimeAsync(1000);
    expect(app.running()).toBe(false);
    expect(app.view()).toBeNull();
    expect(app.startupPage()).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.health.mock.calls.length).toBe(5);
  });
});

describe('AppState jobs', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    sessionStorage.clear();
  });

  const running = (kind: Job['kind']): Job => ({ id: 'j1', kind, state: 'running', result: null, error: null });

  function setup(answers: (Job | HttpErrorResponse)[], current: () => Activity | null = () => null) {
    let i = 0;
    const api = {
      health: vi.fn(async () => health(current())),
      job: vi.fn(async () => {
        const a = answers[Math.min(i++, answers.length - 1)];
        if (a instanceof HttpErrorResponse) throw a;
        return a;
      }),
      vehicles: vi.fn(async () => [] as VehicleSummary[]),
    };
    TestBed.configureTestingModule({ providers: [{ provide: Api, useValue: api }] });
    return { app: TestBed.inject(AppState), api };
  }

  it('waits for the job, keeps its outcome until it is acknowledged', async () => {
    const result: ImportReport = { labels: 2, reviews: 0, skipped: [] };
    const { app } = setup([running('import'), { ...running('import'), state: 'done', result }]);
    const done = app.runJob('import', async () => running('import'));
    expect(app.busy()).toBe('import');
    expect(JSON.parse(sessionStorage.getItem(JOB_KEY) ?? 'null')).toBeNull(); // not started yet
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.parse(sessionStorage.getItem(JOB_KEY) ?? 'null')).toEqual({ id: 'j1', kind: 'import' });
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(app.busy()).toBeNull();
    expect(app.job()?.state).toBe('done');
    expect(app.view()).toMatchObject({ state: 'done', title: 'Import done', detail: '2 taken over' });
    expect(sessionStorage.getItem(JOB_KEY)).toBeNull();
    // the dialog shows the outcome: no chip
    app.importOpen.set(true);
    expect(app.chip()).toBeNull();
    app.dismissJob();
    expect(app.view()).toBeNull();
  });

  it('says the connection is lost only after a while, and goes on', async () => {
    const lost = new HttpErrorResponse({ status: 0 });
    const { app } = setup([running('export'), lost, lost, lost, lost, { ...running('export'), state: 'failed', error: 'disk full' }]);
    const done = app.runJob('export', async () => running('export'));
    await vi.advanceTimersByTimeAsync(1500); // the first poll got through, the second did not
    expect(app.jobLost()).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(app.jobLost()).toBe(true);
    expect(app.view()?.state).toBe('lost');
    await vi.advanceTimersByTimeAsync(5000);
    await done;
    expect(app.jobLost()).toBe(false);
    expect(app.view()).toMatchObject({ state: 'failed', title: 'Export failed', detail: 'disk full' });
  });

  it('fails a job the API does not know, or one it refuses to start', async () => {
    const { app } = setup([new HttpErrorResponse({ status: 404 })]);
    await app.runJob('export', async () => running('export'));
    expect(app.job()).toMatchObject({ state: 'failed' });
    expect(app.job()?.error).toContain('did it restart?');
    await app.runJob('import', () => Promise.reject(new HttpErrorResponse({ status: 400, error: { detail: 'no export directory' } })));
    expect(app.job()).toMatchObject({ kind: 'import', state: 'failed', error: 'no export directory' });
  });

  it('resumes the wait after a reload', async () => {
    saveJob({ id: 'j1', kind: 'export' });
    const { app, api } = setup([running('export'), { ...running('export'), state: 'done' }]);
    app.resumeJob();
    expect(app.busy()).toBe('export');
    expect(app.view()?.state).toBe('running');
    await vi.advanceTimersByTimeAsync(3000);
    expect(api.job).toHaveBeenCalled();
    expect(app.busy()).toBeNull();
    expect(app.job()?.state).toBe('done');
  });

  it('reads the vehicle list again when a task of another tab ends', async () => {
    let current: Activity | null = act({ task: 'import_prelabels', step: 'importing prelabels', done: 1, total: 9, seconds: 3 });
    const { app, api } = setup([], () => current);
    const vehicles = TestBed.inject(VehicleStore);
    vehicles.all.set([{ id: 'k' } as VehicleSummary]);
    vehicles.loadedAt = Date.now();
    await vi.advanceTimersByTimeAsync(10);
    await app.checkHealth();
    expect(app.view()?.state).toBe('elsewhere');
    current = null;
    await vi.advanceTimersByTimeAsync(1000);
    expect(app.view()).toBeNull();
    expect(api.vehicles).toHaveBeenCalledTimes(1);
  });

  it('does not read the list again after a rescan that answered with it', async () => {
    let current: Activity | null = act({ task: 'rescan', step: 'listing PCD folders', done: 0, total: 0, seconds: 1 });
    const { app, api } = setup([], () => current);
    const vehicles = TestBed.inject(VehicleStore);
    vehicles.all.set([{ id: 'k' } as VehicleSummary]);
    await app.track('rescan', async () => {
      await vi.advanceTimersByTimeAsync(600); // a poll sees the rescan
      current = null;
      await vehicles.refresh(true); // the rescan's answer
    });
    expect(api.vehicles).toHaveBeenCalledTimes(1);
  });

  it('asks for the health when a request is slow, at most every few seconds', async () => {
    const { app, api } = setup([]);
    await app.checkHealth();
    const calls = api.health.mock.calls.length;
    app.noticeSlowRequest();
    expect(api.health.mock.calls.length).toBe(calls); // just asked
    await vi.advanceTimersByTimeAsync(6000);
    app.noticeSlowRequest();
    expect(api.health.mock.calls.length).toBe(calls + 1);
  });
});
