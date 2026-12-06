import { Component, computed, effect, inject, untracked } from '@angular/core';

import { FRAME_COLORS } from '../core/colors';
import { EditorStore } from '../core/editor';
import { FramePointsStore } from '../core/frame-points';
import { SettingsStore } from '../core/settings';
import { AxleView } from './axle-view';

/**
 * Axles (frames) tab of the aggregate: one close-up per axle, front to back, drawn from
 * `selected_frames.pcd` (the selected single frames in one cloud); each frame can be switched off
 * to check how well they line up.
 */
@Component({
  selector: 'app-axle-strip',
  imports: [AxleView],
  template: `
    <div class="bar">
      @if (fp.set(); as set) {
        @if (set.frames.length > 0) {
          <span class="muted">Frames</span>
          @for (n of set.frames; track n; let k = $index) {
            <button type="button" class="btn btn-sm btn-outline-secondary chip" [class.off]="fp.hidden().has(n)" [attr.aria-pressed]="!fp.hidden().has(n)" (click)="chip(n, $event)"
              title="Show / hide frame {{ n }} (Shift+click: only this frame)">
              @if (colorFrames()) { <span class="dot" [style.background]="frameColor(k)"></span> }{{ n }}
            </button>
          }
          <button type="button" class="btn btn-sm btn-outline-secondary chip" [disabled]="fp.hidden().size === 0" (click)="fp.showAll()">Show all</button>
          <label class="check">
            <input type="checkbox" [checked]="colorFrames()"
              (change)="settings.patchView({ colorFrames: $any($event.target).checked }); $any($event.target).blur()" />
            Colour by frame
          </label>
          <span class="muted ms-auto mono">{{ set.points.count.toLocaleString('en-US') }} points</span>
        } @else {
          <span class="muted">selected_frames.pcd of this vehicle has no points.</span>
        }
      } @else if (fp.loading()) {
        <span class="muted">Loading the selected frames…</span>
      } @else if (fp.missing()) {
        <span class="muted">This vehicle has no selected_frames.pcd.</span>
      } @else if (fp.error(); as err) {
        <span class="text-danger">{{ err }}</span>
        <button type="button" class="btn btn-sm btn-outline-secondary chip" (click)="load()">Retry</button>
      }
    </div>
    <div class="strip">
      @for (a of ed.sortedAxles(); track a.key; let i = $index) {
        <app-axle-view [axle]="a" [index]="i" />
      } @empty {
        <div class="empty muted">No axles yet.</div>
      }
    </div>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
    .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 4px 12px; min-height: 36px; }
    .chip { --bs-btn-padding-y: 3px; --bs-btn-padding-x: 8px; font-family: var(--mono); font-weight: 400; }
    .bar label { margin-left: 8px; }
    .chip.off { opacity: 0.35; text-decoration: line-through; }
    .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; }
    .strip {
      flex: 1; min-height: 0; display: flex; gap: 2px; overflow-x: auto; overflow-y: hidden;
      background: var(--border);
    }
    .empty { flex: 1; display: grid; place-items: center; background: var(--canvas-bg); }
  `,
})
export class AxleStrip {
  readonly ed = inject(EditorStore);
  readonly fp = inject(FramePointsStore);
  readonly settings = inject(SettingsStore);
  readonly colorFrames = computed(() => this.settings.view().colorFrames);

  /** The open aggregate (null while a single frame is open). */
  private readonly target = computed(() => (this.ed.frame() === null ? this.ed.id() : null));

  constructor() {
    effect(() => {
      this.target();
      untracked(() => this.load());
    });
  }

  load(): void {
    const id = this.target();
    if (id) void this.fp.load(id);
  }

  frameColor(k: number): string {
    return FRAME_COLORS[k % FRAME_COLORS.length];
  }

  chip(n: number, e: MouseEvent): void {
    if (e.shiftKey) this.fp.solo(n);
    else this.fp.toggle(n);
    (e.currentTarget as HTMLElement).blur(); // keep the keyboard shortcuts working
  }
}
