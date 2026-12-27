import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ConfirmDialog, ConfirmService, DialogShell } from './dialog';

@Component({
  imports: [DialogShell],
  template: `<app-dialog labelledBy="t" [dismissable]="dismissable()" (close)="closed = closed + 1"><h2 id="t">T</h2></app-dialog>`,
})
class Host {
  readonly dismissable = signal(true);
  closed = 0;
}

describe('DialogShell', () => {
  function setup(dismissable: boolean) {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.dismissable.set(dismissable);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLElement>('.modal')!.click(); // the backdrop
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    el.querySelector<HTMLElement>('.modal-content')!.click(); // inside: never
    return fixture.componentInstance.closed;
  }

  it('closes on the backdrop and Escape', () => expect(setup(true)).toBe(2));

  it('stays open while not dismissable', () => expect(setup(false)).toBe(0));
});

describe('ConfirmService', () => {
  it('resolves with the answer and closes', async () => {
    const svc = TestBed.inject(ConfirmService);
    const p = svc.ask({ title: 'Replace?', text: '', confirm: 'Replace' });
    expect(svc.current()?.title).toBe('Replace?');
    svc.answer(true);
    expect(await p).toBe(true);
    expect(svc.current()).toBeNull();
  });

  it('answers an open question with no when a new one comes', async () => {
    const svc = TestBed.inject(ConfirmService);
    const first = svc.ask({ title: 'A', text: '', confirm: 'Go' });
    const second = svc.ask({ title: 'B', text: '', confirm: 'Go' });
    expect(await first).toBe(false);
    svc.answer(true);
    expect(await second).toBe(true);
  });

  it('shows the checkbox and sets its signal', async () => {
    const fixture = TestBed.createComponent(ConfirmDialog);
    const svc = TestBed.inject(ConfirmService);
    const value = signal(false);
    const p = svc.ask({ title: 'Import?', text: '', confirm: 'Import', check: { label: 'Also replace', value } });
    fixture.detectChanges();
    const box = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[type=checkbox]')!;
    expect(box.parentElement?.textContent).toContain('Also replace');
    expect(box.checked).toBe(false);
    box.click();
    expect(value()).toBe(true);
    svc.answer(true);
    expect(await p).toBe(true);
  });
});
