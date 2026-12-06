import { NgTemplateOutlet } from '@angular/common';
import { Component, ElementRef, computed, effect, inject, input, output, untracked } from '@angular/core';

import { Icon } from '../core/icon';
import { VehicleSummary } from '../core/models';
import { SettingsStore } from '../core/settings';
import {
  CLASS_SHORT,
  EMPTY_FILTER,
  FILTER_CATEGORIES,
  FILTER_OPTIONS,
  FilterCategory,
  REVIEW_ICON,
  REVIEW_TEXT,
  VEHICLE_CLASSES,
  VehicleFilter,
  VehicleStore,
  classOf,
} from '../core/vehicles';

interface Chip {
  text: string;
  /** colour class, the same as the matching badge in the list */
  tone: string;
  title: string;
}

const CATEGORY_LABEL: Record<FilterCategory, string> = {
  class: 'Class', review: 'Review', label: 'Labels', gt: 'GT', flag: 'Flags',
};

const CLASS_CHIPS: Record<string, Chip> = Object.fromEntries([
  ...VEHICLE_CLASSES.map((c) => [`class:${c}`, { text: CLASS_SHORT[c], tone: '', title: `vehicle class ${c}` }]),
  ['class:none', { text: CLASS_SHORT.none, tone: '', title: 'no vehicle class (unknown, or none in transform.json)' }],
]);

const CHIPS: Record<string, Chip> = {
  ...CLASS_CHIPS,
  'review:unreviewed': { text: 'Unreviewed', tone: 'r-unreviewed', title: 'not reviewed yet' },
  'review:ok': { text: 'OK', tone: 'r-ok', title: 'reviewed: OK' },
  'review:not_ok': { text: 'Not OK', tone: 'r-not_ok', title: 'reviewed: not OK' },
  'review:bad_data': { text: 'Bad data', tone: 'r-bad_data', title: 'reviewed: the input data is bad' },
  'label:prelabel_available': { text: 'P', tone: 'l-prelabel_available', title: 'prelabel available, not imported yet' },
  'label:prelabeled': { text: 'pre', tone: 'l-prelabeled', title: 'prelabel imported, untouched' },
  'label:edited': { text: 'ed', tone: 'l-edited', title: 'edited or labeled by hand' },
  'label:none': { text: 'none', tone: '', title: 'no labels and no prelabel' },
  'gt:match': { text: 'match', tone: 'gt-match', title: 'regular axles match the ground truth' },
  'gt:mismatch': { text: '≠', tone: 'gt-mismatch', title: 'axle count or gaps differ from the ground truth' },
  'gt:missing': { text: 'missing', tone: '', title: 'no ground truth' },
  'gt:invalid': { text: 'invalid', tone: 'gt-invalid', title: 'ground truth cannot be interpreted' },
  'flag:lift': { text: 'L lift', tone: 't-lift', title: 'has a lift axle' },
  'flag:frames': { text: 'F frames', tone: '', title: 'has labeled single frames' },
  'flag:stale': { text: 'stale', tone: 't-warn', title: 'the PCD changed since it was labeled' },
  'flag:prelabel_updated': { text: 'new P', tone: 't-warn', title: 'the prelabel file changed since it was imported' },
  'flag:error': { text: '! error', tone: 't-bad', title: 'label or prelabel file is invalid' },
  'flag:no_pcd': { text: 'no PCD', tone: 't-bad', title: 'label file whose PCD is gone (hidden unless chosen)' },
};

const num = (n: number) => n.toLocaleString('en-US');

