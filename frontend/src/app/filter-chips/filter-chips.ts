import { Component, computed, input, output } from '@angular/core';

import { Icon } from '../core/icon';
import { FacetCounts, FilterCategory, VEHICLE_CLASSES, VehicleFilter } from '../core/vehicles';

export interface Chip {
  text: string;
  title: string;
}

/** Filter groups in display order (Day only with more than one day). */
export const CATEGORIES: readonly FilterCategory[] = [
  'days', 'review', 'label', 'gt', 'class', 'classCheck', 'proposal', 'flag',
];

export const CATEGORY_LABEL: Record<FilterCategory, string> = {
  days: 'Day', review: 'Review', label: 'Labels', gt: 'Ground truth', class: 'Vehicle class', classCheck: 'Class check',
  proposal: 'Class proposal', flag: 'Flags',
};

/** Filter chips, with the same words as the badges in the vehicle list. */
export const CHIPS: Record<string, Chip> = {
  ...Object.fromEntries(VEHICLE_CLASSES.map((c) => [`class:${c}`, { text: c, title: `Vehicle class ${c}` }])),
  'class:none': { text: 'Unknown', title: 'Phantom, Sonstige, or no vehicle class (unknown, or none in transform.json)' },
  'classCheck:undecided': { text: 'Not decided', title: 'Nobody kept or set the class yet (a proposal may be open)' },
  'classCheck:open': { text: 'Proposal open', title: 'A class proposal differs from the class in effect, and nobody decided on it yet' },
  'classCheck:corrected': { text: 'Corrected', title: "A person set another class than the weighing station's" },
  'classCheck:confirmed': { text: 'DB confirmed', title: "A person kept the weighing station's class" },
  'proposal:agrees': { text: 'Proposal = DB', title: "The class proposal is the weighing station's class (decided or not)" },
  'proposal:differs': { text: 'Proposal ≠ DB', title: "The class proposal differs from the weighing station's class (decided or not)" },
  'proposal:none': { text: 'No proposal', title: 'No class proposal for this vehicle' },
  'review:unreviewed': { text: 'Unreviewed', title: 'Not reviewed yet' },
  'review:ok': { text: 'OK', title: 'Reviewed: the labels are correct' },
  'review:not_ok': { text: 'Not OK', title: 'Reviewed: the labels are wrong' },
  'review:bad_data': { text: 'Bad data', title: 'Reviewed: the input data is bad' },
  'label:prelabel_available': { text: 'Prelabel ready', title: 'A prelabel file is there but not imported yet' },
  'label:prelabeled': { text: 'Prelabeled', title: 'Prelabel imported, not changed' },
  'label:edited': { text: 'Edited', title: 'Edited or labeled by hand' },
  'label:none': { text: 'No labels', title: 'No labels and no prelabel' },
  'gt:match': { text: 'GT match', title: 'The regular axles match the ground truth' },
  'gt:mismatch': { text: 'GT off', title: 'The axle count or the gaps differ from the ground truth (not marked incorrect)' },
  'gt:incorrect': { text: 'GT incorrect', title: 'The ground truth is marked incorrect (by the prelabeler or a reviewer)' },
  'gt:missing': { text: 'No GT', title: 'No ground truth' },
  'gt:invalid': { text: 'GT unreadable', title: 'The ground truth (axle_space) cannot be read' },
  'flag:lift': { text: 'Lift axle', title: 'Has a lift axle' },
  'flag:uncertain_axle': { text: 'Uncertain axle', title: 'Has an axle marked: maybe not an axle' },
  'flag:uncertain_lift': { text: 'Uncertain lift', title: 'Has an axle marked: maybe a lift axle, or maybe not' },
  'flag:uncertain_unchecked': {
    text: 'Not checked for uncertain', title: 'Reviewed, but nobody checked the axles for uncertain ones yet (reviewed before the marks existed)',
  },
  'flag:frames': { text: 'Labeled frames', title: 'Has labeled single frames' },
  'flag:stale': { text: 'PCD changed', title: 'The PCD changed since it was labeled' },
  'flag:prelabel_updated': { text: 'New prelabel', title: 'The prelabel file changed since it was imported' },
  'flag:error': { text: 'File error', title: 'The label or prelabel file is invalid' },
  'flag:no_pcd': { text: 'PCD missing', title: 'Only the label file is left (hidden unless chosen)' },
};

