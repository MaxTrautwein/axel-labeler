import { Component, input, output } from '@angular/core';

/**
 * The frames of a selected-frames cloud as chips: a click shows or hides a frame, Shift+click shows
 * only that one. Stateless: the owner keeps the hidden frames. The host is `display: contents`, so
 * the chips flow in the owner's flex row.
 */
@Component({
  selector: 'app-frame-chips',
  template: `
    <span class="muted">Frames</span>
    @for (n of frames(); track n; let k = $index) {
      @let off = hidden().has(n);
      <button type="button" class="btn btn-sm btn-outline-secondary chip" [class.off]="off" [attr.aria-pressed]="!off"
        (click)="chip(n, $event)" title="Show / hide frame {{ n }} (Shift+click: only this frame)">
        @if (colors(); as c) { <span class="dot" [style.background]="c[k % c.length]"></span> }{{ n }}
      </button>
    }
    <button type="button" class="btn btn-sm btn-outline-secondary chip" [disabled]="hidden().size === 0" (click)="showAll.emit()">Show all</button>
  `,
  styles: `
    :host { display: contents; }
    .chip { --bs-btn-padding-y: 3px; --bs-btn-padding-x: 8px; font-family: var(--mono); font-weight: 400; }
    .chip.off { opacity: 0.35; text-decoration: line-through; }
    .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; }
  `,
})
export class FrameChips {
  readonly frames = input.required<readonly number[]>();
  readonly hidden = input.required<ReadonlySet<number>>();
  /** Frame colours (by position in `frames`, cycled): a dot on each chip; null: none. */
  readonly colors = input<readonly string[] | null>(null);
  readonly toggle = output<number>();
  readonly solo = output<number>();
  readonly showAll = output<void>();

  chip(n: number, e: MouseEvent): void {
    if (e.shiftKey) this.solo.emit(n);
    else this.toggle.emit(n);
    // a pointer click keeps the keyboard shortcuts working; a keyboard user keeps the focus
    if (e.detail > 0) (e.currentTarget as HTMLElement).blur();
  }
}
