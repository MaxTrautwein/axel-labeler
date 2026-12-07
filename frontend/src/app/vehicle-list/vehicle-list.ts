import { NgTemplateOutlet } from '@angular/common';
import { Component, ElementRef, computed, effect, inject, input, output, untracked } from '@angular/core';

import { Icon } from '../core/icon';
import { GtState, LabelState, VehicleSummary } from '../core/models';
import { SettingsStore } from '../core/settings';
import { shortId } from '../core/keys';
import {
  CLASS_SHORT,
  EMPTY_FILTER,
  FilterCategory,
  REVIEW_ICON,
  REVIEW_TEXT,
  VEHICLE_CLASSES,
  VehicleFilter,
  VehicleStore,
  classOf,
} from '../core/vehicles';

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

/** A word badge (Clear badge); the tone only repeats what the text says. */
interface Badge {
  text: string;
  tone: Tone;
}

interface Chip {
  text: string;
  title: string;
}

/** Filter groups in display order (Day only with more than one day). */
const CATEGORIES: readonly FilterCategory[] = ['days', 'review', 'label', 'gt', 'class', 'flag'];

const CATEGORY_LABEL: Record<FilterCategory, string> = {
  days: 'Day', review: 'Review', label: 'Labels', gt: 'Ground truth', class: 'Vehicle class', flag: 'Flags',
};

const LABEL_BADGE: Record<LabelState, Badge> = {
  prelabel_available: { text: 'Prelabel ready', tone: 'info' },
  prelabeled: { text: 'Prelabeled', tone: 'neutral' },
  edited: { text: 'Edited', tone: 'info' },
  none: { text: 'No labels', tone: 'neutral' },
};

const GT_BADGE: Record<GtState, Badge> = {
  match: { text: 'GT match', tone: 'success' },
  count_mismatch: { text: 'GT off', tone: 'danger' },
  gap_mismatch: { text: 'GT off', tone: 'danger' },
  missing: { text: 'No GT', tone: 'neutral' },
  invalid: { text: 'GT unreadable', tone: 'warning' },
};

/** Filter chips, with the same words as the badges in the list. */
const CHIPS: Record<string, Chip> = {
  ...Object.fromEntries(VEHICLE_CLASSES.map((c) => [`class:${c}`, { text: c, title: `Vehicle class ${c}` }])),
  'class:none': { text: 'Unknown', title: 'No vehicle class (unknown, or none in transform.json)' },
  'review:unreviewed': { text: 'Unreviewed', title: 'Not reviewed yet' },
  'review:ok': { text: 'OK', title: 'Reviewed: the labels are correct' },
  'review:not_ok': { text: 'Not OK', title: 'Reviewed: the labels are wrong' },
  'review:bad_data': { text: 'Bad data', title: 'Reviewed: the input data is bad' },
  'label:prelabel_available': { text: 'Prelabel ready', title: 'A prelabel file is there but not imported yet' },
  'label:prelabeled': { text: 'Prelabeled', title: 'Prelabel imported, not changed' },
  'label:edited': { text: 'Edited', title: 'Edited or labeled by hand' },
  'label:none': { text: 'No labels', title: 'No labels and no prelabel' },
  'gt:match': { text: 'GT match', title: 'The regular axles match the ground truth' },
  'gt:mismatch': { text: 'GT off', title: 'The axle count or the gaps differ from the ground truth' },
  'gt:missing': { text: 'No GT', title: 'No ground truth' },
  'gt:invalid': { text: 'GT unreadable', title: 'The ground truth (axle_space) cannot be read' },
  'flag:lift': { text: 'Lift axle', title: 'Has a lift axle' },
  'flag:frames': { text: 'Labeled frames', title: 'Has labeled single frames' },
  'flag:stale': { text: 'PCD changed', title: 'The PCD changed since it was labeled' },
  'flag:prelabel_updated': { text: 'New prelabel', title: 'The prelabel file changed since it was imported' },
  'flag:error': { text: 'File error', title: 'The label or prelabel file is invalid' },
  'flag:no_pcd': { text: 'PCD missing', title: 'Only the label file is left (hidden unless chosen)' },
};

const num = (n: number) => n.toLocaleString('en-US');