/** Words of a chip; a day is its own word. */
export function chipOf(c: FilterCategory, value: string): Chip {
  return c === 'days' ? { text: value, title: `Recorded on ${value}` } : CHIPS[`${c}:${value}`];
}

/** The filter with `value` of category `c` switched on or off. */
export function toggled(f: VehicleFilter, c: FilterCategory, value: string): VehicleFilter {
  const cur = f[c] as readonly string[];
  return { ...f, [c]: cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value] };
}

let instances = 0;

/**
 * The filter chips by group, each with the number of vehicles it would match. Stateless: the owner
 * keeps the filter. The chip height follows `--chip-h` (default 28px).
 */
@Component({
  selector: 'app-filter-chips',
  imports: [Icon],
  template: `
    @for (c of categories(); track c) {
      <div class="group" role="group" [attr.aria-labelledby]="uid + '-' + c">
        <span class="gname" [id]="uid + '-' + c">{{ categoryLabel[c] }}</span>
        <div class="chips">
          @for (value of options()[c]; track value) {
            @let chip = chipOf(c, value);
            @let n = counts()[c][value];
            @let on = isOn(c, value);
            <button type="button" class="chip" [class.on]="on" [class.empty]="n === 0" [class.day]="c === 'days'" [attr.aria-pressed]="on"
              [title]="chip.title" (click)="toggle(c, value)">
              @if (on) { <app-icon name="check" [size]="14" [stroke]="2.5" /> }{{ chip.text }}<span class="n">{{ fmt(n) }}</span>
            </button>
          }
        </div>
      </div>
    }
    <p class="small muted m-0">Within a group any value matches; all groups must match. Vehicles whose PCD is gone stay hidden
      unless you pick “PCD missing”.</p>
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 12px; }
    .group { display: flex; flex-direction: column; gap: 6px; }
    .gname { font-weight: 700; }
    .chips { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
    .chip {
      display: inline-flex; align-items: center; gap: 6px; height: var(--chip-h, 28px); padding: 0 10px; border-radius: 999px;
      border: 1px solid var(--border-strong); background: var(--bg-raised); color: var(--fg);
    }
    .chip:hover { background: var(--bg-hover); }
    .chip.on { background: var(--bg-sel); border-color: var(--accent); font-weight: 700; }
    .chip.empty:not(.on) { opacity: 0.6; }
    .chip .n { font: 12px var(--mono); color: var(--muted); }
    /* dates keep the chip font, with tabular figures so the chips line up; never broken at a hyphen */
    .chip.day { font-variant-numeric: tabular-nums; white-space: nowrap; }
  `,
})
export class FilterChips {
  readonly filter = input.required<VehicleFilter>();
  readonly counts = input.required<FacetCounts>();
  /** Values per category (the days present, the fixed values of the others). */
  readonly options = input.required<Record<FilterCategory, readonly string[]>>();
  readonly filterChange = output<VehicleFilter>();

  readonly uid = `fc${++instances}`;
  readonly categoryLabel = CATEGORY_LABEL;
  readonly chipOf = chipOf;
  readonly fmt = (n: number) => n.toLocaleString('en-US');
  /** Day only if there is more than one day (or a day is chosen). */
  readonly categories = computed(() =>
    CATEGORIES.filter((c) => c !== 'days' || this.options().days.length > 1 || this.filter().days.length > 0),
  );

  isOn(c: FilterCategory, value: string): boolean {
    return (this.filter()[c] as readonly string[]).includes(value);
  }

  toggle(c: FilterCategory, value: string): void {
    this.filterChange.emit(toggled(this.filter(), c, value));
  }
}
