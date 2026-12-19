import {
  EDIT_SCOPES,
  EditDraft,
  DEAD_PX,
  badDataReasons,
  findEditScope,
  lockAxis,
  moveAxles,
  parseEditPrefs,
  serializeEditPrefs,
} from './edit';
import { newAxleAt } from './editor';
import { EditAxle, LabelAxle, VehicleSummary } from './models';
import { EMPTY_FILTER, matches } from './vehicles';

const axle = (y: number, extra: Partial<LabelAxle> = {}): LabelAxle => ({
  type: 'axle', y, z: 0.5, radius: 0.5, x_min: 0.1, x_max: 0.4, prelabel_index: null, uncertain_axle: false, uncertain_lift: false, ...extra,
});
const keyed = (key: number, y: number): EditAxle => ({ ...axle(y), key });

describe('edit scopes', () => {
  it('split the Not OK vehicles: a wrong GT goes to Fix bad GT', () => {
    const notOk = findEditScope('fix-not-ok')!;
    const badGt = findEditScope('fix-bad-gt')!;
    expect([notOk.move, badGt.move]).toEqual(['all', 'one']);
    const v = (gt: 'match' | 'incorrect', review: 'not_ok' | 'unreviewed') =>
      ({ has_pcd: true, gt_state: gt, review_status: review }) as Parameters<typeof matches>[0];
    expect(matches(v('match', 'not_ok'), notOk.filter)).toBe(true);
    expect(matches(v('incorrect', 'not_ok'), notOk.filter)).toBe(false);
    expect(matches(v('incorrect', 'not_ok'), badGt.filter)).toBe(true);
    expect(matches(v('incorrect', 'unreviewed'), badGt.filter)).toBe(true);
    expect(matches(v('match', 'unreviewed'), badGt.filter)).toBe(false);
  });

  it('check the reviewed vehicles not checked yet, and review the marked ones', () => {
    const check = findEditScope('check-uncertain')!;
    const marked = findEditScope('review-uncertain')!;
    expect([check.move, marked.move]).toEqual(['one', 'one']);
    const v = (p: Partial<VehicleSummary>) =>
      ({ has_pcd: true, review_status: 'ok', uncertain_axle_count: 0, uncertain_lift_count: 0, uncertain_checked: false, ...p }) as VehicleSummary;
    expect(matches(v({}), check.filter)).toBe(true);
    expect(matches(v({ uncertain_checked: true }), check.filter)).toBe(false);
    expect(matches(v({ review_status: 'not_ok' }), check.filter)).toBe(false);
    expect(matches(v({}), marked.filter)).toBe(false);
    expect(matches(v({ uncertain_lift_count: 1, review_status: 'unreviewed' }), marked.filter)).toBe(true);
  });

  it('keep the prefs of known scopes only', () => {
    expect(parseEditPrefs(null)).toEqual({ scope: EDIT_SCOPES[0].id, filters: {}, axisLock: false });
    expect(parseEditPrefs({ axisLock: 'yes' }).axisLock).toBe(false);
    const raw = { scope: 'gone', filters: { 'fix-bad-gt': { review: 'not_ok', gt: 'incorrect,bogus' }, gone: { review: 'ok' } } };
    const p = parseEditPrefs(raw);
    expect(p.scope).toBe('fix-not-ok');
    expect(Object.keys(p.filters)).toEqual(['fix-bad-gt']);
    expect(p.filters['fix-bad-gt']).toEqual({ ...EMPTY_FILTER, review: ['not_ok'], gt: ['incorrect'] });
    const q = { ...p, scope: 'fix-bad-gt', axisLock: true };
    expect(parseEditPrefs(JSON.parse(JSON.stringify(serializeEditPrefs(q))))).toEqual(q);
  });
});

