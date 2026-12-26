// The Table page: all vehicles as rows, found in steps (filter, then add to the selection), edited
// together (bulk edit) or exported as CSV / JSON.
import { Injectable, computed, inject, signal } from '@angular/core';

import { Api, errorMessage } from './api';
import { AppState } from './app-state';
import { downloadBlob } from './download';
import { EditorStore } from './editor';
import { statusAfterGtMark } from './gt';
import { itemCommands, splitKey } from './keys';
import { BulkEdit, BulkResult, ReviewStatus, VehicleSummary } from './models';
import { Notify } from './notify';
import { viewCommands } from './viewer';
import { EMPTY_FILTER, VehicleFilter, VehicleStore, effectiveClass, facetCounts, matches } from './vehicles';

/** The chips and the id search of the vehicle list, plus text in the review comment and the GT. */
export interface TableFilter extends VehicleFilter {
  /** Part of `review_comment` (any case). */
  comment: string;
  /** Part of `gt_axle_space` (the verbatim database value). */
  gtText: string;
}

export const EMPTY_TABLE_FILTER: TableFilter = { ...EMPTY_FILTER, comment: '', gtText: '' };

/** The chip part of a table filter (as the filter chips take it). */
export function chipFilter(f: TableFilter): VehicleFilter {
  const { comment: _comment, gtText: _gtText, ...chips } = f;
  return chips;
}

/** The text filters only (comment, GT text). */
export function textMatches(v: VehicleSummary, f: Pick<TableFilter, 'comment' | 'gtText'>): boolean {
  const has = (value: string | null, part: string) => !part || (value ?? '').toLowerCase().includes(part.toLowerCase());
  return has(v.review_comment, f.comment.trim()) && has(v.gt_axle_space, f.gtText.trim());
}

export function tableMatches(v: VehicleSummary, f: TableFilter): boolean {
  return matches(v, chipFilter(f)) && textMatches(v, f);
}

// --- sorting and pages ------------------------------------------------------------------------

export type SortKey =
  | 'id' | 'day' | 'source' | 'class' | 'weight' | 'speed' | 'label' | 'axles' | 'gt_axle_space' | 'gt_state'
  | 'gt_incorrect' | 'depends' | 'review' | 'comment' | 'reviewed_at' | 'updated_at';

export interface Sort {
  key: SortKey;
  /** 1 ascending, -1 descending. */
  dir: 1 | -1;
}

type Value = string | number | null;

function sortValue(v: VehicleSummary, key: SortKey): Value {
  switch (key) {
    case 'id': return splitKey(v.id).id;
    case 'day': return v.day;
    case 'source': return v.data_source_identifier;
    case 'class': return effectiveClass(v);
    case 'weight': return v.total_weight;
    case 'speed': return v.speed;
    case 'label': return v.label_state;
    case 'axles': return v.axle_count * 100 + v.lift_axle_count;
    case 'gt_axle_space': return v.gt_axle_space;
    case 'gt_state': return v.gt_state;
    case 'gt_incorrect': return v.gt_incorrect;
    case 'depends': return v.prelabel_depends_on_gt ? 1 : 0;
    case 'review': return v.review_status;
    case 'comment': return v.review_comment || null;
    case 'reviewed_at': return v.reviewed_at;
    case 'updated_at': return v.updated_at;
  }
}

/** Rows sorted by `sort` (empty values last either way; ties by key). */
export function sortRows(rows: readonly VehicleSummary[], sort: Sort): VehicleSummary[] {
  const decorated = rows.map((v) => ({ v, k: sortValue(v, sort.key) }));
  decorated.sort((a, b) => {
    if (a.k === null || b.k === null) {
      if (a.k !== b.k) return a.k === null ? 1 : -1;
    } else if (a.k !== b.k) {
      const c = typeof a.k === 'number' && typeof b.k === 'number' ? a.k - b.k : String(a.k).localeCompare(String(b.k));
      if (c !== 0) return c * sort.dir;
    }
    return a.v.id.localeCompare(b.v.id);
  });
  return decorated.map((d) => d.v);
}

/** Click on a column header: that column ascending, or the other way round if it is the current one. */
export function nextSort(cur: Sort, key: SortKey): Sort {
  return cur.key === key ? { key, dir: cur.dir === 1 ? -1 : 1 } : { key, dir: 1 };
}

export const PAGE_SIZE = 200;

/** Where a table row opens its vehicle: the labeling view or the viewer. */
export function rowLink(key: string, viewer: boolean): (string | number)[] {
  return viewer ? viewCommands(key, null) : itemCommands(key, null);
}