function badgesOf(v: VehicleSummary): Badge[] {
  const out = [LABEL_BADGE[v.label_state], GT_BADGE[v.gt_state]];
  if (v.lift_axle_count > 0) out.push({ text: 'Lift', tone: 'neutral' });
  if (v.frames_labeled > 0) {
    const n = `${v.frames_labeled} frame${v.frames_labeled === 1 ? '' : 's'}`;
    out.push(v.frames_reviewed === v.frames_labeled ? { text: `${n} reviewed`, tone: 'success' } : { text: n, tone: 'neutral' });
  }
  if (v.stale) out.push({ text: 'PCD changed', tone: 'warning' });
  if (v.prelabel_updated) out.push({ text: 'New prelabel', tone: 'warning' });
  if (v.error) out.push({ text: 'File error', tone: 'danger' });
  if (!v.has_pcd) out.push({ text: 'PCD missing', tone: 'danger' });
  return out;
}

@Component({
  selector: 'app-vehicle-list',
  imports: [NgTemplateOutlet, Icon],
  template: `
    <div class="filters">
      <div class="search">
        <app-icon name="search" />
        <label for="vl-search" class="visually-hidden">Search vehicle ID</label>
        <input id="vl-search" type="search" class="form-control form-control-sm" placeholder="Search vehicle ID" [value]="store.filter().search"
          (input)="patch({ search: $any($event.target).value })" (keydown.escape)="blur($event)" (keydown.enter)="blur($event)" />
      </div>
      <div class="frow">
        <button type="button" class="btn btn-sm btn-outline-secondary" [attr.aria-expanded]="filtersOpen()" aria-controls="vl-groups"
          (click)="settings.patchView({ filtersOpen: !filtersOpen() })">
          <app-icon [name]="filtersOpen() ? 'chevron-down' : 'filter'" />Filters{{ activeChips().length ? ' · ' + activeChips().length : '' }}
        </button>
        @if (!filtersOpen()) {
          @for (a of activeChips(); track a.key) {
            <button type="button" class="chip on" [class.day]="a.c === 'days'" [attr.aria-label]="'Remove filter ' + a.label"
              [title]="'Remove filter ' + a.label" (click)="toggle(a.c, a.value)">{{ a.text }}<app-icon name="x" [size]="14" /></button>
          }
        }
        @if (active()) {
          <button type="button" class="btn btn-link btn-sm px-1" (click)="clear()">Clear filters</button>
        }
      </div>
      @if (filtersOpen()) {
        <div id="vl-groups" class="groups">
          @for (c of categories(); track c) {
            <div class="group" role="group" [attr.aria-labelledby]="'vl-cat-' + c">
              <span class="gname" [id]="'vl-cat-' + c">{{ categoryLabel[c] }}</span>
              <div class="chips">
                @for (value of store.options()[c]; track value) {
                  @let chip = chipOf(c, value);
                  @let n = store.facetCounts()[c][value];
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
        </div>
      }
    </div>
    <div class="count muted">
      <span><b>{{ fmt(store.filtered().length) }}</b> of {{ fmt(store.withPcd()) }} vehicles</span>
      @if (store.hiddenNoPcd() > 0) {
        <span [title]="chips['flag:no_pcd'].title">· {{ fmt(store.hiddenNoPcd()) }} without a PCD hidden</span>
      }
      @if (store.loading()) { <span>· Loading…</span> }
    </div>

    <div class="list" role="list" aria-label="Vehicles">
      @for (r of rows(); track r.v.id) {
        @let v = r.v;
        @let here = v.id === currentId();
        <div role="listitem">
          <button type="button" class="row" [class.here]="here" [attr.aria-current]="here && !tree() ? 'true' : null"
            (click)="open.emit({ id: v.id, frame: null })" [title]="title(v)">
            <span class="line">
              <span class="review r-{{ v.review_status }}" role="img" [attr.aria-label]="reviewText[v.review_status]"><app-icon [name]="reviewIcon[v.review_status]" /></span>
              <span class="mono">{{ shortId(v.id) }}</span>
              <span class="muted">{{ classText(v) }}</span>
              <span class="info">{{ axleText(v) }}</span>
            </span>
            <span class="badges">
              @for (b of r.badges; track $index) {
                <span class="c-badge c-badge--{{ b.tone }}">{{ b.text }}</span>
              }
              <!-- the day goes under the axle info: the first line has no room for it in the narrow column -->
              @if (showDay()) { <span class="day small muted mono"><span class="visually-hidden">Day </span>{{ v.day }}</span> }
            </span>
          </button>
          <!-- the open vehicle unfolds into its aggregate and single frames -->
          @if (here) {
            @if (tree(); as g) {
              <div class="tree" role="list" aria-label="Aggregate and frames">
                <div role="listitem">
                  <button type="button" class="sub" [attr.aria-current]="currentFrame() === null ? 'true' : null"
                    (click)="open.emit({ id: v.id, frame: null })"
                    title="The aggregate, fused from the selected frames (← / → step through the aggregate and its frames)">
                    <span class="review r-{{ v.review_status }}" role="img" [attr.aria-label]="reviewText[v.review_status]"><app-icon [name]="reviewIcon[v.review_status]" /></span>
                    <span class="name">Aggregate</span>
                    <span class="info">{{ axleText(v) }}</span>
                  </button>
                </div>
                @for (f of g.good; track f.frame_index) {
                  <ng-container *ngTemplateOutlet="frameRow; context: { $implicit: f }" />
                }
                @if (g.rest.length > 0) {
                  @let unfolded = store.restOpen();
                  @let labeled = restLabeled();
                  <div role="listitem">
                    <button type="button" class="more" [attr.aria-expanded]="unfolded" (click)="store.showRest.set(!unfolded)"
                      title="Frames with too few points to be of use (Settings: minimum points); ← / → skip them while folded">
                      <app-icon [name]="unfolded ? 'chevron-down' : 'chevron-right'" [size]="14" />
                      {{ g.rest.length }} {{ g.good.length ? 'more ' : '' }}frames under {{ minPoints() }} points{{ labeled ? ' · ' + labeled + ' labeled' : '' }}
                    </button>
                  </div>
                  @if (unfolded) {
                    @for (f of g.rest; track f.frame_index) {
                      <ng-container *ngTemplateOutlet="frameRow; context: { $implicit: f }" />
                    }
                  }
                }
              </div>
            }
          }
        </div>
      } @empty {
        <div role="listitem" class="none muted">{{ store.loading() ? 'Loading the vehicles…' : 'No vehicles match the filters.' }}</div>
      }
    </div>

    <ng-template #frameRow let-f>
      <div role="listitem">
        <button type="button" class="sub" [class.gone]="!f.has_pcd" [attr.aria-current]="currentFrame() === f.frame_index ? 'true' : null"
          (click)="open.emit({ id: f.id, frame: f.frame_index })" [title]="frameTitle(f)">
          <span class="review r-{{ f.review_status }}" role="img" [attr.aria-label]="reviewText[status(f)]"><app-icon [name]="reviewIcon[status(f)]" /></span>
          <span class="name"><span class="visually-hidden">Frame </span>{{ f.frame_index }}</span>
          @if (f.selected) { <span class="c-badge c-badge--info">Selected</span> }
          @if (f.stale) { <span class="c-badge c-badge--warning">PCD changed</span> }
          @if (f.error) { <span class="c-badge c-badge--danger">File error</span> }
          @if (!f.has_pcd) { <span class="c-badge c-badge--danger">PCD missing</span> }
          <span class="info">{{ frameInfo(f) }}</span>
        </button>
      </div>
    </ng-template>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; }
    .filters { position: relative; display: flex; flex-direction: column; gap: 8px; padding: 8px 12px; max-height: 60%; overflow-y: auto; flex: none; }
    .search { position: relative; }
    .search app-icon { position: absolute; left: 10px; top: 8px; color: var(--muted); pointer-events: none; }
    .search input { padding-left: 32px; }
    .frow, .chips { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
    .groups { display: flex; flex-direction: column; gap: 12px; padding: 12px; border: 1px solid var(--border); border-radius: 12px; }
    .group { display: flex; flex-direction: column; gap: 6px; }
    .gname { font-weight: 700; }
    .chip {
      display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px; border-radius: 999px;
      border: 1px solid var(--border-strong); background: var(--bg-raised); color: var(--fg);
    }
    .chip:hover { background: var(--bg-hover); }
    .chip.on { background: var(--bg-sel); border-color: var(--accent); font-weight: 700; }
    .chip.empty:not(.on) { opacity: 0.6; }
    .chip .n { font: 12px var(--mono); color: var(--muted); }
    /* dates keep the chip font, with tabular figures so the chips line up; never broken at a hyphen */
    .chip.day { font-variant-numeric: tabular-nums; white-space: nowrap; }
    .count { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 12px 8px; }
    .count b { color: var(--fg); }
    .list { position: relative; flex: 1; min-height: 0; overflow-y: auto; border-top: 1px solid var(--border); }
    .row, .sub, .more {
      display: flex; width: 100%; border: 0; background: none; color: var(--fg); text-align: left; padding: 8px 12px;
    }
    .row:hover, .sub:hover, .more:hover { background: var(--bg-hover); }
    .row:focus-visible, .sub:focus-visible, .more:focus-visible { outline-offset: -2px; }
    .row { flex-direction: column; gap: 4px; border-bottom: 1px solid var(--border); }
    .row.here { box-shadow: inset 3px 0 0 var(--accent); }
    .row[aria-current='true'], .sub[aria-current='true'] { background: var(--bg-sel); }
    .line { display: flex; align-items: center; gap: 8px; }
    .badges { display: flex; flex-wrap: wrap; gap: 4px; padding-left: 24px; }
    /* right-aligned under the axle info; on a line of its own (still right) when the badges fill theirs */
    .badges .day { margin-left: auto; align-self: center; white-space: nowrap; }
    .tree { background: var(--bg); padding: 4px 0; border-bottom: 1px solid var(--border); }
    .sub { align-items: center; gap: 8px; padding: 5px 12px 5px 36px; }
    .sub[aria-current='true'] { box-shadow: inset 3px 0 0 var(--accent); font-weight: 700; }
    .more { align-items: center; gap: 6px; padding: 6px 12px 6px 36px; color: var(--muted); font-size: 12px; line-height: 16px; }
    .name { font-family: var(--mono); white-space: nowrap; }
    .gone .name { text-decoration: line-through; }
    .info { margin-left: auto; font: 12px var(--mono); color: var(--muted); white-space: nowrap; }
    .review { display: inline-flex; flex: none; }
    .none { padding: 12px; }
  `,
})
export class VehicleList {
  readonly store = inject(VehicleStore);
  readonly settings = inject(SettingsStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly currentId = input<string | null>(null);
  /** The open single frame of `currentId`; null = its aggregate. */
  readonly currentFrame = input<number | null>(null);
  readonly open = output<{ id: string; frame: number | null }>();
  readonly filterChange = output<VehicleFilter>();

  readonly shortId = shortId;
  /** The filter groups shown: Day only if there is more than one day (or a day is chosen). */
  readonly categories = computed(() =>
    CATEGORIES.filter((c) => c !== 'days' || this.store.days().length > 1 || this.store.filter().days.length > 0),
  );
  /** Rows show their day when the list has more than one. */
  readonly showDay = computed(() => this.store.days().length > 1);
  readonly categoryLabel = CATEGORY_LABEL;
  readonly chips = CHIPS;
  readonly reviewIcon = REVIEW_ICON;
  readonly reviewText = REVIEW_TEXT;
  readonly fmt = num;

  readonly filtersOpen = computed(() => this.settings.view().filtersOpen);
  /** The listed vehicles with their badges (computed once per list change, not per render). */
  readonly rows = computed(() => this.store.filtered().map((v) => ({ v, badges: badgesOf(v) })));
  /** The chosen filter values, as removable chips. */
  readonly activeChips = computed(() => {
    const f = this.store.filter();
    return CATEGORIES.flatMap((c) =>
      (f[c] as readonly string[]).map((value) => {
        const text = this.chipOf(c, value).text;
        return { key: `${c}:${value}`, c, value, text, label: `${CATEGORY_LABEL[c]}: ${text}` };
      }),
    );
  });

  /** The frames of the open vehicle, grouped as listed; null while there are none (or not loaded). */
  readonly tree = computed(() => {
    const id = this.currentId();
    if (!id || this.store.framesOf() !== id || this.store.frames().length === 0) return null;
    return this.store.frameGroups();
  });
  readonly minPoints = computed(() => num(this.settings.view().minFramePoints));
  /** Labeled frames hidden in the folded rest. */
  readonly restLabeled = computed(() => this.tree()?.rest.filter((f) => f.label_state !== 'none').length ?? 0);

  constructor() {
    // opening a frame of the rest (URL, click on an unfolded rest) keeps the rest unfolded
    effect(() => {
      const g = this.tree();
      const frame = this.currentFrame();
      if (g && g.rest.some((f) => f.frame_index === frame)) untracked(() => this.store.showRest.set(true));
    });
    effect(() => {
      this.currentId();
      this.currentFrame();
      this.tree();
      this.store.restOpen();
      this.store.filtered();
      queueMicrotask(() =>
        this.host.nativeElement.querySelector('.list [aria-current="true"]')?.scrollIntoView({ block: 'nearest' }),
      );
    });
  }

  active(): boolean {
    const f = this.store.filter();
    return !!f.search || CATEGORIES.some((c) => f[c].length > 0);
  }

  /** Words of a chip; a day is its own word. */
  chipOf(c: FilterCategory, value: string): Chip {
    return c === 'days' ? { text: value, title: `Recorded on ${value}` } : CHIPS[`${c}:${value}`];
  }

  isOn(c: FilterCategory, value: string): boolean {
    return (this.store.filter()[c] as readonly string[]).includes(value);
  }

  toggle(c: FilterCategory, value: string): void {
    const cur = this.store.filter()[c] as readonly string[];
    const next = cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value];
    this.patch({ [c]: next } as Partial<VehicleFilter>);
  }

