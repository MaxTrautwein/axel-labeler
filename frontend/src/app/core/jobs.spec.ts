import { HttpErrorResponse } from '@angular/common/http';
import { TimeoutError } from 'rxjs';
import { vi } from 'vitest';

import { JOB_KEY, forgetJob, nextPoll, saveJob, savedJob, waitForJob } from './jobs';
import { Job } from './models';

const job = (state: Job['state']): Job => ({ id: 'j1', kind: 'export', state, result: null, error: null });

/** A poll that answers with `answers` in turn (anything but a job is thrown; HttpErrorResponse is no Error). */
function polls(answers: (Job | HttpErrorResponse | Error)[]): () => Promise<Job> {
  let i = 0;
  return () => {
    const a = answers[Math.min(i++, answers.length - 1)];
    return 'state' in a ? Promise.resolve(a) : Promise.reject(a);
  };
}

describe('waitForJob', () => {
  it('asks again after a lost connection until the job has ended', async () => {
    const lost: boolean[] = [];
    const poll = polls([
      job('running'),
      new HttpErrorResponse({ status: 0 }), // no connection
      new HttpErrorResponse({ status: 504 }), // a proxy without it
      new TimeoutError(), // no answer in time
      job('running'),
      job('done'),
    ]);
    expect((await waitForJob(poll, (l) => lost.push(l), 0)).state).toBe('done');
    expect(lost).toEqual([false, true, true, true, false, false]);
  });

  it('ends with a failed job', async () => {
    expect((await waitForJob(polls([job('failed')]), () => {}, 0)).state).toBe('failed');
  });

  it('ends on a job the API does not know', async () => {
    const poll = polls([new HttpErrorResponse({ status: 404 })]);
    await expect(waitForJob(poll, () => {}, 0)).rejects.toBeInstanceOf(HttpErrorResponse);
  });
});

describe('saved job', () => {
  afterEach(() => sessionStorage.clear());

  it('outlives a reload, and is forgotten', () => {
    saveJob({ id: 'j1', kind: 'import' });
    expect(savedJob()).toEqual({ id: 'j1', kind: 'import' });
    forgetJob();
    expect(savedJob()).toBeNull();
  });

  it('is null when it cannot be read', () => {
    for (const bad of ['j1', '{"id": "j1", "kind": "rescan"}', '{"kind": "export"}']) {
      sessionStorage.setItem(JOB_KEY, bad);
      expect(savedJob()).toBeNull();
    }
  });
});

describe('nextPoll', () => {
  afterEach(() => vi.useRealTimers());

  it('waits, or ends at once when the page is shown again', async () => {
    vi.useFakeTimers();
    let ended = false;
    void nextPoll(60_000).then(() => (ended = true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(ended).toBe(false);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(ended).toBe(true);
  });

  it('ends after its time', async () => {
    vi.useFakeTimers();
    let ended = false;
    void nextPoll(1000).then(() => (ended = true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(ended).toBe(true);
  });
});