export function pageCount(rows: number, size = PAGE_SIZE): number {
  return Math.max(1, Math.ceil(rows / size));
}

export function pageOf<T>(rows: readonly T[], page: number, size = PAGE_SIZE): T[] {
  const p = Math.min(Math.max(0, page), pageCount(rows.length, size) - 1);
  return rows.slice(p * size, (p + 1) * size);
}

// --- selection ----------------------------------------------------------------------------------

export function addAll(sel: ReadonlySet<string>, ids: readonly string[]): Set<string> {
  return new Set([...sel, ...ids]);
}

export function removeAll(sel: ReadonlySet<string>, ids: readonly string[]): Set<string> {
  const drop = new Set(ids);
  return new Set([...sel].filter((id) => !drop.has(id)));
}

/** The selection intersected with `ids`. */
export function keepOnly(sel: ReadonlySet<string>, ids: readonly string[]): Set<string> {
  return new Set(ids.filter((id) => sel.has(id)));
}

/** The ids from `from` to `to` (either order) in `rows`; just `to` if `from` is not in them. */
export function rangeIds(rows: readonly VehicleSummary[], from: string | null, to: string): string[] {
  const j = rows.findIndex((v) => v.id === to);
  const i = from === null ? -1 : rows.findIndex((v) => v.id === from);
  if (i < 0 || j < 0) return [to];
  return rows.slice(Math.min(i, j), Math.max(i, j) + 1).map((v) => v.id);
}

// --- export ---------------------------------------------------------------------------------------

/** One exported row: the vehicle (day, id) and its summary fields. */
export interface ExportRow {
  day: string;
  vehicle_id: string;
  /** The weighing station's class (transform.json), verbatim. */
  vehicle_class: string | null;
  /** A person's class decision: the class, where it came from (prelabeler: the proposal accepted), why. */
  vehicle_class_set: string | null;
  vehicle_class_by: string | null;
  vehicle_class_reason: string;
  /** The class of the proposal file. */
  vehicle_class_proposal: string | null;
  total_weight: number | null;
  speed: number | null;
  data_source_identifier: string | null;
  label_state: string;
  axle_count: number;
  lift_axle_count: number;
  uncertain_axle_count: number;
  uncertain_lift_count: number;
  uncertain_checked: boolean;
  gt_axle_space: string | null;
  gt_state: string;
  gt_incorrect: string | null;
  gt_incorrect_reason: string;
  prelabel_depends_on_gt: boolean;
  review_status: string;
  review_comment: string;
  reviewed_at: string | null;
  updated_at: string | null;
  has_pcd: boolean;
  has_prelabel: boolean;
  prelabel_updated: boolean;
  stale: boolean | null;
  error: string | null;
  frames_labeled: number;
  frames_reviewed: number;
}

export function exportRow(v: VehicleSummary): ExportRow {
  const { day, id } = splitKey(v.id);
  return {
    day, vehicle_id: id, vehicle_class: v.vehicle_class, vehicle_class_set: v.vehicle_class_set,
    vehicle_class_by: v.vehicle_class_by, vehicle_class_reason: v.vehicle_class_reason,
    vehicle_class_proposal: v.vehicle_class_proposal, total_weight: v.total_weight, speed: v.speed,
    data_source_identifier: v.data_source_identifier, label_state: v.label_state,
    axle_count: v.axle_count, lift_axle_count: v.lift_axle_count,
    uncertain_axle_count: v.uncertain_axle_count, uncertain_lift_count: v.uncertain_lift_count,
    uncertain_checked: v.uncertain_checked,
    gt_axle_space: v.gt_axle_space, gt_state: v.gt_state, gt_incorrect: v.gt_incorrect,
    gt_incorrect_reason: v.gt_incorrect_reason, prelabel_depends_on_gt: v.prelabel_depends_on_gt,
    review_status: v.review_status, review_comment: v.review_comment, reviewed_at: v.reviewed_at,
    updated_at: v.updated_at, has_pcd: v.has_pcd, has_prelabel: v.has_prelabel,
    prelabel_updated: v.prelabel_updated, stale: v.stale, error: v.error,
    frames_labeled: v.frames_labeled, frames_reviewed: v.frames_reviewed,
  };
}

