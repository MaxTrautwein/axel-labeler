import { HttpErrorResponse } from '@angular/common/http';
import { TimeoutError } from 'rxjs';
import { vi } from 'vitest';

import { nextPoll, waitForExport } from './export-job';
import { ExportJob } from './models';

const job = (state: ExportJob['state']): ExportJob => ({ id: 'j1', state, result: null, error: null });

/** A poll that answers with `answers` in turn (anything but a job is thrown; HttpErrorResponse is no Error). */
function polls(answers: (ExportJob | HttpErrorResponse | Error)[]): () => Promise<ExportJob> {
  let i = 0;
  return () => {
    const a = answers[Math.min(i++, answers.length - 1)];
    return 'state' in a ? Promise.resolve(a) : Promise.reject(a);
  };
}

describe('waitForExport', () => {
  it('asks again after a lost connection until the export has ended', async () => {
    const lost: boolean[] = [];
    const poll = polls([
      job('running'),
      new HttpErrorResponse({ status: 0 }), // no connection
      new HttpErrorResponse({ status: 504 }), // a proxy without it
      new TimeoutError(), // no answer in time
      job('running'),
      job('done'),
    ]);
    expect((await waitForExport(poll, (l) => lost.push(l), 0)).state).toBe('done');
    expect(lost).toEqual([false, true, true, true, false, false]);
  });

  it('ends with a failed export', async () => {
    expect((await waitForExport(polls([job('failed')]), () => {}, 0)).state).toBe('failed');
  });

  it('ends on an export the API does not know', async () => {
    const poll = polls([new HttpErrorResponse({ status: 404 })]);
    await expect(waitForExport(poll, () => {}, 0)).rejects.toBeInstanceOf(HttpErrorResponse);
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