  clear(): void {
    this.store.filter.set(EMPTY_FILTER);
    this.filterChange.emit(EMPTY_FILTER);
  }

  patch(p: Partial<VehicleFilter>): void {
    this.store.filter.update((f) => ({ ...f, ...p }));
    this.filterChange.emit(this.store.filter());
  }

  /** Inputs swallow the keyboard shortcuts: leave the search field with Enter / Escape. */
  blur(e: Event): void {
    (e.target as HTMLElement).blur();
  }

  title(v: VehicleSummary): string {
    const lines = [
      v.id,
      `Class: ${v.vehicle_class ?? 'unknown'}`,
      `Review: ${v.review_status}`,
      `Labels: ${v.label_state} (${v.axle_count} axles, ${v.lift_axle_count} lift)`,
      `Ground truth: ${v.gt_state}`,
    ];
    if (v.frames_labeled > 0) lines.push(`Frames: ${v.frames_labeled} labeled, ${v.frames_reviewed} reviewed`);
    if (!v.has_pcd) lines.push('PCD missing: the PCD file is gone, only the label file is left');
    if (v.error) lines.push(`Error: ${v.error}`);
    return lines.join('\n');
  }

  frameTitle(f: VehicleSummary): string {
    const lines = [
      `frame_${f.frame_index}`,
      f.selected ? 'Selected: fused into the aggregate' : 'Not selected: the vehicle is at another position',
      `Review: ${f.review_status}`,
      f.label_state === 'none' ? 'Not labeled' : `${f.axle_count} axles, ${f.lift_axle_count} lift`,
    ];
    lines.push(f.point_count == null ? 'Points: unknown' : `${num(f.point_count)} points`);
    if (!f.has_pcd) lines.push('PCD missing: only the label file is left');
    if (f.stale) lines.push('The PCD changed since it was labeled');
    if (f.error) lines.push(`Error: ${f.error}`);
    return lines.join('\n');
  }

  /** (typed: the frame row template's context is not) */
  status(s: VehicleSummary): VehicleSummary['review_status'] {
    return s.review_status;
  }

  /** Short class; empty if unknown (an unexpected value is shown as it is). */
  classText(v: VehicleSummary): string {
    const c = classOf(v);
    return c === 'none' ? (v.vehicle_class ?? '') : CLASS_SHORT[c];
  }

  axleText(s: VehicleSummary): string {
    if (s.label_state === 'none') return '–';
    return `${s.axle_count} axle${s.axle_count === 1 ? '' : 's'}` + (s.lift_axle_count > 0 ? ` + ${s.lift_axle_count} lift` : '');
  }

  frameInfo(f: VehicleSummary): string {
    const parts = f.point_count == null ? [] : [`${num(f.point_count)} pts`];
    if (f.label_state !== 'none') parts.push(this.axleText(f));
    return parts.join(' · ');
  }
}
