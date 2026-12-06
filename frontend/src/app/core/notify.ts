import { Injectable, signal } from '@angular/core';

export interface Toast {
  id: number;
  kind: 'info' | 'error';
  text: string;
}

interface Timer {
  handle: ReturnType<typeof setTimeout> | null;
  deadline: number;
  remaining: number;
}

/** Short messages in the corner; they go away after a while (not while the pointer is on them). */
@Injectable({ providedIn: 'root' })
export class Notify {
  readonly toasts = signal<Toast[]>([]);
  private next = 1;
  private readonly timers = new Map<number, Timer>();

  info(text: string): void {
    this.push('info', text, 4000);
  }

  error(text: string): void {
    this.push('error', text, 9000);
  }

  dismiss(id: number): void {
    const t = this.timers.get(id);
    if (t?.handle) clearTimeout(t.handle);
    this.timers.delete(id);
    this.toasts.update((list) => list.filter((x) => x.id !== id));
  }

  /** Stop the countdown (pointer over the toast). */
  pause(id: number): void {
    const t = this.timers.get(id);
    if (!t || t.handle === null) return;
    clearTimeout(t.handle);
    t.handle = null;
    t.remaining = Math.max(0, t.deadline - Date.now());
  }

  /** Go on with the rest of the countdown, at least 1.5 s. */
  resume(id: number): void {
    const t = this.timers.get(id);
    if (t && t.handle === null) this.schedule(id, Math.max(t.remaining, 1500));
  }

  private push(kind: Toast['kind'], text: string, ms: number): void {
    const id = this.next++;
    const list = [...this.toasts(), { id, kind, text }];
    for (const old of list.slice(0, -5)) this.dismiss(old.id);
    this.toasts.set(list.slice(-5));
    this.schedule(id, ms);
  }

  private schedule(id: number, ms: number): void {
    this.timers.set(id, { handle: setTimeout(() => this.dismiss(id), ms), deadline: Date.now() + ms, remaining: ms });
  }
}
