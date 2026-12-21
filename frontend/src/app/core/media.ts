import { Signal, signal } from '@angular/core';

/** Whether a media query matches, followed live (false where the browser cannot tell). */
export function mediaSignal(query: string): Signal<boolean> {
  const media = typeof window.matchMedia === 'function' ? window.matchMedia(query) : null;
  const s = signal(media?.matches ?? false);
  media?.addEventListener('change', (e) => s.set(e.matches));
  return s.asReadonly();
}

/** A phone, upright or on its side: the screens with their own header instead of the top bar. */
export const PHONE_QUERY = '(max-width: 767px), (orientation: landscape) and (max-height: 500px)';
