import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { VehicleSummary } from './models';
import {
  EMPTY_FILTER, FILTER_OPTIONS, VehicleFilter, VehicleStore, classOf, classTitle, effectiveClass, facetCounts, filterFromParams,
  filterToParams, groupFrames, keepChoice,
  matches, prelabelReplaceable, sameFilter, stepOrder, uncertainText, weightHint, weightText,
} from './vehicles';

function vehicle(id: string, p: Partial<VehicleSummary> = {}): VehicleSummary {
  return {
    id, day: '2000-01-01', frame_index: null, selected: null, has_pcd: true, has_prelabel: false, axle_count: 2,
    lift_axle_count: 0, uncertain_axle_count: 0, uncertain_lift_count: 0, uncertain_checked: false,
    label_state: 'edited', prelabel_updated: false, review_status: 'unreviewed',
    gt_state: 'missing', stale: null, updated_at: null, error: null, frames_labeled: 0, frames_reviewed: 0,
    vehicle_class: null, vehicle_class_set: null, vehicle_class_by: null, vehicle_class_reason: '', vehicle_class_proposal: null,
    vehicle_class_proposal_reason: '', vehicle_class_proposal_open: false, total_weight: null, speed: null, data_source_identifier: null, gt_incorrect: null,
    gt_incorrect_reason: '', prelabel_depends_on_gt: false, gt_axle_space: null,
    review_comment: '', reviewed_at: null, ...p,
  };
}

const f = (p: Partial<VehicleFilter>): VehicleFilter => ({ ...EMPTY_FILTER, ...p });

