import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { VehicleSummary } from './models';
import {
  EMPTY_PLAN,
  EMPTY_TABLE_FILTER,
  PAGE_SIZE,
  TableFilter,
  TableState,
  addAll,
  bulkEditOf,
  bulkPreview,
  exportFileName,
  exportRow,
  keepOnly,
  nextSort,
  pageCount,
  pageOf,
  rangeIds,
  removeAll,
  rowLink,
  sortRows,
  tableMatches,
  toCsv,
  toJson,
} from './table';
import { VehicleStore } from './vehicles';

const DAY = '2000-01-01';

function vehicle(n: number, p: Partial<VehicleSummary> = {}): VehicleSummary {
  return {
    id: `${DAY}/veh-${String(n).padStart(4, '0')}`, day: DAY, frame_index: null, selected: null, has_pcd: true,
    has_prelabel: true, axle_count: 3, lift_axle_count: 0, uncertain_axle_count: 0, uncertain_lift_count: 0,
    uncertain_checked: false, label_state: 'prelabeled', prelabel_updated: false,
    review_status: 'unreviewed', gt_state: 'match', stale: null, updated_at: null, error: null, frames_labeled: 0,
    frames_reviewed: 0, vehicle_class: 'Lkw', vehicle_class_set: null, vehicle_class_by: null, vehicle_class_reason: '', vehicle_class_proposal: null,
    vehicle_class_proposal_reason: '', vehicle_class_proposal_open: false, total_weight: 18250, speed: 80.5, data_source_identifier: 'site-a',
    gt_incorrect: null, gt_incorrect_reason: '', prelabel_depends_on_gt: true,
    gt_axle_space: '0;411;133', review_comment: '', reviewed_at: null, ...p,
  };
}

const tf = (p: Partial<TableFilter>): TableFilter => ({ ...EMPTY_TABLE_FILTER, ...p });
const ids = (rows: VehicleSummary[]) => rows.map((v) => v.id.slice(-1));

describe('table filter', () => {
  it('adds comment and GT text to the chips (any case)', () => {
    const a = vehicle(1, { review_status: 'bad_data', review_comment: 'Rain; Incorrect GT' });
    const b = vehicle(2, { review_status: 'bad_data', review_comment: 'smeared' });
    const c = vehicle(3, { review_comment: 'incorrect gt', gt_axle_space: '0;360' });
    const rows = [a, b, c];
    expect(ids(rows.filter((v) => tableMatches(v, tf({ comment: ' incorrect GT ' }))))).toEqual(['1', '3']);
    expect(ids(rows.filter((v) => tableMatches(v, tf({ comment: 'incorrect gt', review: ['bad_data'] }))))).toEqual(['1']);
    expect(ids(rows.filter((v) => tableMatches(v, tf({ gtText: '360' }))))).toEqual(['3']);
    expect(ids(rows.filter((v) => tableMatches(v, EMPTY_TABLE_FILTER)))).toEqual(['1', '2', '3']);
  });
});

describe('table row link', () => {
  it('opens the labeling view or the viewer', () => {
    expect(rowLink(`${DAY}/veh-0001`, false)).toEqual(['/v', DAY, 'veh-0001']);
    expect(rowLink(`${DAY}/veh-0001`, true)).toEqual(['/view', DAY, 'veh-0001']);
  });
});

describe('table order and pages', () => {
  it('sorts by a column, empty values last, ties by key', () => {
    const rows = [
      vehicle(1, { review_comment: 'b' }),
      vehicle(2, { review_comment: '' }),
      vehicle(3, { review_comment: 'a' }),
      vehicle(4, { review_comment: 'b' }),
    ];
    expect(ids(sortRows(rows, { key: 'comment', dir: 1 }))).toEqual(['3', '1', '4', '2']);
    expect(ids(sortRows(rows, { key: 'comment', dir: -1 }))).toEqual(['1', '4', '3', '2']);
    const axles = [vehicle(1, { axle_count: 10 }), vehicle(2, { axle_count: 9 })];
    expect(ids(sortRows(axles, { key: 'axles', dir: 1 }))).toEqual(['2', '1']); // numbers, not text
    const weights = [vehicle(1, { total_weight: 9500 }), vehicle(2, { total_weight: null }), vehicle(3, { total_weight: 12000 })];
    expect(ids(sortRows(weights, { key: 'weight', dir: 1 }))).toEqual(['1', '3', '2']);
    expect(ids(sortRows(weights, { key: 'weight', dir: -1 }))).toEqual(['3', '1', '2']);
    expect(nextSort({ key: 'id', dir: 1 }, 'id')).toEqual({ key: 'id', dir: -1 });
    expect(nextSort({ key: 'id', dir: -1 }, 'day')).toEqual({ key: 'day', dir: 1 });
  });

  it('pages the rows', () => {
    const rows = Array.from({ length: PAGE_SIZE + 5 }, (_, i) => i);
    expect(pageCount(0)).toBe(1);
    expect(pageCount(rows.length)).toBe(2);
    expect(pageOf(rows, 1)).toEqual([200, 201, 202, 203, 204]);
    expect(pageOf(rows, 9)).toEqual(pageOf(rows, 1)); // clamped
  });
});

