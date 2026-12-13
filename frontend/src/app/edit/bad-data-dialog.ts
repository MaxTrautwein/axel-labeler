import { Component, input, output, signal } from '@angular/core';

import { DialogShell } from '../core/dialog';
import { Icon } from '../core/icon';

/**
 * Mark the open vehicle Bad data with a comment: a tap on a reason used before saves at once, a
 * typed one saves with Enter or the button. A reason is always given.
 */
@Component({
  selector: 'app-bad-data-dialog',
  imports: [DialogShell, Icon],
  template: `
    <app-dialog labelledBy="bd-title" describedBy="bd-text" (close)="close.emit()">
      <div class="modal-body">
        <div class="head">
          <h2 id="bd-title" class="dlg-title"><app-icon name="alert-triangle" class="warn" [size]="20" [stroke]="2.5" />Mark as bad data</h2>
          <p id="bd-text" class="muted"><span class="mono">{{ vehicle() }}</span> · The input data is bad, not the labels.</p>
        </div>
        @if (reasons().length) {
          <div class="reasons" role="group" aria-labelledby="bd-used">
            <span id="bd-used" class="muted">Reasons used before</span>
            <div class="chips">
              @for (r of reasons(); track r) {
                <button type="button" class="chip" [title]="'Save as bad data: ' + r" (click)="save.emit(r)"><span class="clip">{{ r }}</span></button>
              }
            </div>
          </div>
        }
        <div class="field">
          <label for="bd-comment">Comment</label>
          <input #comment id="bd-comment" class="form-control" type="text" maxlength="200" autocomplete="off" enterkeyhint="done"
            [attr.data-autofocus]="reasons().length ? null : ''"
            [placeholder]="reasons().length ? 'Pick a reason or type one' : 'What is wrong with the data?'"
            [value]="text()" (input)="text.set(comment.value)" (keydown.enter)="submit($event)" />
        </div>
        @if (edited()) { <p class="muted">Your axle changes are saved with it.</p> }
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-outline-secondary" (click)="close.emit()">Cancel</button>
        <button type="button" class="btn btn-primary" [disabled]="!text().trim()" (click)="submit()">Save as bad data</button>
      </div>
    </app-dialog>
  `,
  styles: `
    .head { display: flex; flex-direction: column; gap: 4px; }
    .dlg-title { display: flex; align-items: center; gap: 8px; }
    .reasons, .field { display: flex; flex-direction: column; gap: 6px; }
    .reasons > span { font-size: 14px; line-height: 20px; }
    .field label { font-weight: 600; }
    .chips { display: flex; flex-wrap: wrap; gap: 4px 6px; }
    .chip {
      display: inline-flex; align-items: center; max-width: 100%; min-height: 40px; padding: 0 14px; border-radius: 999px;
      border: 1px solid var(--border-strong); background: var(--bg-raised); color: var(--fg);
    }
    .chip:hover { background: var(--bg-hover); }
    .clip { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .form-control { min-height: 40px; font-size: 16px; }
    .btn { min-height: 40px; }
    @media (max-width: 576px) {
      .modal-body { padding: 16px; }
      .modal-footer { padding: 12px 16px; }
    }
    /* a phone on its side: little height */
    @media (orientation: landscape) and (max-height: 500px) {
      .modal-body { padding: 12px 16px; gap: 12px; }
      .modal-footer { padding: 8px 16px; }
      .chip, .form-control, .btn { min-height: 36px; }
    }
  `,
})
export class BadDataDialog {
  /** The open vehicle, as shown (short id). */
  readonly vehicle = input.required<string>();
  readonly reasons = input<readonly string[]>([]);
  /** The axles were edited: they are saved with it. */
  readonly edited = input(false);
  readonly save = output<string>();
  readonly close = output<void>();
  readonly text = signal('');

  submit(e?: Event): void {
    if ((e as KeyboardEvent | undefined)?.isComposing) return;
    e?.preventDefault();
    const t = this.text().trim();
    if (t) this.save.emit(t);
  }
}
