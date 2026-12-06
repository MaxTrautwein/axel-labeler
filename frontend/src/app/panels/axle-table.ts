import { Component, computed, inject } from '@angular/core';

import { EditorStore } from '../core/editor';
import { Icon } from '../core/icon';
import { EditAxle } from '../core/models';

type Field = 'y' | 'z' | 'radius' | 'x_min' | 'x_max';

const FIELD_LABEL: Record<Field, string> = { y: 'y', z: 'z', radius: 'r', x_min: 'x min', x_max: 'x max' };

@Component({
  selector: 'app-axle-table',
  imports: [Icon],
  template: `
    <section class="panel" aria-labelledby="ax-h">
      <header class="panel-head">
        <h3 id="ax-h">Axles</h3>
        @if (ed.frame() !== null) {
          <button type="button" class="btn btn-sm btn-outline-secondary" (click)="ed.copyFromAggregate()" [disabled]="!ed.doc()"
            title="Replace this frame's axles by the aggregate's axles (Ctrl+Z undoes it)">Copy from aggregate</button>
        }
        <span class="muted">{{ counts().regular }} regular · {{ counts().lift }} lift</span>
      </header>
      @if (ed.summary()?.selected === false) {
        <p class="small muted">Unselected frame: the vehicle is at another position than in the aggregate.
          <kbd>Ctrl</kbd>+drag an axle to move all axles together.</p>
      }
      @if (ed.sortedAxles().length === 0) {
        <p class="muted">No axles. {{ ed.frame() !== null ? 'Copy them from the aggregate, double-click' : 'Double-click' }} in
          the side view, press <kbd>A</kbd> or use “Fill from GT”.</p>
      } @else {
        <table class="axles">
          <colgroup><col class="c-n" /><col class="c-type" />
            @for (f of fields; track f) { <col /> }
            <col class="c-d" /></colgroup>
          <thead>
            <tr>
              <th scope="col">#</th><th scope="col">Type</th>
              @for (f of fields; track f) {
                <th scope="col" class="num">{{ fieldLabel[f] }}</th>
              }
              <th scope="col" class="num" title="Largest change against the original prelabel (cm)">Δ cm</th>
            </tr>
          </thead>
          <tbody>
            @for (a of ed.sortedAxles(); track a.key; let i = $index) {
              @let sel = a.key === ed.selectedKey();
              @let d = delta(a);
              <tr [class.sel]="sel" (click)="ed.select(a.key)">
                <th scope="row">
                  <button type="button" class="pick" [attr.aria-pressed]="sel" [attr.aria-label]="'Select axle ' + (i + 1)"
                    (click)="ed.select(a.key); $event.stopPropagation()">{{ i + 1 }}</button>
                </th>
                <td>
                  <select class="form-select type" [class.lift]="a.type === 'lift_axle'" [value]="a.type" (change)="setType(a, $event)"
                    [attr.aria-label]="'Axle ' + (i + 1) + ' type'">
                    <option value="axle">Axle</option>
                    <option value="lift_axle">Lift</option>
                  </select>
                </td>
                @for (f of fields; track f) {
                  <td>
                    <input type="number" class="val" step="0.01" [value]="a[f].toFixed(3)" [attr.aria-label]="'Axle ' + (i + 1) + ' ' + fieldLabel[f]"
                      (change)="set(a, f, $event)" (keydown.enter)="blur($event)" />
                  </td>
                }
                <td class="num delta" [title]="d.title">
                  {{ d.text }}
                  @if (d.revertable) {
                    <button type="button" class="btn btn-sm btn-link ib" title="Revert to the prelabel" [attr.aria-label]="'Revert axle ' + (i + 1) + ' to the prelabel'"
                      (click)="ed.revertToPrelabel(a.key); $event.stopPropagation()"><app-icon name="rotate-ccw" [size]="14" /></button>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
        <p class="small muted">Delete the selected axle with <kbd>Del</kbd> or “Delete axle” on the side view.</p>
      }
    </section>
  `,
  styles: `
    :host { display: block; }
    .panel { padding-left: 8px; padding-right: 8px; }
    .panel > :not(table) { margin-left: 8px; margin-right: 8px; }
    table.axles { width: 100%; table-layout: fixed; border-collapse: collapse; }
    .c-n { width: 30px; } .c-type { width: 60px; } .c-d { width: 58px; }
    th, td { padding: 2px 1px; vertical-align: middle; }
    thead th { background: var(--bg-hover); border-bottom: 1px solid var(--border-strong); padding: 6px 2px; white-space: nowrap; }
    tbody tr { border-bottom: 1px solid var(--border); cursor: pointer; }
    tr.sel > * { background: var(--bg-sel); }
    tr.sel > th { box-shadow: inset 3px 0 0 var(--accent); }
    .pick { width: 26px; height: 28px; padding: 0; border: 0; border-radius: 4px; background: none; color: var(--fg); font-weight: 700; }
    .pick:hover { background: var(--bg-hover); }
    .val {
      width: 100%; height: 28px; padding: 0 3px; text-align: right; font: 13px/20px var(--mono); color: var(--fg);
      background: var(--bg-raised); border: 1px solid var(--border-strong); border-radius: 4px;
    }
    .type {
      height: 28px; min-height: 28px; padding: 0 16px 0 2px; font-size: 14px; font-weight: 700; line-height: 20px;
      color: var(--good); background-color: transparent; border-color: transparent; background-position: right 2px center; background-size: 10px 8px;
    }
    .type:hover { border-color: var(--border-strong); }
    .type.lift { color: var(--lift); }
    .type option { color: var(--fg); }
    .delta { color: var(--muted); white-space: nowrap; }
    .delta .ib { width: 24px; height: 24px; vertical-align: middle; }
  `,
})
export class AxleTable {
  readonly ed = inject(EditorStore);
  readonly fields: readonly Field[] = ['y', 'z', 'radius', 'x_min', 'x_max'];
  readonly fieldLabel = FIELD_LABEL;
  readonly counts = computed(() => {
    const axles = this.ed.axles();
    const lift = axles.filter((a) => a.type === 'lift_axle').length;
    return { regular: axles.length - lift, lift };
  });

