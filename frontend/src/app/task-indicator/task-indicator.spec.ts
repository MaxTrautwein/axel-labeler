import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { vi } from 'vitest';

import { AppState } from '../core/app-state';
import { Activity, ExportResponse, ImportResult, Job } from '../core/models';
import { TaskView, taskView } from '../core/task-view';
import { TaskIndicator } from './task-indicator';

const activity = (a: Partial<Activity>): Activity => ({
  task: 'export', step: 'copying label files', done: 1200, total: 5000, seconds: 72,
  steps: ['listing PCD folders', 'copying label files', 'writing the manifest'], step_index: 1, eta_s: 180, ...a,
});

/** The parts of AppState the indicator reads. */
function fakeApp() {
  return {
    chip: signal<TaskView | null>(null),
    startupPage: signal(false),
    job: signal<Job | null>(null),
    exportOpen: signal(false),
    importOpen: signal(false),
    dismissJob: vi.fn(),
  };
}

describe('TaskIndicator', () => {
  let app: ReturnType<typeof fakeApp>;
  let fixture: ComponentFixture<TaskIndicator>;
  let el: HTMLElement;

  function setup(view: TaskView | null, variant: 'bar' | 'header' | 'line' = 'bar') {
    app = fakeApp();
    app.chip.set(view);
    TestBed.configureTestingModule({ providers: [{ provide: AppState, useValue: app }] });
    fixture = TestBed.createComponent(TaskIndicator);
    fixture.componentRef.setInput('variant', variant);
    fixture.detectChanges();
    el = fixture.nativeElement as HTMLElement;
    document.body.appendChild(el);
  }

  afterEach(() => el?.remove());

  const chip = () => el.querySelector<HTMLButtonElement>('.task-chip');
  const pop = () => el.querySelector<HTMLElement>('.task-pop');
  const button = (text: string) => [...el.querySelectorAll<HTMLButtonElement>('.task-pop button')].find((b) => b.textContent?.trim() === text);
  function openPop() {
    chip()!.click();
    fixture.detectChanges();
  }

  it('shows nothing without a task, and while the startup page shows', () => {
    setup(null, 'header');
    expect(chip()).toBeNull();
    expect(el.classList).toContain('empty');
    app.chip.set(taskView({ activity: activity({ task: 'startup' }), busy: null, own: null, job: null, lost: false }));
    app.startupPage.set(true);
    fixture.detectChanges();
    expect(chip()).toBeNull();
  });

  it('shows the task, its step and its numbers; the header only the short word', () => {
    const running = taskView({ activity: activity({}), busy: 'export', own: 'export', job: null, lost: false });
    setup(running);
    expect(chip()!.dataset['state']).toBe('running');
    expect(chip()!.textContent).toContain('Exporting');
    expect(chip()!.querySelector('.d')!.textContent).toContain('copying label files');
    expect(chip()!.querySelector('.n')!.textContent).toBe('1,200 / 5,000 · ~3 min');
    el.remove();
    TestBed.resetTestingModule();
    setup(running, 'header');
    expect(chip()!.textContent!.trim()).toBe('Exporting');
  });

  it('opens its steps and the hidden dialog from the popover', () => {
    setup(taskView({ activity: activity({}), busy: 'export', own: 'export', job: null, lost: false }));
    openPop();
    expect(chip()!.getAttribute('aria-expanded')).toBe('true');
    const rows = [...pop()!.querySelectorAll('app-task-steps li')];
    expect(rows.map((r) => r.className)).toEqual(['passed', 'now', 'next']);
    expect(rows[1].querySelector('[role=progressbar]')!.getAttribute('aria-valuetext')).toBe('1,200 of 5,000');
    expect(pop()!.textContent).toContain('Opening and saving wait until it is done.');
    button('Show export')!.click();
    fixture.detectChanges();
    expect(app.exportOpen()).toBe(true);
    expect(pop()).toBeNull();
  });

  it('closes on Escape before the page sees it, and gives the focus back to the chip', () => {
    setup(taskView({ activity: activity({}), busy: 'export', own: 'export', job: null, lost: false }));
    const page = vi.fn();
    window.addEventListener('keydown', page);
    try {
      openPop();
      button('Show export')!.focus();
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      expect(pop()).toBeNull();
      expect(document.activeElement).toBe(chip());
      expect(page).not.toHaveBeenCalled();
      // closed: Escape is the page's again
      chip()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(page).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', page);
    }
  });

  it('closes on a press outside', () => {
    setup(taskView({ activity: activity({}), busy: 'export', own: 'export', job: null, lost: false }));
    openPop();
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    fixture.detectChanges();
    expect(pop()).toBeNull();
  });

  it('lists the outcome of a prelabel import in place of the toasts', () => {
    const result: ImportResult = {
      imported: 1234, replaced: 0, updated_left: 2,
      failed: [1, 2, 3, 4].map((i) => ({ id: `2000-01-01/veh-000${i}`, frame_index: i === 2 ? 3 : null, error: 'invalid file' })),
    };
    const job: Job = { id: 'j1', kind: 'import_prelabels', state: 'done', result, error: null };
    setup(taskView({ activity: null, busy: null, own: null, job, lost: false }));
    app.job.set(job);
    openPop();
    expect(chip()!.textContent).toContain('Prelabels imported');
    const text = pop()!.textContent!.replace(/\s+/g, ' ');
    expect(text).toContain('1,234 imported · 4 failed');
    expect(text).toContain('2 vehicles keep an older prelabel');
    expect([...pop()!.querySelectorAll('.fails li')].map((li) => li.textContent!.trim())).toEqual([
      'veh-0001: invalid file', 'veh-0002 frame 3: invalid file', 'veh-0003: invalid file', 'and 1 more',
    ]);
    expect(button('Show result')).toBeUndefined(); // it has no dialog
    button('Dismiss')!.click();
    expect(app.dismissJob).toHaveBeenCalled();
  });

  it('shows the folder of an export, and its dialog with the result', () => {
    const result = { folder: '/mnt/share/export/20000101-120000', manifest: { count: 654, skipped: [] } } as unknown as ExportResponse;
    const job: Job = { id: 'j2', kind: 'export', state: 'done', result, error: null };
    setup(taskView({ activity: null, busy: null, own: null, job, lost: false }));
    app.job.set(job);
    openPop();
    expect(chip()!.dataset['state']).toBe('done');
    expect(pop()!.querySelector('.path')!.textContent).toBe('/mnt/share/export/20000101-120000');
    button('Show result')!.click();
    expect(app.exportOpen()).toBe(true);
    expect(app.dismissJob).not.toHaveBeenCalled(); // closing the dialog acknowledges it
  });

  it('offers to try a failed import again', () => {
    const job: Job = { id: 'j3', kind: 'import', state: 'failed', result: null, error: 'The share is not mounted.' };
    setup(taskView({ activity: null, busy: null, own: null, job, lost: false }));
    openPop();
    expect(pop()!.textContent).toContain('The share is not mounted.');
    button('Try again…')!.click();
    expect(app.dismissJob).toHaveBeenCalled();
    expect(app.importOpen()).toBe(true);
  });
});