@Component({
  selector: 'app-vehicle-list',
  imports: [NgTemplateOutlet, Icon],
  template: `
    <div class="filters">
      <input type="search" class="form-control form-control-sm" placeholder="Search id…" [value]="store.filter().search"
        (input)="patch({ search: $any($event.target).value })" (keydown.escape)="blur($event)" (keydown.enter)="blur($event)" />
      @for (c of categories; track c) {
        <div class="chips" role="group" [attr.aria-label]="categoryLabel[c]">
          <span class="cat muted small">{{ categoryLabel[c] }}</span>
          <span class="vals">
            @for (value of options[c]; track value) {
              @let chip = chips[c + ':' + value];
              @let n = store.facetCounts()[c][value];
              <button type="button" class="btn btn-sm btn-outline-secondary chip" [class.active]="isOn(c, value)"
                [class.empty]="n === 0" [attr.aria-pressed]="isOn(c, value)" [title]="chip.title" (click)="toggle(c, value)">
                <span [class]="chip.tone">{{ chip.text }}</span><span class="n">{{ n }}</span>
              </button>
            }
          </span>
        </div>
      }
    </div>
    <div class="count muted small">
      {{ store.filtered().length }} / {{ store.withPcd() }} vehicles
      @if (store.hiddenNoPcd() > 0) {
        · <span [title]="chips['flag:no_pcd'].title">{{ store.hiddenNoPcd() }} without PCD hidden</span>
      }
      @if (store.loading()) { · loading… }
      @if (active()) {
        <button type="button" class="btn btn-link btn-sm p-0 ms-auto" (click)="clear()">clear filters</button>
      }
    </div>
    <div class="list-group list-group-flush">
      @for (v of store.filtered(); track v.id) {
        <div class="list-group-item list-group-item-action" [class.current]="v.id === currentId()"
          [class.active]="v.id === currentId() && !tree()" (click)="open.emit({ id: v.id, frame: null })" [title]="title(v)">
          <span class="review r-{{ v.review_status }}" role="img" [attr.aria-label]="reviewText[v.review_status]"><app-icon [name]="reviewIcon[v.review_status]" /></span>
          <span class="id">{{ v.id.slice(0, 8) }}</span>
          <span class="cls">{{ classText(v) }}</span>
          <span class="badges">
            @if (v.label_state !== 'none') {
              <span class="badge l-{{ v.label_state }}">{{ labelText[v.label_state] }}</span>
            }
            @if (v.gt_state !== 'missing') {
              <span class="badge gt-{{ v.gt_state }}">GT</span>
            }
            @if (v.lift_axle_count > 0) { <span class="badge t-lift">L</span> }
            @if (v.frames_labeled > 0) {
              <span class="badge" [class.l-edited]="v.frames_reviewed === v.frames_labeled">F{{ v.frames_labeled }}</span>
            }
            @if (v.stale) { <span class="badge t-warn">stale</span> }
            @if (v.prelabel_updated) { <span class="badge t-warn">new P</span> }
            @if (v.error) { <span class="badge t-bad">!</span> }
            @if (!v.has_pcd) { <span class="badge t-bad">no PCD</span> }
          </span>
        </div>
        <!-- the open vehicle unfolds into its aggregate and single frames -->
        @if (v.id === currentId()) {
          @if (tree(); as g) {
            <div class="list-group-item list-group-item-action sub" [class.active]="currentFrame() === null"
              (click)="open.emit({ id: v.id, frame: null })"
              title="The aggregate, fused from the selected frames (← / → step through the aggregate and its frames)">
              <span class="review r-{{ v.review_status }}" role="img" [attr.aria-label]="reviewText[v.review_status]"><app-icon [name]="reviewIcon[v.review_status]" /></span>
              <span class="name">aggregate</span>
              <span class="pts"></span>
              <span class="axles">{{ axleText(v) }}</span>
            </div>
            @for (f of g.good; track f.frame_index) {
              <ng-container *ngTemplateOutlet="frameRow; context: { $implicit: f }" />
            }
            @if (g.rest.length > 0) {
              @let unfolded = store.restOpen();
              @let labeled = restLabeled();
              <button type="button" class="list-group-item list-group-item-action group" [attr.aria-expanded]="unfolded"
                (click)="store.showRest.set(!unfolded)"
                title="Frames with too few points to be of use (Settings: minimum points); ← / → skip them while folded">
                <app-icon [name]="unfolded ? 'chevron-down' : 'chevron-right'" [size]="14" /> {{ g.rest.length }} {{ g.good.length ? 'more ' : '' }}under {{ minPoints() }} points{{ labeled ? ' · ' + labeled + ' labeled' : '' }}
              </button>
              @if (unfolded) {
                @for (f of g.rest; track f.frame_index) {
                  <ng-container *ngTemplateOutlet="frameRow; context: { $implicit: f }" />
                }
              }
            }
          }
        }
      } @empty {
        <div class="list-group-item muted">No vehicles match.</div>
      }
    </div>

    <ng-template #frameRow let-f>
      <div class="list-group-item list-group-item-action sub" [class.active]="currentFrame() === f.frame_index"
        [class.gone]="!f.has_pcd" (click)="open.emit({ id: f.id, frame: f.frame_index })" [title]="frameTitle(f)">
        <span class="review r-{{ f.review_status }}" role="img" [attr.aria-label]="reviewText[iconStatus(f)]"><app-icon [name]="reviewIcon[iconStatus(f)]" /></span>
        <span class="name">{{ f.frame_index }}</span>
        @if (f.selected) { <span class="badge sel">sel</span> }
        <span class="pts">{{ pointText(f) }}</span>
        <span class="axles">{{ axleText(f) }}</span>
        @if (f.stale) { <span class="badge t-warn">stale</span> }
        @if (f.error) { <span class="badge t-bad">!</span> }
        @if (!f.has_pcd) { <span class="badge t-bad">no PCD</span> }
      </div>
    </ng-template>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; }
    .filters { display: flex; flex-direction: column; gap: 4px; padding: 8px; }
    .chips { display: flex; align-items: baseline; gap: 4px; }
    .cat { width: 3.4em; flex: none; }
    .vals { display: flex; flex-wrap: wrap; gap: 3px; }
    .chip { --bs-btn-padding-x: 5px; --bs-btn-padding-y: 0; --bs-btn-font-size: 12px; }
    .chip.empty:not(.active) { opacity: 0.5; }
    .chip .n { color: var(--muted); font-family: var(--mono); font-size: 12px; margin-left: 4px; }
    .count { display: flex; gap: 4px; padding: 0 8px 4px; align-items: baseline; }
    .list-group { overflow-y: auto; flex: 1; --bs-list-group-bg: transparent; --bs-list-group-item-padding-y: 3px;
      --bs-list-group-item-padding-x: 8px; --bs-list-group-action-hover-bg: var(--bg-hover);
      --bs-list-group-action-hover-color: var(--fg); --bs-list-group-action-active-bg: var(--bg-sel);
      --bs-list-group-active-bg: var(--bg-sel); --bs-list-group-active-color: var(--fg);
      --bs-list-group-active-border-color: var(--border); border-radius: 0; }
    .list-group-item { display: flex; align-items: center; gap: 6px; border-left: 3px solid transparent; cursor: pointer; }
    .list-group-item.active, .list-group-item.current { border-left-color: var(--accent); }
    /* the tree under the open vehicle: compact rows on a tinted band, no separators */
    .sub, .group { padding-left: 26px; background: var(--bs-tertiary-bg); border-bottom-color: transparent; }
    .sub { --bs-list-group-item-padding-y: 1px; }
    .sub:hover, button.group:hover { background: var(--bg-hover); }
    .sub.active { background: var(--bg-sel); }
    .group { color: var(--muted); font-size: 12px; padding-top: 3px; padding-bottom: 0; cursor: default; }
    button.group { text-align: left; cursor: pointer; }
    .name { font-family: var(--mono); }
    .sub.gone .name { text-decoration: line-through; }
    .badge.sel { color: var(--accent); border: 1px solid var(--accent); font-weight: normal; }
    .pts { margin-left: auto; font-family: var(--mono); font-size: 12px; white-space: nowrap; text-align: right; }
    .axles { min-width: 4.3em; text-align: right; color: var(--muted); font-size: 12px; white-space: nowrap; }
    .id { font-family: var(--mono); }
    .cls { color: var(--muted); font-size: 12px; white-space: nowrap; }
    .badges { margin-left: auto; display: flex; gap: 3px; }
    .badge { font-size: 12px; padding: 1px 4px; }
    .review { width: 1em; text-align: center; }
  `,
})
export class VehicleList {
  readonly store = inject(VehicleStore);
  private readonly settings = inject(SettingsStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly currentId = input<string | null>(null);
  /** The open single frame of `currentId`; null = its aggregate. */
  readonly currentFrame = input<number | null>(null);
  readonly open = output<{ id: string; frame: number | null }>();
  readonly filterChange = output<VehicleFilter>();

  readonly categories = FILTER_CATEGORIES;
  readonly options = FILTER_OPTIONS as Record<FilterCategory, readonly string[]>;
  readonly categoryLabel = CATEGORY_LABEL;
  readonly chips = CHIPS;
  readonly reviewIcon = REVIEW_ICON;
  readonly reviewText = REVIEW_TEXT;
  readonly labelText = { none: '', prelabel_available: 'P', prelabeled: 'pre', edited: 'ed' } as const;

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
        this.host.nativeElement.querySelector('.list-group-item.active')?.scrollIntoView({ block: 'nearest' }),
      );
    });
  }

  active(): boolean {
    const f = this.store.filter();
    return !!f.search || this.categories.some((c) => f[c].length > 0);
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
      `class: ${v.vehicle_class ?? 'unknown'}`,
      `review: ${v.review_status}`,
      `labels: ${v.label_state} (${v.axle_count} axles, ${v.lift_axle_count} lift)`,
      `ground truth: ${v.gt_state}`,
    ];
    if (v.frames_labeled > 0) lines.push(`frames: ${v.frames_labeled} labeled, ${v.frames_reviewed} reviewed`);
    if (!v.has_pcd) lines.push('no PCD: the PCD file is gone, only the label file is left');
    if (v.error) lines.push(`error: ${v.error}`);
    return lines.join('\n');
  }

  frameTitle(f: VehicleSummary): string {
    const lines = [
      `frame_${f.frame_index}`,
      f.selected ? 'selected: fused into the aggregate' : 'not selected: the vehicle is at another position',
      `review: ${f.review_status}`,
      f.label_state === 'none' ? 'not labeled' : `${f.axle_count} axles, ${f.lift_axle_count} lift`,
    ];
    lines.push(f.point_count == null ? 'points: unknown' : `${num(f.point_count)} points`);
    if (!f.has_pcd) lines.push('no PCD: only the label file is left');
    if (f.stale) lines.push('the PCD changed since it was labeled');
    if (f.error) lines.push(`error: ${f.error}`);
    return lines.join('\n');
  }

  /** (typed: the frame row template's context is not) */
  iconStatus(s: VehicleSummary): VehicleSummary['review_status'] {
    return s.review_status;
  }

  /** Short class; empty if unknown (an unexpected value is shown as it is). */
  classText(v: VehicleSummary): string {
    const c = classOf(v);
    return c === 'none' ? (v.vehicle_class ?? '') : CLASS_SHORT[c];
  }

  axleText(s: VehicleSummary): string {
    if (s.label_state === 'none') return '–';
    return `${s.axle_count} axles` + (s.lift_axle_count > 0 ? ` + ${s.lift_axle_count} lift` : '');
  }

  pointText(f: VehicleSummary): string {
    return f.point_count == null ? '' : `${num(f.point_count)} pts`;
  }
}
