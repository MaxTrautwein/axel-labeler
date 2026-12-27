import { isConnectionLost } from './api';
import { ExportJob } from './models';

/**
 * The export a tab waits for (sessionStorage: it outlives a reload, which a phone may do to a tab
 * after a lock, but not the tab).
 */
export const EXPORT_JOB_KEY = 'axel-labler.export-job';
/** How often a running export is asked about. */
export const EXPORT_POLL_MS = 1000;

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
 * Ask `poll` until the export has ended (done or failed). A lost connection (a locked phone, a VPN
 * reconnecting) only means asking again: the export goes on in the API. `lost` tells after each ask
 * whether it got through. Any other error ends the wait (404: the API does not know the export).
 */
export async function waitForExport(
  poll: () => Promise<ExportJob>, lost: (lost: boolean) => void, ms = EXPORT_POLL_MS,
): Promise<ExportJob> {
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