  set(a: EditAxle, f: Field, e: Event): void {
    const v = parseFloat((e.target as HTMLInputElement).value);
    if (Number.isFinite(v)) this.ed.updateAxle(a.key, { [f]: v });
  }

  setType(a: EditAxle, e: Event): void {
    this.ed.updateAxle(a.key, { type: (e.target as HTMLSelectElement).value as EditAxle['type'] });
  }

  blur(e: Event): void {
    (e.target as HTMLInputElement).blur();
  }

  delta(a: EditAxle): { text: string; title: string; revertable: boolean } {
    if (a.prelabel_index == null) return { text: 'new', title: 'added manually', revertable: false };
    const p = this.ed.prelabelAxles()[a.prelabel_index];
    if (!p) return { text: '?', title: 'prelabel axle not found', revertable: false };
    const parts: [string, number][] = [['y', a.y - p.y], ['z', a.z - p.z], ['r', a.radius - p.radius]];
    if (p.x_min != null) parts.push(['x_min', a.x_min - p.x_min]);
    if (p.x_max != null) parts.push(['x_max', a.x_max - p.x_max]);
    const max = Math.max(...parts.map(([, d]) => Math.abs(d)));
    const typeChanged = p.type !== a.type;
    const title = parts.map(([n, d]) => `${n} ${(d * 100).toFixed(1)} cm`).join(', ') + (typeChanged ? ', type changed' : '');
    return {
      text: (typeChanged ? 'T ' : '') + (max < 0.001 ? '–' : (max * 100).toFixed(1)),
      title,
      revertable: max >= 0.001 || typeChanged,
    };
  }
}
