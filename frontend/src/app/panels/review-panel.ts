import { DatePipe } from '@angular/common';
import { Component, ElementRef, effect, inject, untracked, viewChild } from '@angular/core';

import { EditorStore } from '../core/editor';
import { Icon, IconName } from '../core/icon';
import { ReviewStatus } from '../core/models';

const BUTTONS: { status: ReviewStatus; text: string; icon: IconName | null; title: string }[] = [
  { status: 'ok', text: 'OK', icon: 'check', title: 'The labels are correct (O: OK and save)' },
  { status: 'not_ok', text: 'Not OK', icon: 'x', title: 'The labels are wrong (N)' },
  { status: 'bad_data', text: 'Bad data', icon: 'alert-triangle', title: 'The input data is bad, not the labels (B)' },
  { status: 'unreviewed', text: 'Unreviewed', icon: null, title: 'Not reviewed yet' },
];

@Component({
  selector: 'app-review-panel',
  imports: [DatePipe, Icon],
  template: `
    <section class="panel" aria-labelledby="rv-h">
      <header class="panel-head">
        <h3 id="rv-h">Review</h3>
        <span class="small muted">
          @if (ed.doc()?.review?.reviewed_at; as at) { Reviewed {{ at | date: 'short' }} } @else { Not reviewed yet }
        </span>
      </header>
      <div class="rbtns" role="group" aria-label="Review status">
        @for (b of buttons; track b.status) {
          <button type="button" class="btn btn-sm btn-outline-secondary {{ b.status }}" [attr.aria-pressed]="ed.review().status === b.status"
            [title]="b.title" (click)="set(b.status)">
            @if (b.icon; as icon) { <app-icon [name]="icon" [stroke]="b.status === 'ok' || b.status === 'not_ok' ? 2.5 : 2" /> }{{ b.text }}
          </button>
        }
      </div>
      <span class="small muted">Keys: <kbd>O</kbd> OK and save · <kbd>N</kbd> Not OK · <kbd>B</kbd> Bad data</span>
      <label for="rv-comment" class="fw-bold mt-1">Comment</label>
      <textarea id="rv-comment" #comment class="form-control form-control-sm" rows="2" placeholder="What is wrong with the labels or the data?"
        [value]="ed.review().comment" (input)="ed.setComment(comment.value)" (keydown.escape)="comment.blur()"></textarea>
      <span class="small muted">Editing axles resets OK and Not OK to Unreviewed. Bad data stays.</span>
    </section>
  `,
  styles: `
    .rbtns { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; }
    .rbtns .btn { --bs-btn-padding-x: 4px; gap: 4px; }
    .ok { --bs-btn-color: var(--good); --bs-btn-hover-color: var(--good); --bs-btn-active-color: var(--good); --soft: var(--good-soft); }
    .not_ok { --bs-btn-color: var(--bad); --bs-btn-hover-color: var(--bad); --bs-btn-active-color: var(--bad); --soft: var(--bad-soft); }
    .bad_data { --bs-btn-color: var(--warn); --bs-btn-hover-color: var(--warn); --bs-btn-active-color: var(--warn); --soft: var(--warn-soft); }
    .unreviewed { --soft: var(--bg-sel); }
    .rbtns .btn[aria-pressed='true'] {
      --bs-btn-bg: var(--soft); --bs-btn-hover-bg: var(--soft); --bs-btn-border-color: currentColor; --bs-btn-hover-border-color: currentColor;
    }
    .unreviewed[aria-pressed='true'] { --bs-btn-border-color: var(--accent); --bs-btn-hover-border-color: var(--accent); }
    textarea { resize: vertical; }
  `,
})
export class ReviewPanel {
  readonly ed = inject(EditorStore);
  readonly buttons = BUTTONS;
  private readonly comment = viewChild.required<ElementRef<HTMLTextAreaElement>>('comment');

  constructor() {
    effect(() => {
      if (this.ed.focusComment() > 0) untracked(() => this.comment().nativeElement.focus());
    });
  }

  set(status: ReviewStatus): void {
    this.ed.setReviewStatus(status);
    if (status === 'not_ok' || status === 'bad_data') this.comment().nativeElement.focus();
    void this.ed.save();
  }
}
