import { Component, output } from '@angular/core';

import { DialogShell } from '../core/dialog';
import { Icon } from '../core/icon';

interface Row {
  what: string;
  /** Alternatives separated by " / ", keys of one combination by spaces. */
  keys: string;
}

/** Everything Workspace.key() handles, plus the mouse gestures of the views. */
const GROUPS: { name: string; rows: Row[] }[] = [
  {
    name: 'Move around',
    rows: [
      { what: 'Next / previous vehicle', keys: 'PgDn / PgUp' },
      { what: 'The same, without a selected axle', keys: '↓ / ↑' },
      { what: 'Next / previous frame, without a selected axle', keys: '→ / ←' },
      { what: 'Next / previous frame', keys: '. / ,' },
      { what: 'Fit the view', keys: 'F' },
      { what: 'Show or hide the vehicle list', keys: 'L' },
      { what: 'Show or hide the label panels', keys: 'R' },
      { what: 'This list', keys: '?' },
    ],
  },
  {
    name: 'Edit axles',
    rows: [
      { what: 'Add an axle at the cursor', keys: 'A' },
      { what: 'Select axle 1 to 9', keys: '1 … 9' },
      { what: 'Deselect', keys: 'Esc' },
      { what: 'Nudge the selected axle 1 cm (Shift: 10 cm)', keys: '← → ↑ ↓' },
      { what: 'Radius 1 cm smaller / larger (Shift: 10 cm)', keys: '[ / ]' },
      { what: 'Axle or lift axle', keys: 'T' },
      { what: 'Mark “Uncertain axle” on or off', keys: 'U' },
      { what: 'Mark “Uncertain lift” on or off', keys: 'Shift U' },
      { what: 'Snap the other axles to the GT guide', keys: 'G' },
      { what: 'Fit the depth from the points', keys: 'D' },
      { what: 'Delete the selected axle', keys: 'Del / Backspace' },
    ],
  },
  {
    name: 'Review and save',
    rows: [
      { what: 'OK, and save', keys: 'O' },
      { what: 'Not OK', keys: 'N' },
      { what: 'Bad data', keys: 'B' },
      { what: 'Save', keys: 'Ctrl S' },
      { what: 'Undo', keys: 'Ctrl Z' },
      { what: 'Redo', keys: 'Ctrl Shift Z / Ctrl Y' },
    ],
  },
  {
    name: 'Overlays and points',
    rows: [
      { what: 'Prelabel overlay', keys: 'P' },
      { what: 'Selected-frames prelabel overlay', keys: 'Shift P' },
      { what: 'Aggregate or selected-frames points', keys: 'S' },
    ],
  },
  {
    name: 'Mouse in the side view',
    rows: [
      { what: 'Move an axle', keys: 'Drag the circle' },
      { what: 'Move it, keeping its height', keys: 'Shift Drag' },
      { what: 'Move all axles together', keys: 'Ctrl Drag' },
      { what: 'Change the radius', keys: 'Drag the rim or its handle' },
      { what: 'Add an axle', keys: 'Double-click' },
      { what: 'Zoom / pan', keys: 'Wheel / Drag the background' },
    ],
  },
  {
    name: 'Mouse in the lower views',
    rows: [
      { what: 'Section: set the depth', keys: 'Drag an edge' },
      { what: '3D: rotate / pan / zoom', keys: 'Drag / Right-drag / Wheel' },
      { what: 'Close-ups: select an axle / fit', keys: 'Click / Double-click' },
      { what: 'Close-ups: zoom / pan', keys: 'Wheel / Drag' },
    ],
  },
  {
    name: 'Viewer (Viewer in the top bar)',
    rows: [
      { what: 'Next / previous vehicle', keys: '↓ / ↑' },
      { what: 'Next / previous frame', keys: '→ / ←' },
      { what: 'Aggregate or selected frames', keys: 'S' },
      { what: '2D or 3D', keys: 'V' },
      { what: 'Labels / prelabel overlay', keys: 'H / P' },
      { what: 'Selected-frames prelabel / GT guide overlay', keys: 'Shift P / Shift G' },
      { what: 'Next colouring', keys: 'C' },
      { what: 'Fit the view (3D: the camera preset)', keys: 'F' },
      { what: 'Export the view as an image', keys: 'E' },
      { what: 'Show or hide the vehicle list', keys: 'L' },
      { what: '2D: zoom / pan / fit', keys: 'Wheel / Drag / Double-click' },
    ],
  },
  {
    name: 'Review view (Review in the top bar)',
    rows: [
      { what: 'Left / right verdict of the scope', keys: '← / →' },
      { what: 'Skip (or the ↑ verdict of the scope) / back', keys: '↑ / ↓' },
      { what: 'Bad data, with a comment', keys: 'B' },
      { what: 'Undo the last verdict', keys: 'Ctrl Z / Backspace' },
      { what: 'Side view: aggregate / selected frames', keys: 'S' },
      { what: 'Fit the views', keys: 'F' },
      { what: 'End the review', keys: 'Esc' },
    ],
  },
];