describe('vehicle filter', () => {
  it('ORs values within a category and ANDs the categories', () => {
    const ok = vehicle('a', { review_status: 'ok', gt_state: 'match' });
    const bad = vehicle('b', { review_status: 'not_ok', gt_state: 'gap_mismatch' });
    const open = vehicle('c', { gt_state: 'count_mismatch' });
    const either = f({ review: ['ok', 'not_ok'] });
    expect([ok, bad, open].filter((v) => matches(v, either)).map((v) => v.id)).toEqual(['a', 'b']);
    const mismatch = f({ gt: ['mismatch'] });
    expect([ok, bad, open].filter((v) => matches(v, mismatch)).map((v) => v.id)).toEqual(['b', 'c']);
    // a GT marked incorrect is not "off": it has a chip of its own
    const marked = vehicle('d', { gt_state: 'incorrect', gt_incorrect: 'user' });
    expect([ok, bad, open, marked].filter((v) => matches(v, mismatch)).map((v) => v.id)).toEqual(['b', 'c']);
    expect([ok, bad, open, marked].filter((v) => matches(v, f({ gt: ['incorrect'] }))).map((v) => v.id)).toEqual(['d']);
    const both = f({ review: ['ok', 'not_ok'], gt: ['mismatch'] });
    expect([ok, bad, open].filter((v) => matches(v, both)).map((v) => v.id)).toEqual(['b']);
    expect(matches(ok, EMPTY_FILTER)).toBe(true);
  });

  it('filters bad data and vehicles with labeled frames', () => {
    const bad = vehicle('a', { review_status: 'bad_data' });
    const framed = vehicle('b', { frames_labeled: 2, frames_reviewed: 1 });
    expect([bad, framed].filter((v) => matches(v, f({ review: ['bad_data'] }))).map((v) => v.id)).toEqual(['a']);
    expect([bad, framed].filter((v) => matches(v, f({ flag: ['frames'] }))).map((v) => v.id)).toEqual(['b']);
    expect(filterFromParams((k) => (k === 'review' ? 'bad_data,nope' : null)).review).toEqual(['bad_data']);
  });

  it('filters uncertain axles and the reviewed vehicles not checked for them', () => {
    const axle = vehicle('a', { uncertain_axle_count: 1, review_status: 'ok', uncertain_checked: true });
    const lift = vehicle('b', { uncertain_lift_count: 2, review_status: 'unreviewed' });
    const old = vehicle('c', { review_status: 'ok' });
    const fresh = vehicle('d');
    const all = [axle, lift, old, fresh];
    const ids = (flag: VehicleFilter['flag']) => all.filter((v) => matches(v, f({ flag }))).map((v) => v.id);
    expect(ids(['uncertain_axle'])).toEqual(['a']);
    expect(ids(['uncertain_lift'])).toEqual(['b']);
    expect(ids(['uncertain_axle', 'uncertain_lift'])).toEqual(['a', 'b']);
    expect(ids(['uncertain_unchecked'])).toEqual(['c']);
    expect(uncertainText(lift)).toBe('2 uncertain');
    expect(uncertainText(old)).toBeNull();
  });

  it('hides vehicles without a PCD unless the no_pcd flag is chosen', () => {
    const orphan = vehicle('x', { has_pcd: false, lift_axle_count: 1 });
    expect(matches(orphan, EMPTY_FILTER)).toBe(false);
    expect(matches(orphan, f({ flag: ['lift'] }))).toBe(false);
    expect(matches(orphan, f({ flag: ['no_pcd'] }))).toBe(true);
    expect(matches(vehicle('y'), f({ flag: ['no_pcd'] }))).toBe(false);
    expect(matches(vehicle('y', { lift_axle_count: 1 }), f({ flag: ['no_pcd', 'lift'] }))).toBe(true);
  });

  it('filters by vehicle class; no class, unknown classes, Phantom and Sonstige count as none', () => {
    const truck = vehicle('a', { vehicle_class: 'LkwAnh' });
    const car = vehicle('b', { vehicle_class: 'Pkw' });
    const unknown = vehicle('c', { vehicle_class: 'Moped' });
    const none = vehicle('d');
    const phantom = vehicle('e', { vehicle_class: 'Phantom' });
    const other = vehicle('f', { vehicle_class: 'Sonstige' });
    const all = [truck, car, unknown, none, phantom, other];
    expect(all.map(classOf)).toEqual(['LkwAnh', 'Pkw', 'none', 'none', 'none', 'none']);
    expect(all.filter((v) => matches(v, f({ class: ['LkwAnh', 'Pkw'] }))).map((v) => v.id)).toEqual(['a', 'b']);
    expect(all.filter((v) => matches(v, f({ class: ['none'] }))).map((v) => v.id)).toEqual(['c', 'd', 'e', 'f']);
    const both = f({ class: ['Pkw'], review: ['ok'] });
    expect(matches(car, both)).toBe(false);
    expect(matches({ ...car, review_status: 'ok' }, both)).toBe(true);
    const params = filterToParams(f({ class: ['Sattelkraftfahrzeuge', 'none'] }));
    expect(params['class']).toBe('Sattelkraftfahrzeuge,none');
    expect(filterFromParams((k) => (k === 'class' ? 'Lkw,Moped,Lkw' : null)).class).toEqual(['Lkw']);
    // saved filters and old URLs with the merged classes
    expect(filterFromParams((k) => (k === 'class' ? 'Phantom,Sonstige,Lkw' : null)).class).toEqual(['none', 'Lkw']);
    expect(filterFromParams((k) => (k === 'review' ? 'Phantom' : null)).review).toEqual([]);
  });

  it('filters by the class in effect and by the class check', () => {
    const open = vehicle('a', { vehicle_class: 'Lkw', vehicle_class_proposal: 'LkwAnh', vehicle_class_proposal_open: true });
    const corrected = vehicle('b', {
      vehicle_class: 'Lkw', vehicle_class_set: 'LkwAnh', vehicle_class_by: 'prelabeler', vehicle_class_proposal: 'LkwAnh',
    });
    const kept = vehicle('c', { vehicle_class: 'Lkw', vehicle_class_set: 'Lkw', vehicle_class_by: 'user', vehicle_class_proposal: 'Bus' });
    const phantom = vehicle('d', { vehicle_class: 'Pkw', vehicle_class_set: 'Phantom', vehicle_class_by: 'user' });
    const plain = vehicle('e', { vehicle_class: 'Bus' });
    const agrees = vehicle('f', { vehicle_class: 'Lkw', vehicle_class_proposal: 'Lkw' });
    const all = [open, corrected, kept, phantom, plain, agrees];
    const ids = (p: Partial<VehicleFilter>) => all.filter((v) => matches(v, f(p))).map((v) => v.id);
    expect(effectiveClass(corrected)).toBe('LkwAnh');
    expect(ids({ class: ['LkwAnh'] })).toEqual(['b']);
    expect(ids({ class: ['Lkw'] })).toEqual(['a', 'c', 'f']);
    expect(ids({ class: ['none'] })).toEqual(['d']); // Phantom counts as unknown
    expect(ids({ classCheck: ['undecided'] })).toEqual(['a', 'e', 'f']);
    expect(ids({ classCheck: ['open'] })).toEqual(['a']);
    expect(ids({ classCheck: ['corrected'] })).toEqual(['b', 'd']);
    expect(ids({ classCheck: ['confirmed'] })).toEqual(['c']);
    expect(ids({ proposal: ['agrees'] })).toEqual(['f']);
    expect(ids({ proposal: ['differs'] })).toEqual(['a', 'b', 'c']);
    expect(ids({ proposal: ['none'] })).toEqual(['d', 'e']);
    // a group of its own: ANDed with the class check
    expect(ids({ classCheck: ['undecided'], proposal: ['agrees'] })).toEqual(['f']);
    expect(ids({ classCheck: ['undecided'], proposal: ['differs'] })).toEqual(['a']);
    expect(classTitle(corrected)).toContain('weighing station: Lkw, set by the accepted proposal');
    expect(filterFromParams((k) => (k === 'classCheck' ? 'open,nope' : null)).classCheck).toEqual(['open']);
  });

  it('round-trips through URL parameters and drops unknown values', () => {
    const filter = f({ search: 'ab', review: ['unreviewed', 'not_ok'], flag: ['no_pcd'] });
    const params = filterToParams(filter);
    expect(params).toEqual({
      search: 'ab', days: null, class: null, classCheck: null, proposal: null, review: 'unreviewed,not_ok', label: null, gt: null,
      flag: 'no_pcd',
    });
    expect(filterFromParams((k) => params[k] ?? null)).toEqual(filter);
    const old = { label: 'labeled', gt: 'match,nope,match', review: '' } as Record<string, string>;
    expect(filterFromParams((k) => old[k] ?? null)).toEqual(f({ gt: ['match'] }));
    // the class check `differs` moved to the proposal group
    const moved = { classCheck: 'undecided,differs', proposal: 'differs' } as Record<string, string>;
    expect(filterFromParams((k) => moved[k] ?? null)).toEqual(f({ classCheck: ['undecided'], proposal: ['differs'] }));
  });

  it('filters by day; the URL keeps only YYYY-MM-DD values', () => {
    const a = vehicle('2000-01-01/a', { day: '2000-01-01' });
    const b = vehicle('2000-01-02/b', { day: '2000-01-02' });
    expect([a, b].filter((v) => matches(v, f({ days: ['2000-01-02'] }))).map((v) => v.id)).toEqual(['2000-01-02/b']);
    expect(filterToParams(f({ days: ['2000-01-01', '2000-01-02'] }))['days']).toBe('2000-01-01,2000-01-02');
    expect(filterFromParams((k) => (k === 'days' ? '2000-01-02,yesterday,2000-1-1' : null)).days).toEqual(['2000-01-02']);
  });

  it('compares filters by their values, in any order', () => {
    const a = f({ review: ['unreviewed', 'ok'], label: ['prelabeled'] });
    expect(sameFilter(a, f({ label: ['prelabeled'], review: ['ok', 'unreviewed'] }))).toBe(true);
    expect(sameFilter(a, f({ review: ['unreviewed', 'ok'] }))).toBe(false);
    expect(sameFilter(a, f({ review: ['unreviewed', 'not_ok'], label: ['prelabeled'] }))).toBe(false);
    expect(sameFilter(a, { ...a, search: 'x' })).toBe(false);
    expect(sameFilter(EMPTY_FILTER, f({}))).toBe(true);
  });
});

