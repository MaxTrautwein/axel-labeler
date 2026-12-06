import { Injectable, computed, inject, signal } from '@angular/core';

import { Api, errorMessage, isNotFound } from './api';
import { colorize } from './colors';
import { FrameSet } from './models';
import { SettingsStore } from './settings';

/**
 * Points of `<id>/selected_frames.pcd`, the selected single frames of a vehicle in one cloud (written
 * by the transform step), for the per-axle close-ups. Each point knows its frame, so frames can be
 * switched off. Only the last loaded vehicle is kept.
 */
@Injectable({ providedIn: 'root' })
export class FramePointsStore {
  private readonly api = inject(Api);
  private readonly settings = inject(SettingsStore);

  readonly set = signal<FrameSet | null>(null);
  /** Vehicle id of `set`. */
  readonly setOf = signal<string | null>(null);
  /** Frame indices switched off. */
  readonly hidden = signal<ReadonlySet<number>>(new Set());
  readonly loading = signal(false);
  /** The vehicle has no selected_frames.pcd. */
  readonly missing = signal(false);
  readonly error = signal<string | null>(null);
  /** LUT index per point, with the colour settings of the view. */
  readonly colors = computed(() => {
    const s = this.settings.colorSpec();
    return colorize(this.set()?.points ?? null, s.colorBy, s.scale);
  });

  private id = '';
  private token = 0;

  /** Load the selected frames of vehicle `id` (nothing happens if they are the loaded ones). */
  async load(id: string): Promise<void> {
    if (id === this.id) return;
    this.id = id;
    const token = ++this.token;
    this.set.set(null);
    this.setOf.set(null);
    this.hidden.set(new Set());
    this.missing.set(false);
    this.error.set(null);
    this.loading.set(true);
    try {
      const set = await this.api.selectedFrames(id);
      if (token === this.token) {
        this.set.set(set);
        this.setOf.set(id);
      }
    } catch (err) {
      if (token !== this.token) return;
      if (isNotFound(err)) {
        this.missing.set(true);
      } else {
        this.error.set(`Loading the selected frames failed: ${errorMessage(err)}`);
        this.id = ''; // a later call may retry
      }
    } finally {
      if (token === this.token) this.loading.set(false);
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
