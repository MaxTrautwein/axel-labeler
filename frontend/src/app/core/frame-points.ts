import { Injectable, computed, inject, signal } from '@angular/core';

import { Api, computeBounds, errorMessage } from './api';
import { colorize } from './colors';
import { EditorStore } from './editor';
import { Points, STRIDE } from './models';

/** The points of several single frames as one set. */
export interface FrameSet {
  /** Frame indices, in the given order. */
  frames: number[];
  points: Points;
  /** Per point: the position of its frame in `frames`. */
  frameOf: Uint16Array;
}

/** One set of all frames' points (one colour scale for all of them). */
export function combineFrames(frames: number[], clouds: Points[]): FrameSet {
  const count = clouds.reduce((n, c) => n + c.count, 0);
  const data = new Float32Array(count * STRIDE);
  const frameOf = new Uint16Array(count);
  let at = 0;
  clouds.forEach((c, k) => {
    data.set(c.data.subarray(0, c.count * STRIDE), at * STRIDE);
    frameOf.fill(k, at, at + c.count);
    at += c.count;
  });
  return { frames, points: { data, count, bounds: computeBounds(data) }, frameOf };
}

/**
 * Points of the selected single frames of a vehicle, for the per-axle close-ups. Selected frames
 * are registered to the aggregate's coordinates, so they overlay the aggregate's labels as they are.
 * Only the last loaded vehicle is kept.
 */
@Injectable({ providedIn: 'root' })
export class FramePointsStore {
  private readonly api = inject(Api);
  private readonly ed = inject(EditorStore);

  readonly set = signal<FrameSet | null>(null);
  /** Frame indices switched off. */
  readonly hidden = signal<ReadonlySet<number>>(new Set());
  /** Number of frames being loaded (0 = idle). */
  readonly loading = signal(0);
  readonly error = signal<string | null>(null);
  /** LUT index per point, with the colour settings of the editor. */
  readonly colors = computed(() => {
    const s = this.ed.colorSpec();
    return colorize(this.set()?.points ?? null, s.colorBy, s.scale);
  });

  private key = '';
  private token = 0;

  /** Load these frames of vehicle `id` (nothing happens if they are the loaded ones). */
  async load(id: string, frames: number[]): Promise<void> {
    const key = `${id}:${frames.join(',')}`;
    if (key === this.key) return;
    this.key = key;
    const token = ++this.token;
    this.set.set(null);
    this.hidden.set(new Set());
    this.error.set(null);
    this.loading.set(frames.length);
    try {
      const clouds = await Promise.all(frames.map((n) => this.api.points(id, n)));
      if (token === this.token) this.set.set(combineFrames(frames, clouds));
    } catch (err) {
      if (token !== this.token) return;
      this.error.set(`Loading the frames failed: ${errorMessage(err)}`);
      this.key = ''; // a later call may retry
    } finally {
      if (token === this.token) this.loading.set(0);
    }
  }

  toggle(frame: number): void {
    this.hidden.update((h) => {
      const next = new Set(h);
      if (!next.delete(frame)) next.add(frame);
      return next;
    });
  }

  /** Show only this frame. */
  solo(frame: number): void {
    this.hidden.set(new Set(this.set()?.frames.filter((n) => n !== frame) ?? []));
  }

  showAll(): void {
    this.hidden.set(new Set());
  }
}