describe('frame tree', () => {
  const frame = (n: number, point_count: number | null, selected = false, has_pcd = true) =>
    vehicle('v', { frame_index: n, point_count, selected, has_pcd });

  it('keeps selected frames and those with enough points, most points first, and steps through them', () => {
    const g = groupFrames(
      [frame(1005, 2500), frame(1002, 150, true), frame(1001, 3000, false, false), frame(1003, 1999),
        frame(1004, null), frame(1006, 1999)],
      2000,
    );
    expect(g.good.map((f) => f.frame_index)).toEqual([1001, 1005, 1002]); // 1002: selected, despite its count
    expect(g.rest.map((f) => f.frame_index)).toEqual([1003, 1006, 1004]); // ties by frame, unknown last
    expect(stepOrder(g, false)).toEqual([null, 1005, 1002]); // 1001 has no PCD
    expect(stepOrder(g, true)).toEqual([null, 1005, 1002, 1003, 1006, 1004]);
    expect(stepOrder(groupFrames([], 2000), false)).toEqual([null]);
  });
});

describe('VehicleStore', () => {
  let store: VehicleStore;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    store = TestBed.inject(VehicleStore);
    store.all.set([
      vehicle('a', { review_status: 'ok' }),
      vehicle('b', { has_pcd: false }),
      vehicle('c'),
      vehicle('d', { has_pcd: false, review_status: 'ok' }),
    ]);
  });

  it('navigates over the visible vehicles only', () => {
    expect(store.filtered().map((v) => v.id)).toEqual(['a', 'c']);
    expect(store.neighbour('a', 1)).toBe('c');
    expect(store.neighbour('c', -1)).toBe('a');
    expect(store.neighbour('c', 1)).toBeNull();
    expect(store.neighbour(null, 1)).toBe('a');
  });

  it('counts hidden vehicles and facets', () => {
    expect(store.withPcd()).toBe(2);
    expect(store.hiddenNoPcd()).toBe(2);
    expect(store.facetCounts().review['ok']).toBe(1);
    expect(store.facetCounts().flag['no_pcd']).toBe(2);
    store.filter.set(f({ flag: ['no_pcd'] }));
    expect(store.hiddenNoPcd()).toBe(0);
    expect(store.filtered().map((v) => v.id)).toEqual(['b', 'd']);
    expect(store.facetCounts().review['ok']).toBe(1);
  });

  it('lists the days and counts them', () => {
    expect(store.days()).toEqual(['2000-01-01']);
    store.all.update((list) => [...list, vehicle('2000-01-02/e', { day: '2000-01-02' })]);
    expect(store.days()).toEqual(['2000-01-01', '2000-01-02']);
    expect(store.facetCounts().days).toEqual({ '2000-01-01': 2, '2000-01-02': 1 }); // a, c (b, d: no PCD)
    store.filter.set(f({ days: ['2000-01-02'] }));
    expect(store.filtered().map((v) => v.id)).toEqual(['2000-01-02/e']);
  });
});

