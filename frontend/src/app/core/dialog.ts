import {
  Component,
  ElementRef,
  Injectable,
  OnDestroy,
  WritableSignal,
  afterNextRender,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal dialog frame (Bootstrap modal markup, no Bootstrap JS). Focus moves into the dialog (to the
 * element marked `data-autofocus`, else the first control), Tab stays inside, Escape and a click on
 * the backdrop emit `close` (unless `dismissable` is off), and focus goes back to where it was when
 * the dialog closes.
 */
@Component({
  selector: 'app-dialog',
  host: { '(document:keydown)': 'key($event)' },
  template: `
    <div class="modal-backdrop show"></div>
    <div class="modal d-block" tabindex="-1" [attr.role]="role()" aria-modal="true" [attr.aria-labelledby]="labelledBy()"
      [attr.aria-describedby]="describedBy()" (click)="dismiss()">
      <div class="modal-dialog modal-dialog-centered modal-dialog-scrollable" [class.modal-lg]="wide()">
        <div class="modal-content" (click)="$event.stopPropagation()"><ng-content /></div>
      </div>
    </div>
  `,
})
export class DialogShell implements OnDestroy {
  readonly role = input<'dialog' | 'alertdialog'>('dialog');
  readonly labelledBy = input.required<string>();
  readonly describedBy = input<string | null>(null);
  readonly wide = input(false);
  /** Escape and a click on the backdrop close the dialog (off: only its own buttons do, e.g. while a task runs). */
  readonly dismissable = input(true);
  readonly close = output<void>();
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly previous = document.activeElement as HTMLElement | null;

  constructor() {
    afterNextRender(() => this.focusFirst());
  }

  /** Focus the `data-autofocus` element, else the first control (also after the content changed). */
  focusFirst(): void {
    const el = this.host.nativeElement;
    (el.querySelector<HTMLElement>('[data-autofocus]') ?? el.querySelector<HTMLElement>(FOCUSABLE))?.focus();
  }

  dismiss(): void {
    if (this.dismissable()) this.close.emit();
  }

  key(e: KeyboardEvent): void {
    const dialogs = document.querySelectorAll('app-dialog');
    if (dialogs[dialogs.length - 1] !== this.host.nativeElement) return; // only the topmost dialog
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.dismiss();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = [...this.host.nativeElement.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const inside = this.host.nativeElement.contains(document.activeElement);
    if (!inside || (e.shiftKey && document.activeElement === first)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  ngOnDestroy(): void {
    if (this.previous?.isConnected) this.previous.focus();
  }
}

export interface ConfirmOptions {
  title: string;
  text: string;
  /** Text of the button that goes ahead (a verb). */
  confirm: string;
  /** Text of the safe button, which has the focus. */
  cancel?: string;
  /** The action destroys something: the confirm button is red. */
  danger?: boolean;
  /** A checkbox under the text, bound to `value` (the caller reads it after a yes). */
  check?: { label: string; value: WritableSignal<boolean> };
}

/** In-app replacement for window.confirm(): `await confirm.ask({...})` is true if the user went ahead. */
@Injectable({ providedIn: 'root' })
export class ConfirmService {
  readonly current = signal<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null);

  ask(options: ConfirmOptions): Promise<boolean> {
    this.current()?.resolve(false);
    return new Promise((resolve) => this.current.set({ ...options, resolve }));
  }

  answer(ok: boolean): void {
    const c = this.current();
    this.current.set(null);
    c?.resolve(ok);
  }
}

/** Renders the question of ConfirmService; placed once in the app shell. */
@Component({
  selector: 'app-confirm-dialog',
  imports: [DialogShell],
  template: `
    @if (svc.current(); as c) {
      <app-dialog role="alertdialog" labelledBy="cf-title" describedBy="cf-text" (close)="svc.answer(false)">
        <div class="modal-body">
          <h2 id="cf-title" class="dlg-title">{{ c.title }}</h2>
          <p id="cf-text">{{ c.text }}</p>
          @if (c.check; as check) {
            <label class="check"><input type="checkbox" [checked]="check.value()" (change)="check.value.set($any($event.target).checked)" />
              {{ check.label }}</label>
          }
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-sm btn-outline-secondary" data-autofocus (click)="svc.answer(false)">{{ c.cancel ?? 'Cancel' }}</button>
          <button type="button" class="btn btn-sm" [class.btn-danger]="c.danger" [class.btn-primary]="!c.danger" (click)="svc.answer(true)">
            {{ c.confirm }}
          </button>
        </div>
      </app-dialog>
    }
  `,
})
export class ConfirmDialog {
  readonly svc = inject(ConfirmService);
}
