import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';

import { ConfirmService } from '../core/dialog';
import { EditorStore } from '../core/editor';
import { Icon } from '../core/icon';
import { SettingsStore } from '../core/settings';
import { confirmReplace } from './compare-panel';

@Component({
  selector: 'app-prelabel-panel',
  imports: [DatePipe, Icon],
  template: `
    <section class="panel" aria-labelledby="pl-h">
      <header class="panel-head">
        <h3 id="pl-h">
          <button type="button" class="disc" [attr.aria-expanded]="open()" aria-controls="pl-body" (click)="open.set(!open())">
            <app-icon [name]="open() ? 'chevron-down' : 'chevron-right'" /><span class="t">Prelabel</span><span class="sum">{{ summary() }}</span>
          </button>
        </h3>
        <label class="check small" title="Show the prelabel on the side view (P)">
          <input type="checkbox" [checked]="settings.view().showPrelabel"
            (change)="settings.patchView({ showPrelabel: !settings.view().showPrelabel })" />
          Overlay <kbd>P</kbd>
        </label>
      </header>
      @if (open()) {
        <div id="pl-body" class="body">
          @if (ed.doc()?.prelabel; as p) {
            @if (ed.prelabelSource() === 'selected_frames') {
              <span><span class="c-badge c-badge--info" title="Imported from the prelabel of selected_frames.pcd">From selected_frames.pcd</span></span>
            }
            <span class="small muted">
              {{ p.document.tool.name }} {{ p.document.tool.version ?? '' }} ·
              created {{ p.document.created_at | date: 'short' }} · imported {{ p.imported_at | date: 'short' }}
            </span>
            <span>
              {{ stats().proposed }} proposed · {{ stats().unchanged }} unchanged · {{ stats().edited }} edited ·
              {{ stats().removed.length }} removed · {{ stats().added }} added
            </span>
            @for (i of stats().removed; track i) {
              <span class="removed">
                <app-icon name="alert-triangle" [size]="14" /> Proposal {{ i + 1 }} at y {{ ed.prelabelAxles()[i].y.toFixed(3) }} was removed.
                <button type="button" class="btn btn-link btn-sm p-0 align-baseline" (click)="ed.restorePrelabelAxle(i)">Restore it</button>
              </span>
            }
            @if (stats().edited + stats().removed.length + stats().added > 0) {
              <div>
                <button type="button" class="btn btn-sm btn-outline-secondary" (click)="ed.revertAllToPrelabel()"
                  title="Discard all axle edits: restore removed, revert edited, drop added axles (Ctrl+Z undoes it)">
                  <app-icon name="rotate-ccw" />Reset to the prelabel
                </button>
              </div>
            }
          } @else {
            <p class="muted">No prelabel imported. The labels are made by hand.</p>
          }
          @if (ed.prelabelSource() === 'selected_frames' && ed.summary()?.has_prelabel) {
            <div>
              <button type="button" class="btn btn-sm btn-outline-secondary" (click)="useOwn()"
                title="Import the aggregate's own prelabel again and replace the axles by it">Use the aggregate prelabel</button>
            </div>
          }
          @if (offerImport()) {
            <div class="c-alert c-alert--warning">
              <app-icon name="alert-triangle" [size]="20" />
              <div class="c-alert__body">
                <span class="c-alert__title">{{ ed.doc()?.prelabel ? 'The prelabel file changed since it was imported' : 'A prelabel file is ready' }}</span>
                Import it and replace the axles, or keep the axles and only update the reference and the ground truth.
                <div class="c-alert__actions">
                  <button type="button" class="btn btn-sm btn-outline-secondary" (click)="ed.reimport(false)">Import, replace axles</button>
                  <button type="button" class="btn btn-sm btn-outline-secondary" (click)="ed.reimport(true)">Keep axles</button>
                </div>
              </div>
            </div>
          }
        </div>
      }
    </section>
  `,
  styles: `
    .body { display: flex; flex-direction: column; gap: 8px; }
    .removed { color: var(--warn); }
  `,
})
export class PrelabelPanel {
  readonly ed = inject(EditorStore);
  readonly settings = inject(SettingsStore);
  private readonly confirm = inject(ConfirmService);

  /** Folded by default; unfolds when there is a prelabel file to import. */
  readonly open = signal(false);

  constructor() {
    effect(() => {
      if (this.offerImport()) untracked(() => this.open.set(true));
    });
  }

  async useOwn(): Promise<void> {
    if (await confirmReplace(this.ed, this.confirm, "the aggregate's own prelabel", null)) void this.ed.reimport(false, 'own');
  }

  /** One line for the folded panel. */
  readonly summary = computed(() => {
    if (!this.ed.doc()?.prelabel) return this.offerImport() ? 'Ready to import' : 'None imported';
    const s = this.stats();
    const text = `${s.proposed} proposed · ${s.edited} edited · ${s.removed.length} removed`;
    return this.ed.prelabelUpdated() ? `${text} · file changed` : text;
  });

  readonly offerImport = computed(() => {
    if (this.ed.prelabelUpdated()) return true;
    return !!this.ed.summary()?.has_prelabel && !this.ed.doc()?.prelabel;
  });

  readonly stats = computed(() => {
    const pre = this.ed.prelabelAxles();
    const used = new Set<number>();
    let unchanged = 0;
    let edited = 0;
    let added = 0;
    for (const a of this.ed.axles()) {
      const p = a.prelabel_index != null ? pre[a.prelabel_index] : undefined;
      if (!p) {
        added++;
        continue;
      }
      used.add(a.prelabel_index!);
      const same =
        p.type === a.type && [[a.y, p.y], [a.z, p.z], [a.radius, p.radius], [a.x_min, p.x_min], [a.x_max, p.x_max]]
          .every(([ours, theirs]) => theirs == null || Math.abs(ours! - theirs) < 0.001);
      if (same) unchanged++;
      else edited++;
    }
    const removed = pre.map((_, i) => i).filter((i) => !used.has(i));
    return { proposed: pre.length, unchanged, edited, added, removed };
  });
}