describe('axle moves', () => {
  it('moves all axles, or one, along y and z (rounded, not below the ground)', () => {
    const from = [keyed(1, 5), keyed(2, 1)];
    expect(moveAxles(from, 'all', 0.123456, -0.1).map((a) => [a.y, a.z])).toEqual([[5.1235, 0.4], [1.1235, 0.4]]);
    expect(moveAxles(from, 2, 0.1, 0).map((a) => a.y)).toEqual([5, 1.1]);
    expect(moveAxles(from, 'all', 0, -5).every((a) => a.z === 0.01)).toBe(true);
  });

  it('moves nothing within the dead zone, then freely or (kept) along the axis it starts in', () => {
    const touch = DEAD_PX.touch;
    expect(lockAxis(touch - 1, 0, null, false, touch)).toBeNull();
    expect(lockAxis(touch, 3, null, false, touch)).toBe('free');
    expect(lockAxis(DEAD_PX.mouse, 0, null, false, DEAD_PX.mouse)).toBe('free');
    expect(lockAxis(touch, 3, null, true, touch)).toBe('h');
    expect(lockAxis(2, -touch, null, true, touch)).toBe('v');
    expect(lockAxis(0, 50, 'h', true, touch)).toBe('h');
    expect(lockAxis(0, 50, 'free', true, touch)).toBe('free');
  });

  it('gives a new axle the median size and depth of the others, else defaults by vehicle class', () => {
    expect(newAxleAt([], 3, null, null, 'axle', 1, null)).toEqual({ type: 'axle', y: 3, z: 0.46, radius: 0.46, x_min: 0.65, x_max: 1, prelabel_index: null, uncertain_axle: false, uncertain_lift: false });
    expect(newAxleAt([], 3, null, null, 'axle', null, null)).toMatchObject({ x_min: 0, x_max: 0.35 });
    expect(newAxleAt([], 3, null, null, 'axle', 1, 'Pkw')).toMatchObject({ z: 0.32, radius: 0.32 });
    expect(newAxleAt([], 3, null, null, 'axle', 1, 'Sattelkraftfahrzeuge')).toMatchObject({ radius: 0.49 });
    expect(newAxleAt([], 3, null, null, 'axle', 1, 'Sonstige')).toMatchObject({ radius: 0.46 });
    expect(newAxleAt([], 3, null, null, 'axle', 1, 'toString')).toMatchObject({ radius: 0.46 });
    const others = [axle(1, { radius: 0.4, x_min: 0.2, x_max: 0.5 }), axle(2, { radius: 0.6, x_min: 0.4, x_max: 0.7 })];
    expect(newAxleAt(others, 3, null, null, 'lift_axle', 9, 'Pkw')).toEqual({
      type: 'lift_axle', y: 3, z: 0.5, radius: 0.5, x_min: 0.3, x_max: 0.6, prelabel_index: null, uncertain_axle: false, uncertain_lift: false,
    });
  });
});

