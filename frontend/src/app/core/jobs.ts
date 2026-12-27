import { isConnectionLost } from './api';
import { Job, JobKind } from './models';

/**
 * The job a tab waits for, `{id, kind}` (sessionStorage: it outlives a reload, which a phone may do
 * to a tab after a lock, but not the tab).
 */
export const JOB_KEY = 'axel-labler.job';
/** How often a running job is asked about. */
export const JOB_POLL_MS = 1000;

export interface SavedJob {
  id: string;
  kind: JobKind;
}

const KINDS: readonly JobKind[] = ['export', 'import', 'import_prelabels'];

export function saveJob(job: SavedJob): void {
  sessionStorage.setItem(JOB_KEY, JSON.stringify({ id: job.id, kind: job.kind }));
}

/** The job this tab waited for before a reload (null: none, or not readable). */
export function savedJob(): SavedJob | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(JOB_KEY) ?? 'null') as Partial<SavedJob> | null;
    return v && typeof v.id === 'string' && KINDS.includes(v.kind as JobKind) ? { id: v.id, kind: v.kind as JobKind } : null;
  } catch {
    return null;
  }
}

export function forgetJob(): void {
  sessionStorage.removeItem(JOB_KEY);
}

/** Resolves after `ms`, or at once when the page is shown again (a phone unlocked, a tab back in front). */
export function nextPoll(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', shown);
      resolve();
    };
    const shown = () => {
      if (document.visibilityState === 'visible') done();
    };
    const timer = setTimeout(done, ms);
    document.addEventListener('visibilitychange', shown);
  });
}

/**
 * Ask `poll` until the job has ended (done or failed). A lost connection (a locked phone, a VPN
 * reconnecting) only means asking again: the job goes on in the API. `lost` tells after each ask
 * whether it got through. Any other error ends the wait (404: the API does not know the job).
 */
export async function waitForJob(poll: () => Promise<Job>, lost: (lost: boolean) => void, ms = JOB_POLL_MS): Promise<Job> {
  for (;;) {
    const job = await poll().catch((err: unknown) => {
      if (isConnectionLost(err)) return null;
      throw err;
    });
    lost(job === null);
    if (job && job.state !== 'running') return job;
    await nextPoll(ms);
  }
}
