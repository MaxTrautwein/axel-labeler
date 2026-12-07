import { Component, DestroyRef, ElementRef, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';

import { FRAME_COLORS } from '../core/colors';
import { EditorStore } from '../core/editor';
import { FramePointsStore } from '../core/frame-points';
import { SettingsStore } from '../core/settings';
import { AxleView, CELL_MIN_PX } from './axle-view';

/** Gap between the cells and around them (CSS px). */
const GAP_PX = 4;

/**
 * Axle close-ups tab of the aggregate: one close-up per axle, drawn from `selected_frames.pcd` (the
 * selected single frames in one cloud); each frame can be switched off to check how well they line
 * up. The cells run rear to front, left to right, as the axles in the side view; when they do not
 * fit, the strip scrolls and starts at the front.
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
      @if (overflow()) {
        <span class="muted small">· Scroll for more axles (Shift+wheel)</span>
      }
    </div>
    <div class="strip" #strip>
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
    /* row-reverse: rear left, front right as in the side view; the scroll starts at the front */
    .strip {
      flex: 1; min-height: 0; display: flex; flex-direction: row-reverse; gap: ${GAP_PX}px; padding: ${GAP_PX}px;
      overflow-x: auto; overflow-y: hidden; background: var(--bg);
    }
    .empty { flex: 1; display: grid; place-items: center; background: var(--canvas-bg); }
  `,
})
export class AxleStrip {
  readonly ed = inject(EditorStore);
  readonly fp = inject(FramePointsStore);
  readonly settings = inject(SettingsStore);
  readonly colorFrames = computed(() => this.settings.view().colorFrames);
  private readonly strip = viewChild.required<ElementRef<HTMLElement>>('strip');
  /** Inner width of the strip (CSS px). */
  private readonly stripWidth = signal(0);
  /** Not every cell fits at its smallest width: the strip scrolls. */
  readonly overflow = computed(() => {
    const n = this.ed.axles().length;
    return n > 1 && n * CELL_MIN_PX + (n - 1) * GAP_PX > this.stripWidth() + 1;
  });

  /** The open aggregate (null while a single frame is open). */
  private readonly target = computed(() => (this.ed.frame() === null ? this.ed.id() : null));

  constructor() {
    effect(() => {
      this.target();
      untracked(() => this.load());
    });
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const el = this.strip().nativeElement;
      const observer = new ResizeObserver(() => this.stripWidth.set(el.clientWidth - 2 * GAP_PX));
      observer.observe(el);
      destroyRef.onDestroy(() => observer.disconnect());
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
