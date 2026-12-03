import { Component, computed, effect, inject, untracked } from '@angular/core';

import { FRAME_COLORS } from '../core/colors';
import { EditorStore } from '../core/editor';
import { FramePointsStore } from '../core/frame-points';
import { SettingsStore } from '../core/settings';
import { VehicleStore } from '../core/vehicles';
import { AxleView } from './axle-view';

/**
 * Axles (frames) tab of the aggregate: one close-up per axle, front to back, drawn from the
 * selected single frames; each frame can be switched off to check how well they line up.
 */
@Component({
  selector: 'app-axle-strip',
  imports: [AxleView],
  template: `
    <div class="bar">
      @if (fp.set(); as set) {
        @if (set.frames.length > 0) {
          <span class="muted">frames</span>
          @for (n of set.frames; track n; let k = $index) {
            <button type="button" class="btn btn-outline-secondary chip" [class.off]="fp.hidden().has(n)" (click)="chip(n, $event)"
              title="Show / hide frame {{ n }} (Shift+click: only this frame)">
              @if (colorFrames()) { <span class="dot" [style.background]="frameColor(k)"></span> }{{ n }}
            </button>
          }
          <button type="button" class="btn btn-outline-secondary chip" [disabled]="fp.hidden().size === 0" (click)="fp.showAll()">all</button>
          <label class="d-flex align-items-center gap-1 ms-2">
            <input type="checkbox" class="form-check-input m-0" [checked]="colorFrames()"
              (change)="settings.patchView({ colorFrames: $any($event.target).checked }); $any($event.target).blur()" />
            colour by frame
          </label>
          <span class="muted ms-auto">{{ set.points.count.toLocaleString('en-US') }} pts · wheel: zoom · drag: pan · click: select · double-click: fit</span>
        } @else {
          <span class="muted">This vehicle has no selected single frames.</span>
        }
      } @else if (fp.loading()) {
        <span class="muted">loading {{ fp.loading() }} frames…</span>
      } @else if (fp.error(); as err) {
        <span class="text-danger">{{ err }}</span>
        <button type="button" class="btn btn-outline-secondary chip" (click)="load()">retry</button>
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
    .bar {
      display: flex; flex-wrap: wrap; align-items: center; gap: 3px; padding: 2px 8px 4px;
      font-size: 12px; min-height: 26px;
    }
    .chip { padding: 0 6px; font: 12px var(--mono); line-height: 18px; }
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
  private readonly vehicles = inject(VehicleStore);
  readonly colorFrames = computed(() => this.settings.view().colorFrames);

  /** The open aggregate and its selected frames with a PCD (null while its frame list is not there). */
  private readonly target = computed(() => {
    const id = this.ed.id();
    if (!id || this.ed.frame() !== null || this.vehicles.framesOf() !== id) return null;
    const frames = this.vehicles.frames().filter((f) => f.selected && f.has_pcd).map((f) => f.frame_index!);
    return { id, frames };
  });

  constructor() {
    effect(() => {
      this.target();
      untracked(() => this.load());
    });
  }

  load(): void {
    const t = this.target();
    if (t) void this.fp.load(t.id, t.frames);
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