describe('table selection', () => {
  it('adds, removes and intersects in steps', () => {
    let sel: Set<string> = new Set(['a']);
    sel = addAll(sel, ['b', 'c']);
    expect([...sel]).toEqual(['a', 'b', 'c']);
    expect([...removeAll(sel, ['b'])]).toEqual(['a', 'c']);
    expect([...keepOnly(sel, ['c', 'd', 'a'])]).toEqual(['c', 'a']);
  });

  it('takes the range between two rows', () => {
    const rows = [1, 2, 3, 4].map((n) => vehicle(n));
    expect(rangeIds(rows, rows[3].id, rows[1].id).map((id) => id.slice(-1))).toEqual(['2', '3', '4']);
    expect(rangeIds(rows, null, rows[1].id)).toEqual([rows[1].id]);
  });
});

describe('table export', () => {
  it('writes RFC 4180 CSV with a header and every summary field', () => {
    const v = vehicle(1, {
      review_comment: 'Rain, "heavy"\nlate', gt_incorrect: 'prelabeler', reviewed_at: null, vehicle_class_set: 'LkwAnh',
      vehicle_class_by: 'user', vehicle_class_reason: 'trailer', vehicle_class_proposal: 'Bus',
    });
    const csv = toCsv([exportRow(v)]);
    const [header, row, end] = csv.split('\r\n');
    expect(header.split(',').slice(0, 10)).toEqual([
      'day', 'vehicle_id', 'vehicle_class', 'vehicle_class_set', 'vehicle_class_by', 'vehicle_class_reason', 'vehicle_class_proposal',
      'total_weight', 'speed', 'data_source_identifier',
    ]);
    expect(header).toContain('gt_incorrect,gt_incorrect_reason,prelabel_depends_on_gt');
    expect(end).toBe('');
    expect(row.startsWith(`${DAY},veh-0001,Lkw,LkwAnh,user,trailer,Bus,18250,80.5,site-a,prelabeled,3,0,0,0,false,0;411;133,match,prelabeler,,true,unreviewed,"Rain, ""heavy""`)).toBe(true);
    expect(csv).toContain('late",,'); // the quoted comment, then an empty reviewed_at
    expect(header.split(',').length).toBe(Object.keys(exportRow(v)).length);
  });

  it('writes JSON rows and names the file by the time', () => {
    const rows = JSON.parse(toJson([exportRow(vehicle(7))]));
    expect(rows[0]).toMatchObject({ day: DAY, vehicle_id: 'veh-0007', gt_axle_space: '0;411;133', reviewed_at: null });
    expect(exportFileName('csv', new Date(2000, 0, 2, 3, 4, 5))).toBe('axel-labler-vehicles-20000102-030405.csv');
  });
});

