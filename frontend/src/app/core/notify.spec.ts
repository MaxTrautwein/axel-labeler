import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import { Notify } from './notify';

describe('Notify', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('closes a toast after its time, but not while paused', () => {
    const n = TestBed.inject(Notify);
    n.info('saved');
    const id = n.toasts()[0].id;
    vi.advanceTimersByTime(3000);
    n.pause(id);
    vi.advanceTimersByTime(10_000);
    expect(n.toasts().length).toBe(1);
    n.resume(id); // 1 s left, at least 1.5 s
    vi.advanceTimersByTime(1400);
    expect(n.toasts().length).toBe(1);
    vi.advanceTimersByTime(200);
    expect(n.toasts().length).toBe(0);
  });

  it('keeps the last five', () => {
    const n = TestBed.inject(Notify);
    for (let i = 0; i < 7; i++) n.error(`e${i}`);
    expect(n.toasts().map((t) => t.text)).toEqual(['e2', 'e3', 'e4', 'e5', 'e6']);
  });
});