const MODIFIERS = ['Ctrl', 'Shift'];
/** Mouse gestures and "…" are shown as text, not as keys. */
const TEXT = /^(Drag|Double-click|Click|Wheel|Right-drag|…)/;

/** "Ctrl Shift Z / Ctrl Y" → [[Ctrl, Shift, Z], [Ctrl, Y]]; "Shift Drag" → [Shift, Drag]; "Drag the rim" stays one piece. */
function parse(keys: string): string[][] {
  return keys.split(' / ').map((alt) => {
    const words = alt.split(' ');
    const mods: string[] = [];
    while (words.length > 1 && MODIFIERS.includes(words[0])) mods.push(words.shift()!);
    const rest = words.join(' ');
    return TEXT.test(rest) && rest !== '…' ? [...mods, rest] : [...mods, ...words];
  });
}

const PARSED = GROUPS.map((g) => ({ name: g.name, rows: g.rows.map((r) => ({ what: r.what, alts: parse(r.keys) })) }));

@Component({
  selector: 'app-shortcuts-dialog',
  imports: [DialogShell, Icon],
  template: `
    <app-dialog labelledBy="ks-title" [wide]="true" (close)="closed.emit()">
      <div class="modal-header">
        <h2 id="ks-title" class="dlg-title">Keyboard shortcuts</h2>
        <button type="button" class="btn btn-sm btn-outline-secondary ib ghost" aria-label="Close" data-autofocus (click)="closed.emit()">
          <app-icon name="x" />
        </button>
      </div>
      <div class="modal-body">
        <div class="groups">
          @for (g of groups; track g.name) {
            <section>
              <h3>{{ g.name }}</h3>
              <dl>
                @for (r of g.rows; track r.what) {
                  <div class="kr">
                    <dt>{{ r.what }}</dt>
                    <dd>
                      @for (alt of r.alts; track $index; let last = $last) {
                        <span class="combo">
                          @for (k of alt; track $index) {
                            @if (isText(k)) { <span>{{ k }}</span> } @else { <kbd>{{ k }}</kbd> }
                          }
                        </span>
                        @if (!last) { <span class="muted">/</span> }
                      }
                    </dd>
                  </div>
                }
              </dl>
            </section>
          }
        </div>
        <p class="small muted">Shortcuts are off while the cursor is in a text field: Esc or Enter leaves it.</p>
      </div>
    </app-dialog>
  `,
  styles: `
    .groups { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr)); gap: 24px 32px; }
    h3 { margin: 0 0 8px; font-size: 14px; line-height: 20px; }
    dl { margin: 0; display: flex; flex-direction: column; gap: 6px; }
    .kr { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
    dt { font-weight: 400; color: var(--muted); }
    dd { margin: 0; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px; white-space: nowrap; }
    .combo { display: inline-flex; gap: 2px; }
    kbd { color: var(--fg); background: var(--bg-hover); }
  `,
})
export class ShortcutsDialog {
  readonly closed = output<void>();
  readonly groups = PARSED;

  isText(k: string): boolean {
    return TEXT.test(k);
  }
}