describe('prelabelReplaceable', () => {
  it('takes untouched label files whose prelabel changed', () => {
    const base = { label_state: 'prelabeled', prelabel_updated: true } as const;
    expect(prelabelReplaceable(vehicle('a', base))).toBe(true);
    expect(prelabelReplaceable(vehicle('a', { ...base, prelabel_updated: false }))).toBe(false);
    expect(prelabelReplaceable(vehicle('a', { ...base, label_state: 'edited' }))).toBe(false);
    expect(prelabelReplaceable(vehicle('a', { ...base, review_status: 'ok' }))).toBe(false);
    expect(prelabelReplaceable(vehicle('a', { ...base, review_comment: 'x' }))).toBe(false);
    expect(prelabelReplaceable(vehicle('a', { ...base, gt_incorrect: 'user' }))).toBe(false);
    expect(prelabelReplaceable(vehicle('a', { ...base, gt_incorrect: 'prelabeler' }))).toBe(true);
    expect(prelabelReplaceable(vehicle('a', { ...base, uncertain_checked: true }))).toBe(false);
    expect(prelabelReplaceable(vehicle('a', { ...base, has_pcd: false }))).toBe(false);
  });
});

describe('facetCounts', () => {
  it('counts each chip with the other categories as they are', () => {
    const all = [
      vehicle('a', { review_status: 'ok', gt_state: 'match' }),
      vehicle('b', { review_status: 'unreviewed', gt_state: 'match' }),
      vehicle('c', { review_status: 'unreviewed', gt_state: 'gap_mismatch' }),
    ];
    const options = { ...FILTER_OPTIONS, days: ['2000-01-01'] };
    const counts = facetCounts(all, f({ gt: ['match'] }), options);
    expect(counts.review).toMatchObject({ ok: 1, unreviewed: 1, bad_data: 0 });
    // within its own category a chip counts as if it were the only one chosen
    expect(counts.gt).toMatchObject({ match: 2, mismatch: 1 });
    expect(counts.days).toEqual({ '2000-01-01': 2 });
  });
});

