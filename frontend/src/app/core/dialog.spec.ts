import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ConfirmDialog, ConfirmService } from './dialog';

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