describe('EditDraft', () => {
  it('makes one undo step of a drag; a cancelled drag leaves nothing', () => {
    const d = new EditDraft();
    d.reset([axle(5), axle(1)]);
    expect(d.dirty()).toBe(false);
    d.begin();
    d.moveFrom('all', 0.1, 0);
    d.moveFrom('all', 0.2, 0);
    d.end();
    expect(d.sorted().map((a) => a.y)).toEqual([5.2, 1.2]);
    expect(d.dirty()).toBe(true);
    d.begin();
    d.moveFrom('all', 1, 0);
    d.end(false);
    expect(d.sorted().map((a) => a.y)).toEqual([5.2, 1.2]);
    d.undo();
    expect(d.sorted().map((a) => a.y)).toEqual([5, 1]);
    expect(d.dirty()).toBe(false);
    expect(d.canUndo()).toBe(false);
    d.redo();
    expect(d.sorted().map((a) => a.y)).toEqual([5.2, 1.2]);
  });

  it('moves one axle, adds, deletes, resizes and nudges the selected one', () => {
    const d = new EditDraft();
    d.reset([axle(5), axle(1)]);
    const rear = d.sorted()[1].key;
    d.begin();
    d.moveFrom(rear, 0, 0.05);
    d.end();
    expect(d.sorted().map((a) => a.z)).toEqual([0.5, 0.55]);
    const added = d.add(3, 1, 'Bus');
    expect(d.selectedKey()).toBe(added.key);
    expect(d.sorted().map((a) => a.y)).toEqual([5, 3, 1]);
    d.patch(added.key, { x_min: 0, x_max: 0.2 });
    d.resize('selected', 0.02);
    d.nudge('selected', -0.5, 0);
    expect(d.selected()).toMatchObject({ y: 2.5, radius: 0.52, x_min: 0, x_max: 0.2 });
    d.toggleType();
    expect(d.selected()?.type).toBe('lift_axle');
    d.deleteSelected();
    expect(d.selectedKey()).toBeNull();
    expect(d.sorted().map((a) => a.y)).toEqual([5, 1]);
    d.nudge('all', 0.1, 0);
    expect(d.toSave().map((a) => a.y)).toEqual([5.1, 1.1]);
    // undo goes back step by step (to before the nudge); the depth fit was no step of its own
    for (let i = 0; i < 4; i++) d.undo();
    expect(d.axles().find((a) => a.key === added.key)).toMatchObject({ type: 'axle', y: 3, radius: 0.52, x_min: 0, x_max: 0.2 });
  });

  it('marks the selected axle uncertain and takes the mark off, one undo step each', () => {
    const d = new EditDraft();
    d.reset([axle(5), axle(1)]);
    d.toggleUncertain('axle'); // nothing selected
    expect(d.dirty()).toBe(false);
    d.select(d.sorted()[1].key);
    d.toggleUncertain('axle');
    d.toggleUncertain('lift');
    d.toggleType(); // the marks stay with the type
    expect(d.selected()).toMatchObject({ type: 'lift_axle', uncertain_axle: true, uncertain_lift: true });
    expect(d.dirty()).toBe(true);
    d.toggleUncertain('axle');
    expect(d.toSave()[1]).toMatchObject({ uncertain_axle: false, uncertain_lift: true });
    for (let i = 0; i < 4; i++) d.undo();
    expect(d.dirty()).toBe(false);
  });

  it('changes the radius of all axles in one undo step, not below the minimum', () => {
    const d = new EditDraft();
    d.reset([axle(5, { radius: 0.06 }), axle(1, { radius: 0.5 })]);
    d.resize('selected', 0.1); // nothing selected
    expect(d.canUndo()).toBe(false);
    d.resize('all', -0.02);
    expect(d.sorted().map((a) => a.radius)).toEqual([0.05, 0.48]);
    expect(d.sorted().map((a) => a.z)).toEqual([0.5, 0.5]);
    d.undo();
    expect(d.sorted().map((a) => a.radius)).toEqual([0.06, 0.5]);
    expect(d.canUndo()).toBe(false);
  });
});

describe('badDataReasons', () => {
  const v = (review_status: VehicleSummary['review_status'], review_comment: string) =>
    ({ review_status, review_comment }) as VehicleSummary;

  it('take the parts of the Bad data comments, the most used first, then A–Z', () => {
    const list = [
      v('bad_data', 'Smeared; two vehicles'),
      v('bad_data', 'smeared'),
      v('bad_data', ' Few points ;; '),
      v('not_ok', 'Axles off'),
      v('ok', 'smeared'),
      v('bad_data', ''),
    ];
    expect(badDataReasons(list)).toEqual(['Smeared', 'Few points', 'two vehicles']);
  });

  it('give at most `limit`', () => {
    const list = ['a', 'b', 'c', 'b'].map((c) => v('bad_data', c));
    expect(badDataReasons(list, 2)).toEqual(['b', 'a']);
    expect(badDataReasons([])).toEqual([]);
  });
});