describe('keepChoice', () => {
  it('keeps the DB class of an undecided vehicle, the main button without a proposal', () => {
    const k = keepChoice(vehicle('a', { vehicle_class: 'Lkw' }));
    expect(k).toMatchObject({ cls: 'Lkw', tag: 'DB', save: true, primary: true, label: 'Keep Lkw', text: 'Keep Lkw' });
  });

  it('keeps a DB class no button stands for verbatim', () => {
    expect(keepChoice(vehicle('a', { vehicle_class: 'Sonstige' }))).toMatchObject({ cls: 'Sonstige', tag: 'DB', save: true, label: 'Keep Sonstige' });
  });

  it('is not the main button while a proposal is open', () => {
    const k = keepChoice(vehicle('a', { vehicle_class: 'Lkw', vehicle_class_proposal: 'LkwAnh', vehicle_class_proposal_open: true }));
    expect(k).toMatchObject({ cls: 'Lkw', tag: 'DB', save: true, primary: false, text: 'Keep Lkw, not Lkw+A' });
  });

  it('only goes on for a decided vehicle, unless a newer proposal is open', () => {
    const decided = { vehicle_class: 'Lkw', vehicle_class_set: 'LkwAnh', vehicle_class_by: 'prelabeler' } as const;
    expect(keepChoice(vehicle('a', decided))).toMatchObject({ cls: 'LkwAnh', tag: 'Decided', save: false, primary: false, label: 'Keep Lkw+A' });
    const k = keepChoice(vehicle('a', { ...decided, vehicle_class_proposal: 'Sattelkraftfahrzeuge', vehicle_class_proposal_open: true }));
    expect(k).toMatchObject({ cls: 'LkwAnh', tag: 'Decided', save: true, primary: false });
  });

  it('has nothing to keep without a class or a vehicle', () => {
    expect(keepChoice(vehicle('a'))).toBeNull();
    expect(keepChoice(null)).toBeNull();
  });
});

describe('weight', () => {
  it('formats kg', () => {
    expect(weightText(12340.4)).toBe('12,340 kg');
    expect(weightText(null)).toBe('');
  });

  it('hints above the usual maximum of the class only', () => {
    expect(weightHint(3500, 'Pkw')).toBeNull();
    expect(weightHint(3501, 'Pkw')?.badge).toBe('Over 3.5 t');
    expect(weightHint(3600, 'Lieferwagen')?.text).toContain('truck cab or a trailer');
    expect(weightHint(7000, 'PkwAnh')).toBeNull();
    expect(weightHint(7001, 'PkwAnh')?.badge).toBe('Over 7 t');
    expect(weightHint(20000, 'Lkw')).toBeNull();
    expect(weightHint(45000, 'Sattelkraftfahrzeuge')?.text).toContain('overload or a wrong reading');
    // up to 3.5 t proves nothing: no hint for a light Lkw
    expect(weightHint(2900, 'Lkw')).toBeNull();
  });

  it('has no hint without a weight or for classes without a maximum', () => {
    expect(weightHint(null, 'Pkw')).toBeNull();
    expect(weightHint(9000, 'Phantom')).toBeNull();
    expect(weightHint(9000, 'Sonstige')).toBeNull();
    expect(weightHint(9000, null)).toBeNull();
  });
});
