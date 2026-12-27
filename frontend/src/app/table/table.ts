import { Component, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';

import { AppState } from '../core/app-state';
import { DialogShell } from '../core/dialog';
import { Icon } from '../core/icon';
import { shortId } from '../core/keys';
import { PHONE_QUERY, mediaSignal } from '../core/media';
import { BulkResult, REVIEW_STATUS_TEXT, ReviewStatus, VehicleSummary } from '../core/models';
import { SettingsStore } from '../core/settings';
import {
  BulkPlan,
  EMPTY_PLAN,
  EMPTY_TABLE_FILTER,
  PAGE_SIZE,
  SortKey,
  TableFilter,
  TableState,
  bulkEditOf,
  bulkPreview,
  rowLink,
} from '../core/table';
import {
  Badge, FILTER_CATEGORIES, GT_BADGE, LABEL_BADGE, REVIEW_ICON, classCorrected, classShort, classTitle, effectiveClass,
  uncertainText, uncertainTitle,
} from '../core/vehicles';
import { FilterChips } from '../filter-chips/filter-chips';
import { TaskSteps } from '../task-indicator/task-steps';

const fmt = (n: number) => n.toLocaleString('en-US');

/** `2000-01-01 12:00` in local time; `–` if unknown. */
function when(iso: string | null): string {
  if (!iso) return '–';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

interface Flag extends Badge {
  title: string;
}

/** A table row: the vehicle and its cell texts (made once per page change, not per render). */
interface Row {
  v: VehicleSummary;
  short: string;
  link: (string | number)[];
  cls: string;
  weight: string;
  speed: string;
  axles: string;
  axlesTitle: string;
  clsTitle: string;
  mark: string;
  markTitle: string | null;
  uses: string;
  reviewed: string;
  updated: string;
  flags: Flag[];
}

/** `*` for a corrected class, `?` for an open proposal (the tooltip says which). */
function classMark(v: VehicleSummary): string {
  return (classCorrected(v) ? '*' : '') + (v.vehicle_class_proposal_open ? '?' : '');
}

function rowOf(v: VehicleSummary, viewer: boolean): Row {
  const lift = v.lift_axle_count;
  const flags: Flag[] = [];
  if (v.stale) flags.push({ text: 'PCD changed', tone: 'warning', title: 'The PCD changed since it was labeled' });
  if (v.prelabel_updated) flags.push({ text: 'New prelabel', tone: 'warning', title: 'The prelabel file changed since it was imported' });
  if (v.error) flags.push({ text: 'File error', tone: 'danger', title: v.error });
  if (!v.has_pcd) flags.push({ text: 'PCD missing', tone: 'danger', title: 'The PCD file is gone, only the label file is left' });
  const unsure = uncertainText(v);
  if (unsure) flags.push({ text: unsure, tone: 'warning', title: uncertainTitle(v) });
  if (v.frames_labeled > 0) {
    const all = v.frames_reviewed === v.frames_labeled;
    flags.push({
      text: `${v.frames_reviewed}/${v.frames_labeled} frames`, tone: all ? 'success' : 'neutral',
      title: `${v.frames_labeled} single frames labeled, ${v.frames_reviewed} of them reviewed`,
    });
  }
  const who = v.gt_incorrect === 'user' ? 'Reviewer' : v.gt_incorrect === 'prelabeler' ? 'Prelabeler' : null;
  const reason = v.gt_incorrect_reason ? `: ${v.gt_incorrect_reason}` : '';
  return {
    v,
    short: shortId(v.id),
    link: rowLink(v.id, viewer),
    cls: (classShort(effectiveClass(v)) || '–') + classMark(v),
    clsTitle: classTitle(v),
    weight: v.total_weight === null ? '–' : fmt(Math.round(v.total_weight)),
    speed: v.speed === null ? '–' : v.speed.toFixed(1),
    axles: v.label_state === 'none' ? '–' : lift > 0 ? `${v.axle_count} + ${lift}` : String(v.axle_count),
    axlesTitle: v.label_state === 'none' ? 'No labels' : `${v.axle_count} axles, ${lift} lift ${lift === 1 ? 'axle' : 'axles'}`,
    mark: who ?? '–',
    markTitle: who ? `Marked incorrect by the ${who.toLowerCase()}${reason}` : null,
    // only meaningful with a prelabel (in use, or one to import)
    uses: v.prelabel_depends_on_gt ? 'Yes' : v.has_prelabel || v.label_state === 'prelabeled' ? 'No' : '–',
    reviewed: when(v.reviewed_at),
    updated: when(v.updated_at),
    flags,
  };
}

interface Col {
  key: SortKey;
  text: string;
  title: string;
  num?: boolean;
}

/** The sortable columns after the vehicle column, in display order. */
const COLS: Col[] = [
  { key: 'day', text: 'Day', title: 'Day folder' },
  { key: 'source', text: 'Source', title: 'data_source_identifier of transform.json' },
  { key: 'class', text: 'Class', title: 'Vehicle class' },
  { key: 'weight', text: 'Weight', title: 'total_weight of transform.json (kg)', num: true },
  { key: 'speed', text: 'Speed', title: 'speed of transform.json (km/h)', num: true },
  { key: 'label', text: 'Labels', title: 'State of the labels' },
  { key: 'axles', text: 'Axles', title: 'Regular axles + lift axles', num: true },
  { key: 'gt_axle_space', text: 'GT axle space', title: 'axle_space of the ground truth, verbatim (cm)' },
  { key: 'gt_state', text: 'GT', title: 'The labels against the ground truth' },
  { key: 'gt_incorrect', text: 'GT incorrect', title: 'Who marked the ground truth incorrect' },
  { key: 'depends', text: 'Prelabel uses GT', title: 'The prelabel placed its axles using the GT spacing' },
  { key: 'review', text: 'Review', title: 'Review status' },
  { key: 'comment', text: 'Comment', title: 'Review comment' },
  { key: 'reviewed_at', text: 'Reviewed', title: 'When the review status was set' },
  { key: 'updated_at', text: 'Updated', title: 'When the label file was last saved' },
];

/** Failures listed in the result of a bulk edit; the rest are counted. */
const FAILED_SHOWN = 20;

/** All vehicles as a table: find them in steps, select, edit together, export as CSV or JSON. */
@Component({
  selector: 'app-table',
  imports: [RouterLink, Icon, FilterChips, DialogShell, TaskSteps],
  templateUrl: './table.html',
  styleUrl: './table.css',
})
export class Table {
  readonly state = inject(TableState);
  readonly app = inject(AppState);
  private readonly box = viewChild<ElementRef<HTMLElement>>('box');

  readonly fmt = fmt;
  readonly shortId = shortId;
  readonly cols = COLS;
  readonly reviewIcon = REVIEW_ICON;
  readonly statusText = REVIEW_STATUS_TEXT;
  readonly labelBadge = LABEL_BADGE;
  readonly gtBadge = GT_BADGE;

  private readonly settings = inject(SettingsStore);
  private readonly phone = mediaSignal(PHONE_QUERY);
  /** Rows open in the viewer on a phone (the labeling view is made for a PC), elsewhere as set. */
  private readonly openViewer = computed(() => this.phone() || this.settings.view().tableOpens === 'viewer');

  /** Folded on a phone, where it would take the whole screen. */
  readonly filterOpen = signal(!this.phone());
  readonly rows = computed(() => {
    const viewer = this.openViewer();
    return this.state.pageRows().map((v) => rowOf(v, viewer));
  });
  /** Chosen chips and text filters (for the filter button). */
  readonly activeFilters = computed(() => {
    const f = this.state.filter();
    const texts = [f.search, f.comment, f.gtText].filter((t) => t.trim()).length;
    return texts + FILTER_CATEGORIES.reduce((n, c) => n + f[c].length, 0);
  });
  readonly size = computed(() => this.state.selected().size);
  private readonly pageSelected = computed(() => {
    const sel = this.state.selected();
    return this.state.pageRows().reduce((n, v) => n + (sel.has(v.id) ? 1 : 0), 0);
  });
  readonly pageAll = computed(() => this.rows().length > 0 && this.pageSelected() === this.rows().length);
  readonly pageSome = computed(() => this.pageSelected() > 0 && !this.pageAll());
  /** The page shown (the list may have become shorter than the page asked for). */
  readonly curPage = computed(() => Math.min(this.state.page(), this.state.pages() - 1));
  readonly range = computed(() => {
    const total = this.state.shown().length;
    const start = this.curPage() * PAGE_SIZE;
    return { from: total ? start + 1 : 0, to: Math.min(total, start + PAGE_SIZE), total };
  });
  /** What an export takes, in words. */
  readonly exportWhat = computed(() => {
    const n = fmt(this.state.exportRows().length);
    return this.size() > 0 ? `${n} selected` : `${n} shown`;
  });

  // --- bulk edit dialog ---
  readonly editOpen = signal(false);
  /** The vehicles the dialog edits (the selection shrinks once the edit is applied). */
  readonly editCount = signal(0);
  readonly plan = signal<BulkPlan>(EMPTY_PLAN);
  readonly result = signal<BulkResult | null>(null);
  readonly edit = computed(() => bulkEditOf(this.plan(), [...this.state.selected()]));
  readonly preview = computed(() => bulkPreview(this.plan(), this.state.selectedRows()));
  readonly failedShown = computed(() => this.result()?.failed.slice(0, FAILED_SHOWN) ?? []);
  readonly markOpts: { value: BulkPlan['mark']; text: string }[] = [
    { value: 'keep', text: 'Keep' },
    { value: 'mark', text: 'Mark incorrect' },
    { value: 'remove', text: 'Remove mark' },
  ];
  readonly statusOpts: { value: BulkPlan['status']; text: string }[] = [
    { value: 'keep', text: 'Keep' },
    ...(['unreviewed', 'ok', 'not_ok', 'bad_data'] as ReviewStatus[]).map((s) => ({ value: s, text: REVIEW_STATUS_TEXT[s] })),
  ];
  readonly commentOpts: { value: BulkPlan['comment']; text: string }[] = [
    { value: 'keep', text: 'Keep' },
    { value: 'remove', text: 'Remove a phrase' },
    { value: 'set', text: 'Replace' },
  ];

  constructor() {
    if (this.state.vehicles.all().length === 0) void this.state.vehicles.refresh();
    // a new list or page starts at its top
    effect(() => {
      this.state.page();
      this.state.sort();
      this.state.filter();
      this.state.selectedOnly();
      untracked(() => {
        const el = this.box()?.nativeElement;
        if (el) el.scrollTop = 0;
      });
    });
  }

  patch(p: Partial<TableFilter>): void {
    this.state.setFilter({ ...this.state.filter(), ...p });
  }

  clearFilter(): void {
    this.state.setFilter(EMPTY_TABLE_FILTER);
  }

  ariaSort(key: SortKey): 'ascending' | 'descending' | null {
    const s = this.state.sort();
    return s.key !== key ? null : s.dir === 1 ? 'ascending' : 'descending';
  }

  openEdit(): void {
    this.editCount.set(this.size());
    this.plan.set(EMPTY_PLAN);
    this.result.set(null);
    this.editOpen.set(true);
  }

  closeEdit(): void {
    this.editOpen.set(false);
    this.result.set(null);
  }

  setPlan(p: Partial<BulkPlan>): void {
    const cur = this.plan();
    // the phrase to remove is most likely the one the list is filtered by
    if (p.comment === 'remove' && !cur.commentText.trim()) p = { ...p, commentText: this.state.filter().comment.trim() };
    this.plan.set({ ...cur, ...p });
  }

  async apply(): Promise<void> {
    const edit = this.edit();
    if (!edit || this.app.running()) return;
    const r = await this.state.bulkEdit(edit);
    if (!r) return;
    this.result.set(r);
    setTimeout(() => document.getElementById('be-done')?.focus()); // the Apply button is gone
  }
}
