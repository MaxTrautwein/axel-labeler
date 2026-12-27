import { HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { defer, finalize } from 'rxjs';

import { AppState, SLOW_REQUEST_MS } from './app-state';

/**
 * A request that takes long may wait for a task this tab knows nothing of (another tab's rescan,
 * the server's startup): the health is asked for, so the task indicator shows it. Idle tabs do not
 * poll the health (each check costs round trips on the share).
 */
export const slowRequestInterceptor: HttpInterceptorFn = (req, next) => {
  if (req.url.startsWith('/api/health') || req.url.startsWith('/api/jobs/')) return next(req);
  const app = inject(AppState);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return defer(() => {
    timer = setTimeout(() => app.noticeSlowRequest(), SLOW_REQUEST_MS);
    return next(req);
  }).pipe(finalize(() => clearTimeout(timer)));
};