function csvField(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180: a header line, comma-separated, CRLF line ends, quoted where needed; null is empty. */
export function toCsv(rows: readonly ExportRow[]): string {
  const columns = Object.keys(exportRow(EXAMPLE_SUMMARY)) as (keyof ExportRow)[];
  const lines = [columns.join(','), ...rows.map((r) => columns.map((c) => csvField(r[c])).join(','))];
  return lines.join('\r\n') + '\r\n';
}

export function toJson(rows: readonly ExportRow[]): string {
  return JSON.stringify(rows, null, 2) + '\n';
}

/** `axel-labler-vehicles-20000101-120000.csv` (local time). */
export function exportFileName(ext: 'csv' | 'json', now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `axel-labler-vehicles-${stamp}.${ext}`;
}

/** Only for the column order of the CSV. */
const EXAMPLE_SUMMARY: VehicleSummary = {
  id: '/', day: '', frame_index: null, selected: null, has_pcd: false, has_prelabel: false, axle_count: 0,
  lift_axle_count: 0, uncertain_axle_count: 0, uncertain_lift_count: 0, uncertain_checked: false,
  label_state: 'none', prelabel_updated: false, review_status: 'unreviewed', gt_state: 'missing',
  stale: null, updated_at: null, error: null, frames_labeled: 0, frames_reviewed: 0, vehicle_class: null,
  vehicle_class_set: null, vehicle_class_by: null, vehicle_class_reason: '', vehicle_class_proposal: null,
  vehicle_class_proposal_reason: '', vehicle_class_proposal_open: false, total_weight: null, speed: null, data_source_identifier: null, gt_incorrect: null, gt_incorrect_reason: '', prelabel_depends_on_gt: false, gt_axle_space: null, review_comment: '',
  reviewed_at: null,
};

// --- bulk edit ------------------------------------------------------------------------------------

/** The choices of the bulk edit dialog. */
export interface BulkPlan {
  mark: 'keep' | 'mark' | 'remove';
  status: ReviewStatus | 'keep';
  comment: 'keep' | 'remove' | 'set';
  commentText: string;
}

export const EMPTY_PLAN: BulkPlan = { mark: 'keep', status: 'keep', comment: 'keep', commentText: '' };

/** The request for the plan, or null if it changes nothing. */
export function bulkEditOf(plan: BulkPlan, ids: readonly string[]): BulkEdit | null {
  const edit: BulkEdit = { ids: [...ids] };
  if (plan.mark !== 'keep') edit.ground_truth_incorrect = plan.mark === 'mark';
  if (plan.status !== 'keep') edit.review_status = plan.status;
  if (plan.comment === 'remove' && plan.commentText.trim()) edit.comment_remove = plan.commentText.trim();
  if (plan.comment === 'set') edit.comment_set = plan.commentText.trim();
  const changes = Object.keys(edit).length > 1;
  return changes && ids.length > 0 ? edit : null;
}

/** What the plan will do to the rows: how many become Not OK by marking, how many can't be marked. */
export function bulkPreview(plan: BulkPlan, rows: readonly VehicleSummary[]): { notOk: number; noGt: number } {
  let notOk = 0;
  let noGt = 0;
  if (plan.mark !== 'mark') return { notOk, noGt };
  for (const v of rows) {
    if (v.gt_axle_space === null) {
      noGt++;
      continue;
    }
    const status = plan.status === 'keep' ? v.review_status : plan.status;
    // a reviewer's mark is kept as it is; the prelabeler's is confirmed (the rule applies)
    if (v.gt_incorrect !== 'user' && statusAfterGtMark(status, v.prelabel_depends_on_gt) !== status) notOk++;
  }
  return { notOk, noGt };
}

/** Let the browser save `text` as a file. */
function download(text: string, name: string, type: string): void {
  downloadBlob(new Blob([text], { type }), name);
}

// --- the page state ---------------------------------------------------------------------------------

/** What the table shows, and the selection; kept while the labeling view is open in between. */
@Injectable({ providedIn: 'root' })
export class TableState {
  private readonly api = inject(Api);
  private readonly app = inject(AppState);
  private readonly ed = inject(EditorStore);
  private readonly notify = inject(Notify);
  readonly vehicles = inject(VehicleStore);

  readonly filter = signal<TableFilter>(EMPTY_TABLE_FILTER);
  readonly sort = signal<Sort>({ key: 'id', dir: 1 });
  readonly page = signal(0);
  readonly selected = signal<ReadonlySet<string>>(new Set());
  /** List the selection (all of it, the filter is not applied) instead of the filter's rows. */
  readonly selectedOnly = signal(false);
  /** The last row clicked, for shift-click ranges. */
  private anchor: string | null = null;

  /** The rows that match the filter. */
  readonly matching = computed(() => {
    const f = this.filter();
    return this.vehicles.all().filter((v) => tableMatches(v, f));
  });
  /** The rows the table lists (all pages), in order. */
  readonly shown = computed(() => {
    const sel = this.selected();
    const rows = this.selectedOnly() ? this.vehicles.all().filter((v) => sel.has(v.id)) : this.matching();
    return sortRows(rows, this.sort());
  });
  readonly pages = computed(() => pageCount(this.shown().length));
  readonly pageRows = computed(() => pageOf(this.shown(), this.page()));
  /** The selected vehicles (that still exist), in the table's order. */
  readonly selectedRows = computed(() => {
    const sel = this.selected();
    return sortRows(this.vehicles.all().filter((v) => sel.has(v.id)), this.sort());
  });
  /** Selected vehicles the filter does not match. */
  readonly hiddenSelected = computed(() => {
    const f = this.filter();
    return this.selectedRows().filter((v) => !tableMatches(v, f)).length;
  });
  /** The chip counts, with the text filters applied. */
  readonly counts = computed(() => {
    const f = this.filter();
    const rows = this.vehicles.all().filter((v) => textMatches(v, f));
    return facetCounts(rows, chipFilter(f), this.vehicles.options());
  });

  setFilter(f: TableFilter): void {
    this.filter.set(f);
    this.page.set(0);
  }

  /** New chips from the filter chips (the text filters stay). */
  setChips(chips: VehicleFilter): void {
    this.setFilter({ ...this.filter(), ...chips });
  }

  setSort(key: SortKey): void {
    this.sort.update((s) => nextSort(s, key));
    this.page.set(0);
  }

  setPage(page: number): void {
    this.page.set(Math.min(Math.max(0, page), this.pages() - 1));
  }

  setSelectedOnly(on: boolean): void {
    this.selectedOnly.set(on);
    this.page.set(0);
  }

  /** A row's checkbox; with shift, every row from the last one clicked takes its new state. */
  toggle(id: string, shift = false): void {
    const on = !this.selected().has(id);
    const ids = shift ? rangeIds(this.shown(), this.anchor, id) : [id];
    this.selected.update((s) => (on ? addAll(s, ids) : removeAll(s, ids)));
    this.anchor = id;
  }

  /** The rows of this page: all selected if not, else none. */
  togglePage(): void {
    const ids = this.pageRows().map((v) => v.id);
    const all = ids.length > 0 && ids.every((id) => this.selected().has(id));
    this.selected.update((s) => (all ? removeAll(s, ids) : addAll(s, ids)));
  }

  addShown(): void {
    this.selected.update((s) => addAll(s, this.shown().map((v) => v.id)));
  }

  removeShown(): void {
    this.selected.update((s) => removeAll(s, this.shown().map((v) => v.id)));
  }

  keepShown(): void {
    this.selected.update((s) => keepOnly(s, this.matching().map((v) => v.id)));
  }

  clearSelection(): void {
    this.selected.set(new Set());
    this.selectedOnly.set(false);
    this.anchor = null;
  }

  /** After a bulk edit: only the vehicles it failed on stay selected. */
  keepFailed(r: BulkResult): void {
    this.selected.update((s) => keepOnly(s, r.failed.map((f) => f.id)));
    if (this.selected().size === 0) this.selectedOnly.set(false);
    this.anchor = null;
  }

  /** The rows an export takes: the selection if there is one, else the rows listed. */
  readonly exportRows = computed(() => (this.selected().size ? this.selectedRows() : this.shown()));

  download(kind: 'csv' | 'json'): void {
    const rows = this.exportRows().map(exportRow);
    if (kind === 'csv') download(toCsv(rows), exportFileName('csv'), 'text/csv;charset=utf-8');
    else download(toJson(rows), exportFileName('json'), 'application/json');
  }

  /**
   * Apply a bulk edit to the selection; null if it failed as a whole. The vehicles it went through
   * on leave the selection.
   */
  async bulkEdit(edit: BulkEdit): Promise<BulkResult | null> {
    try {
      const r = await this.app.track('bulk_edit', () => this.api.bulkEdit(edit));
      for (const s of r.summaries) this.vehicles.upsert(s);
      this.keepFailed(r);
      // the labeling view holds an older copy of a vehicle that changed: read it again
      const open = this.ed.id();
      if (open && this.ed.frame() === null && !this.ed.dirty() && r.summaries.some((s) => s.id === open)) {
        void this.ed.reloadFromDisk();
      }
      return r;
    } catch (err) {
      this.notify.error(`Editing the vehicles failed: ${errorMessage(err)}`);
      return null;
    }
  }
}