describe('bulk edit plan', () => {
  it('builds the request, or none if nothing changes', () => {
    expect(bulkEditOf(EMPTY_PLAN, ['a'])).toBeNull();
    expect(bulkEditOf({ ...EMPTY_PLAN, comment: 'remove', commentText: '  ' }, ['a'])).toBeNull();
    expect(bulkEditOf({ ...EMPTY_PLAN, status: 'ok' }, [])).toBeNull();
    expect(bulkEditOf({ mark: 'mark', status: 'unreviewed', comment: 'remove', commentText: ' Incorrect GT ' }, ['a'])).toEqual({
      ids: ['a'], ground_truth_incorrect: true, review_status: 'unreviewed', comment_remove: 'Incorrect GT',
    });
    expect(bulkEditOf({ ...EMPTY_PLAN, mark: 'remove', comment: 'set', commentText: '' }, ['a'])).toEqual({
      ids: ['a'], ground_truth_incorrect: false, comment_set: '',
    });
  });

  it('tells how many become Not OK and how many have no GT', () => {
    const rows = [
      vehicle(1, { review_status: 'bad_data' }), // set to unreviewed first, then Not OK by the rule
      vehicle(2, { prelabel_depends_on_gt: false }),
      vehicle(3, { gt_incorrect: 'user' }), // marked already: kept as it is
      vehicle(4, { gt_axle_space: null }),
      vehicle(5, { gt_incorrect: 'prelabeler', review_status: 'ok' }), // a person confirms it
    ];
    const plan = { ...EMPTY_PLAN, mark: 'mark' as const, status: 'unreviewed' as const };
    expect(bulkPreview(plan, rows)).toEqual({ notOk: 2, noGt: 1 });
    expect(bulkPreview({ ...plan, status: 'keep' }, rows)).toEqual({ notOk: 1, noGt: 1 });
    expect(bulkPreview({ ...plan, mark: 'remove' }, rows)).toEqual({ notOk: 0, noGt: 0 });
  });
});

describe('TableState', () => {
  let state: TableState;
  let vehicles: VehicleStore;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    state = TestBed.inject(TableState);
    vehicles = TestBed.inject(VehicleStore);
    vehicles.all.set([
      vehicle(1, { review_status: 'bad_data', review_comment: 'Incorrect GT' }),
      vehicle(2, { review_status: 'bad_data', review_comment: 'smeared' }),
      vehicle(3, { review_comment: 'Incorrect GT' }),
      vehicle(4, { gt_state: 'count_mismatch' }),
    ]);
  });

  it('finds vehicles in steps and keeps the selection across filters', () => {
    state.setChips({ ...state.filter(), review: ['bad_data'] });
    state.setFilter({ ...state.filter(), comment: 'incorrect gt' });
    expect(ids(state.shown())).toEqual(['1']);
    state.addShown();
    state.setFilter({ ...EMPTY_TABLE_FILTER, gt: ['mismatch'] });
    state.addShown();
    expect([...state.selected()].map((id) => id.slice(-1))).toEqual(['1', '4']);
    expect(state.hiddenSelected()).toBe(1);
    state.setSelectedOnly(true);
    expect(ids(state.shown())).toEqual(['1', '4']);
    state.setSelectedOnly(false);
    state.keepShown();
    expect([...state.selected()].map((id) => id.slice(-1))).toEqual(['4']);
    // the export takes the selection, else the rows listed
    expect(state.exportRows().map((v) => v.id.slice(-1))).toEqual(['4']);
    state.clearSelection();
    expect(state.exportRows().length).toBe(1);
  });

  it('selects ranges with shift and whole pages', () => {
    state.toggle(vehicles.all()[0].id);
    state.toggle(vehicles.all()[2].id, true);
    expect(state.selected().size).toBe(3);
    state.togglePage();
    expect(state.selected().size).toBe(4);
    state.togglePage();
    expect(state.selected().size).toBe(0);
  });

  it('keeps only the failed vehicles selected after a bulk edit', () => {
    const [a, , c] = vehicles.all().map((v) => v.id);
    state.addShown();
    state.setSelectedOnly(true);
    state.keepFailed({ changed: 2, unchanged: 1, failed: [{ id: c, error: 'no GT' }], summaries: [] });
    expect([...state.selected()]).toEqual([c]);
    expect(state.selectedOnly()).toBe(true);
    state.keepFailed({ changed: 1, unchanged: 0, failed: [{ id: a, error: 'not selected' }], summaries: [] });
    expect(state.selected().size).toBe(0);
    expect(state.selectedOnly()).toBe(false);
  });

  it('counts the chips with the text filters applied', () => {
    state.setFilter({ ...EMPTY_TABLE_FILTER, comment: 'incorrect' });
    expect(state.counts().review['bad_data']).toBe(1);
    expect(state.counts().review['unreviewed']).toBe(1);
  });
});
