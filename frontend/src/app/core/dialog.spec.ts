import { TestBed } from '@angular/core/testing';

import { ConfirmService } from './dialog';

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
});
