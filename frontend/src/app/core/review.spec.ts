import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { Api } from './api';
import { CLASS_SCOPE, ClassSession } from './class';
import { EDIT_SCOPES, EditSession } from './edit';
import {
  AxelLabels, AxelPrelabel, FrameSet, LabelAxle, LabelEdit, Points, ReviewStatus, VehicleClassEdit, VehicleClassReview, VehicleSummary,
  prelabelSourceOf,
} from './models';
import { Notify } from './notify';
import {
  BUILTIN_SCOPES,
  Clouds,
  ReviewSession,
  applyAction,
  cardPoints,
  closeUpColumns,
  customScope,
  findScope,
  orderQueue,
  parseReviewPrefs,
  parseSkips,
  scopeFilter,
  scopeText,
  serializeReviewPrefs,
  showsSelectedPrelabel,
  skipsOf,
} from './review';
import { EMPTY_FILTER, VehicleStore } from './vehicles';

const DAY = '2000-01-01';
const k = (n: number) => `${DAY}/veh-000${n}`;

describe('review actions', () => {
  it('leaves the review as it is for a class verdict (its comment is the reason of the decision)', () => {
    const r = { status: 'ok' as const, comment: 'smeared' };
    expect(applyAction(r, { status: 'class_keep', comment: 'trailer' })).toEqual(r);
    expect(applyAction(r, { status: 'class_accept', comment: '' })).toEqual(r);
  });

  it('sets the status and adds a preset comment once', () => {
    const incorrect = { status: 'bad_data' as const, comment: 'Incorrect GT' };
    expect(applyAction({ status: 'unreviewed', comment: '' }, incorrect)).toEqual({ status: 'bad_data', comment: 'Incorrect GT' });
    expect(applyAction({ status: 'bad_data', comment: 'Rain ' }, incorrect)).toEqual({ status: 'bad_data', comment: 'Rain; Incorrect GT' });
    expect(applyAction({ status: 'bad_data', comment: 'Incorrect GT; rain' }, incorrect).comment).toBe('Incorrect GT; rain');
    // no preset comment: the comment stays
    expect(applyAction({ status: 'bad_data', comment: 'Rain' }, { status: 'ok', comment: '' })).toEqual({ status: 'ok', comment: 'Rain' });
  });

  it('marks the GT incorrect: Not OK only for labels that follow a GT-dependent prelabel', () => {
    const gt = { status: 'gt_incorrect' as const, comment: '' };
    expect(applyAction({ status: 'unreviewed', comment: 'x' }, gt, true)).toEqual({ status: 'not_ok', comment: 'x' });
    expect(applyAction({ status: 'ok', comment: '' }, gt, true).status).toBe('not_ok');
    expect(applyAction({ status: 'bad_data', comment: '' }, gt, true).status).toBe('bad_data');
    expect(applyAction({ status: 'unreviewed', comment: '' }, gt, false).status).toBe('unreviewed');
    expect(applyAction({ status: 'ok', comment: '' }, gt).status).toBe('ok');
  });

  it('names the scopes by their verdicts', () => {
    expect(BUILTIN_SCOPES.map(scopeText)).toEqual([
      '← Not OK · ↑ OK · SF prelabel + OK →',
      '← OK · SF prelabel + OK →',
      '← Bad data · GT incorrect →',
      '← Bad data · Not OK →',
      '← Keep class · Accept proposal →',
    ]);
    // the axle scopes review the unreviewed vehicles whose axles match the GT by default
    const axles = BUILTIN_SCOPES.filter((s) => s.id !== 'class-keep-accept');
    expect(axles.every((s) => s.filter.review.join() === 'unreviewed' && s.filter.gt.join() === 'match')).toBe(true);
    // the class scope the vehicles with an open class proposal, whatever their review
    expect(findScope('class-keep-accept', [])!.filter).toEqual({ ...EMPTY_FILTER, classCheck: ['open'] });
  });

  it('draws the selected-frames prelabel in scopes that use it or have Not OK', () => {
    expect(Object.fromEntries(BUILTIN_SCOPES.map((s) => [s.id, showsSelectedPrelabel(s)]))).toEqual({
      'sf-ok-notok': true, 'ok-sf-skip': true, 'bad-gt': false, 'bad-notok-skip': true, 'class-keep-accept': false,
    });
    const bad = { status: 'bad_data' as const, comment: '' };
    expect(showsSelectedPrelabel(customScope(bad, { status: 'not_ok', comment: '' }, EMPTY_FILTER))).toBe(true);
    expect(showsSelectedPrelabel(customScope(bad, { status: 'ok', comment: '' }, EMPTY_FILTER))).toBe(false);
  });

  it('tells where the imported prelabel comes from', () => {
    const doc = (file: string | null, frame: object | null = null) =>
      ({ single_frame: frame, prelabel: file === null ? null : { document: { pcd: { file } } } }) as unknown as AxelLabels;
    expect(prelabelSourceOf(doc(null))).toBeNull();
    expect(prelabelSourceOf(doc('veh-0001.pcd'))).toBe('own');
    expect(prelabelSourceOf(doc('selected_frames.pcd'))).toBe('selected_frames');
    // a single frame's prelabel is always its own
    expect(prelabelSourceOf(doc('selected_frames.pcd', { frame_index: 3 }))).toBe('own');
  });

  it('draws the close-ups from the selected frames, the side view as chosen', () => {
    const aggregate = pts(1);
    const frames = { frames: [7], points: pts(9), frameOf: new Uint16Array(9), sameTransform: true } as FrameSet;
    const both: Clouds = { aggregate, frames, framesError: null };
    const none: Clouds = { aggregate, frames: null, framesError: null };
    expect(cardPoints(both, 'aggregate')).toEqual({ overview: aggregate, overviewDense: false, closeups: frames.points, closeupsDense: true });
    expect(cardPoints(both, 'selected_frames')).toEqual({ overview: frames.points, overviewDense: true, closeups: frames.points, closeupsDense: true });
    for (const side of ['aggregate', 'selected_frames'] as const) {
      expect(cardPoints(none, side)).toEqual({ overview: aggregate, overviewDense: false, closeups: aggregate, closeupsDense: false });
    }
    expect(cardPoints(null, 'selected_frames')).toEqual({ overview: null, overviewDense: false, closeups: null, closeupsDense: false });
  });

  it('lays the close-ups out so each gets the largest square', () => {
    // a phone held upright: about 400 × 300 px for the close-ups
    expect([1, 2, 3, 4, 5, 6, 9].map((n) => closeUpColumns(n, 400, 300))).toEqual([1, 2, 2, 2, 3, 3, 3]);
    // a wide area: one row
    expect(closeUpColumns(5, 1000, 300)).toBe(5);
    expect(closeUpColumns(0, 400, 300)).toBe(1);
  });
});

describe('review skips', () => {
  const log = { here: { [k(4)]: 2, [k(5)]: 1, [k(6)]: 1 }, other: { [k(2)]: 1, [k(3)]: 3, [k(6)]: 1 } };

  it('orders the queue: skipped elsewhere first, never skipped, skipped here last (fewest first)', () => {
    expect(orderQueue([k(1), k(2), k(3), k(4), k(5), k(6), k(7)], 'here', log)).toEqual({
      keys: [k(2), k(3), k(1), k(7), k(5), k(6), k(4)], elsewhere: 2, here: 3,
    });
    expect(orderQueue([k(7), k(1)], 'here', log)).toEqual({ keys: [k(7), k(1)], elsewhere: 0, here: 0 });
    // a scope without skips of its own
    expect(orderQueue([k(1), k(4)], 'new', log).keys).toEqual([k(4), k(1)]);
  });

  it('tells how often a vehicle was skipped here and in which other scopes', () => {
    expect(skipsOf(log, 'here', k(6))).toEqual({ here: 1, elsewhere: [{ id: 'other', n: 1 }] });
    expect(skipsOf(log, 'here', k(1))).toEqual({ here: 0, elsewhere: [] });
  });

  it('keeps positive integer counts only', () => {
    expect(parseSkips({ a: { x: 2, y: 0, z: 1.5, w: '3' }, b: { y: -1 }, c: 'no', d: { v: 1 } })).toEqual({ a: { x: 2 }, d: { v: 1 } });
    expect(parseSkips(null)).toEqual({});
  });
});

describe('review prefs', () => {
  it('falls back to the defaults', () => {
    const p = parseReviewPrefs(null);
    expect(p.scope).toBe('sf-ok-notok');
    expect(p.filters).toEqual({});
    expect(scopeFilter(findScope(p.scope, [])!, p.filters).review).toEqual(['unreviewed']);
    expect(p.mode).toBe('swipe');
    expect(p.sidePoints).toBe('aggregate');
    expect(p.custom).toEqual([]);
    expect(parseReviewPrefs({ scope: 'nope', mode: 'shake', vibrate: 'yes', sidePoints: 'both' })).toEqual(p);
  });

  it('keeps valid custom scopes and drops the others', () => {
    const p = parseReviewPrefs({
      scope: 'c-1',
      mode: 'pad',
      sidePoints: 'selected_frames',
      custom: [
        { id: 'c-1', left: { status: 'not_ok', comment: '' }, right: { status: 'ok' }, filter: { review: 'unreviewed,nope', days: DAY } },
        { id: 'c-1', left: { status: 'ok' }, right: { status: 'ok' } },
        { id: 'c-2', left: { status: 'great' }, right: { status: 'ok' } },
        { id: 'c-3', left: { status: 'bad_data' }, right: { status: 'gt_incorrect', comment: 'checked' } },
        { id: 'ok-notok', left: { status: 'ok' }, right: { status: 'ok' } },
      ],
    });
    expect(p.custom.map((c) => c.id)).toEqual(['c-1', 'c-3']);
    expect(scopeText(p.custom[1])).toBe('← Bad data · GT incorrect: checked →');
    expect(p.custom[0].right).toEqual({ status: 'ok', comment: '' });
    expect(p.custom[0].filter).toEqual({ ...EMPTY_FILTER, review: ['unreviewed'], days: [DAY] });
    expect(p.scope).toBe('c-1');
    expect(scopeFilter(p.custom[0], p.filters)).toEqual(p.custom[0].filter);
    expect(p.mode).toBe('pad');
    expect(p.sidePoints).toBe('selected_frames');
    expect(parseReviewPrefs(JSON.parse(JSON.stringify(serializeReviewPrefs(p))))).toEqual(p);
    expect(findScope('c-1', p.custom)).toBe(p.custom[0]);
    expect(findScope('bad-gt', [])?.right).toEqual({ status: 'gt_incorrect', comment: '' });
  });

  it('keeps the vehicles chosen per scope, only of scopes that are there', () => {
    const p = parseReviewPrefs({
      scope: 'bad-gt',
      custom: [{ id: 'c-1', left: { status: 'not_ok' }, right: { status: 'ok' }, filter: { review: 'not_ok' } }],
      filters: { 'bad-gt': { review: 'bad_data', days: DAY }, 'c-1': { gt: 'match' }, 'ok-notok': { review: 'ok' }, 'c-9': {} },
    });
    expect(Object.keys(p.filters).sort()).toEqual(['bad-gt', 'c-1']);
    const badGt = findScope('bad-gt', [])!;
    expect(scopeFilter(badGt, p.filters)).toEqual({ ...EMPTY_FILTER, review: ['bad_data'], days: [DAY] });
    expect(scopeFilter(p.custom[0], p.filters)).toEqual({ ...EMPTY_FILTER, gt: ['match'] });
    // a scope without its own choice takes its default
    expect(scopeFilter(BUILTIN_SCOPES[0], p.filters)).toBe(BUILTIN_SCOPES[0].filter);
    expect(parseReviewPrefs(JSON.parse(JSON.stringify(serializeReviewPrefs(p))))).toEqual(p);
  });

  it('takes the single filter of older prefs as the one of their scope', () => {
    expect(parseReviewPrefs({ scope: 'bad-gt', filter: { review: 'bad_data' } }).filters).toEqual({
      'bad-gt': { ...EMPTY_FILTER, review: ['bad_data'] },
    });
    // its scope is gone: the filter goes too
    expect(parseReviewPrefs({ scope: 'ok-notok', filter: { review: 'ok' } })).toEqual(parseReviewPrefs(null));
  });
});

function summary(key: string, status: ReviewStatus): VehicleSummary {
  return {
    id: key, day: DAY, frame_index: null, selected: null, has_pcd: true, has_prelabel: false, axle_count: 2,
    lift_axle_count: 0, uncertain_axle_count: 0, uncertain_lift_count: 0, uncertain_checked: false,
    label_state: 'edited', prelabel_updated: false, review_status: status, gt_state: 'missing',
    stale: null, updated_at: null, error: null, frames_labeled: 0, frames_reviewed: 0, vehicle_class: null,
    vehicle_class_set: null, vehicle_class_by: null, vehicle_class_reason: '', vehicle_class_proposal: null,
    vehicle_class_proposal_reason: '', vehicle_class_proposal_open: false, total_weight: null, speed: null, data_source_identifier: null, gt_incorrect: null, gt_incorrect_reason: '', prelabel_depends_on_gt: true, gt_axle_space: '0;411', review_comment: '',
    reviewed_at: null,
  };
}

const pts = (count: number): Points => ({ data: new Float32Array(4 * count), count, bounds: {} as Points['bounds'] });

const axle = (y: number): LabelAxle => ({
  type: 'axle', y, z: 0.5, radius: 0.5, x_min: 0, x_max: 0.3, prelabel_index: null, uncertain_axle: false, uncertain_lift: false,
});
const AXLES = [axle(9)];
/** The axles the selected-frames prelabel gives. */
const SF_AXLES = [axle(9.1), axle(5)];
const SF_PRELABEL = { pcd: { file: 'selected_frames.pcd' }, axles: SF_AXLES, ground_truth: null } as unknown as AxelPrelabel;

type PrelabelFile = 'own' | 'selected_frames';

/** A server in memory: label files with a counter as ETag. */
class FakeApi {
  readonly calls: string[] = [];
  readonly edits: LabelEdit[] = [];
  readonly files = new Map<
    string,
    {
      status: ReviewStatus; comment: string; etag: number; axles: LabelAxle[]; source: PrelabelFile;
      /** The GT mark (null: none); `depends`: `depends_on_ground_truth` of the prelabel (absent: dependent). */
      mark: 'prelabeler' | 'user' | null; depends?: object;
      /** Checked for uncertain axles (`uncertain_checked_at` set). */
      checked?: boolean;
      /** The weighing station's class, the class proposal, the class decision. */
      db?: string | null; proposal?: string | null; cls?: VehicleClassReview | null;
    }
  >();
  /** Keys whose PUT fails with 409. */
  readonly conflicts = new Set<string>();
  /** Keys without selected_frames.pcd (404), and keys whose selected frames fail (500). */
  readonly noFrames = new Set<string>();
  readonly badFrames = new Set<string>();
  /** Keys with a selected-frames prelabel. */
  readonly withSf = new Set<string>();
  /** Keys whose label file fails to load (500). */
  readonly broken = new Set<string>();

  file(key: string) {
    if (!this.files.has(key)) this.files.set(key, { status: 'unreviewed', comment: '', etag: 1, axles: AXLES, source: 'own', mark: null });
    return this.files.get(key)!;
  }

  private doc(key: string): AxelLabels {
    const f = this.file(key);
    const file = f.source === 'selected_frames' ? 'selected_frames.pcd' : 'veh.pcd';
    const document = f.depends ? { pcd: { file }, depends_on_ground_truth: f.depends } : { pcd: { file } };
    return {
      vehicle_id: key, axles: f.axles, single_frame: null, prelabel: { document },
      ground_truth: { axle_space: '0;411' },
      ground_truth_incorrect: f.mark ? { by: f.mark, reason: '', at: '2000-01-01T00:00:00Z' } : null,
      review: { status: f.status, comment: f.comment, reviewed_at: null },
      uncertain_checked_at: f.checked ? '2000-01-01T00:00:00Z' : null,
      vehicle_class_review: f.cls ?? null,
    } as unknown as AxelLabels;
  }

  /** The summary with the class fields, as the server derives them. */
  private summaryOf(key: string): VehicleSummary {
    const f = this.file(key);
    const set = f.cls?.vehicle_class ?? null;
    const proposal = f.proposal ?? null;
    const decidedOn = (f.cls?.proposal as { vehicle_class?: string } | null | undefined)?.vehicle_class ?? null;
    const open = proposal !== null && proposal !== (set ?? f.db ?? null) && (f.cls == null || decidedOn !== proposal);
    return {
      ...summary(key, f.status), vehicle_class: f.db ?? null, vehicle_class_set: set, vehicle_class_by: f.cls?.by ?? null,
      vehicle_class_proposal: proposal, vehicle_class_proposal_open: open,
    };
  }

  /** As the server: only the class decision changes. */
  setVehicleClass(key: string, edit: VehicleClassEdit, etag: string | null) {
    this.calls.push(`CLS ${key} ${edit.restore ? 'restore' : (edit.vehicle_class ?? 'none')}${edit.accept_proposal ? ' accept' : ''} ${etag}`);
    const f = this.file(key);
    if (etag !== null && etag !== `e${f.etag}`) return Promise.reject(new HttpErrorResponse({ status: 409 }));
    if (edit.accept_proposal && f.proposal !== edit.vehicle_class) return Promise.reject(new HttpErrorResponse({ status: 409 }));
    const proposal = f.proposal ? { vehicle_class: f.proposal } : null;
    f.cls = edit.restore
      ? edit.restore
      : edit.vehicle_class == null
        ? null
        : {
            vehicle_class: edit.vehicle_class, original: f.db ?? null, by: edit.accept_proposal ? 'prelabeler' : 'user',
            reason: edit.reason ?? '', proposal, at: '2000-01-01T12:00:00Z',
          } as VehicleClassReview;
    f.etag += 1;
    const sm = this.summaryOf(key);
    return Promise.resolve({ body: { doc: this.doc(key), summary: sm, vehicle: sm }, etag: `e${f.etag}` });
  }

  private response(key: string) {
    const f = this.file(key);
    return {
      body: {
        doc: this.doc(key), summary: this.summaryOf(key), vehicle: this.summaryOf(key), stale: false,
        prelabel_updated: false, warnings: [], selected_prelabel: this.withSf.has(key) ? SF_PRELABEL : null,
        vehicle_class_proposal: f.proposal ? { vehicle_class: f.proposal, reason: 'trailer' } : null,
      },
      etag: `e${f.etag}`,
    };
  }

  vehicle(key: string) {
    this.calls.push(`GET ${key}`);
    if (this.broken.has(key)) return Promise.reject(new HttpErrorResponse({ status: 500, statusText: 'Server Error' }));
    return Promise.resolve(this.response(key));
  }

  /** Replaces the axles by the prelabel's; new axles reset the status (as the server does). */
  reimport(key: string, _frame: null, _keep: false, selected: boolean, etag: string | null) {
    const source: PrelabelFile = selected ? 'selected_frames' : 'own';
    this.calls.push(`POST ${key} ${source} ${etag}`);
    const f = this.file(key);
    if (etag !== null && etag !== `e${f.etag}`) return Promise.reject(new HttpErrorResponse({ status: 409 }));
    const axles = selected ? SF_AXLES : AXLES;
    if (JSON.stringify(axles) !== JSON.stringify(f.axles)) f.status = 'unreviewed';
    Object.assign(f, { source, axles, etag: f.etag + 1 });
    return Promise.resolve(this.response(key));
  }

  points(key: string): Promise<Points> {
    this.calls.push(`PTS ${key}`);
    return Promise.resolve(pts(1));
  }

  selectedFrames(key: string): Promise<FrameSet> {
    this.calls.push(`SF ${key}`);
    if (this.noFrames.has(key)) return Promise.reject(new HttpErrorResponse({ status: 404 }));
    if (this.badFrames.has(key)) return Promise.reject(new HttpErrorResponse({ status: 500, statusText: 'Server Error' }));
    return Promise.resolve({ frames: [3, 5], points: pts(9), frameOf: new Uint16Array(9), sameTransform: true });
  }

  save(key: string, _frame: null, edit: LabelEdit, etag: string) {
    this.calls.push(`PUT ${key} ${edit.review.status} ${etag}`);
    this.edits.push(edit);
    const f = this.file(key);
    if (this.conflicts.has(key) || etag !== `e${f.etag}`) return Promise.reject(new HttpErrorResponse({ status: 409 }));
    // as the server: an OK / Not OK refers to the axles, so new axles with the same status reset it
    const moved = JSON.stringify(edit.axles) !== JSON.stringify(f.axles);
    const status = moved && edit.review.status === f.status && f.status !== 'bad_data' ? 'unreviewed' : edit.review.status;
    Object.assign(f, edit.review, { status, axles: edit.axles, etag: f.etag + 1 });
    if (edit.ground_truth_incorrect === true && !f.mark) f.mark = 'user';
    if (edit.ground_truth_incorrect === false) f.mark = null;
    if (edit.uncertain_checked != null) f.checked = edit.uncertain_checked;
    const s = this.summaryOf(key);
    return Promise.resolve({ body: { doc: this.doc(key), summary: s, vehicle: s }, etag: `e${f.etag}` });
  }
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('ReviewSession', () => {
  let api: FakeApi;
  let session: ReviewSession;
  /** Two verdicts, neither with the selected-frames prelabel. */
  const scope = customScope({ status: 'not_ok', comment: '' }, { status: 'ok', comment: '' }, EMPTY_FILTER);

  beforeEach(() => {
    api = new FakeApi();
    localStorage.clear();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: Api, useValue: api }] });
    session = TestBed.inject(ReviewSession);
  });

  it('loads the open item and only the next one ahead', async () => {
    session.begin('s', scope, [k(1), k(2), k(3)], null);
    await settle();
    expect(api.calls).toEqual([`GET ${k(1)}`, `PTS ${k(1)}`, `SF ${k(1)}`, `GET ${k(2)}`, `PTS ${k(2)}`, `SF ${k(2)}`]);
    expect(session.current()?.etag).toBe('e1');
    expect(session.currentClouds()?.aggregate.count).toBe(1);
    expect(session.currentClouds()?.frames?.points.count).toBe(9);
  });

  it('opens a vehicle without its selected frames: missing or failed', async () => {
    api.noFrames.add(k(1));
    api.badFrames.add(k(2));
    session.begin('s', scope, [k(1), k(2)], null);
    await settle();
    expect(session.current()?.kind).toBe('ready');
    expect(session.currentClouds()).toMatchObject({ frames: null, framesError: null });
    session.skip();
    await settle();
    expect(session.current()?.kind).toBe('ready');
    const c = session.currentClouds();
    expect(c?.frames).toBeNull();
    expect(c?.framesError).toBeTruthy();
    expect(c?.aggregate.count).toBe(1);
  });

  it('keeps the points of the open item and its neighbours only', async () => {
    session.begin('s', scope, [k(1), k(2), k(3), k(4)], null);
    await settle();
    session.skip();
    await settle();
    session.skip();
    await settle();
    expect([...session.clouds().keys()].sort()).toEqual([k(2), k(3), k(4)]);
    // the documents stay
    expect(session.items().get(k(1))?.kind).toBe('ready');
  });

  it('writes a verdict with the loaded axles and moves on', async () => {
    const vehicles = TestBed.inject(VehicleStore);
    session.begin('s', scope, [k(1), k(2)], null);
    await settle();
    session.verdict('right');
    expect(session.index()).toBe(1);
    expect(session.items().get(k(1))).toMatchObject({ doc: { review: { status: 'ok' } } });
    expect(session.last()).toMatchObject({ key: k(1), text: 'OK', state: 'saving' });
    await settle();
    expect(api.calls).toContain(`PUT ${k(1)} ok e1`);
    expect(api.edits[0]).toEqual({ axles: AXLES, review: { status: 'ok', comment: '' }, ground_truth_incorrect: null, uncertain_checked: true });
    expect(api.file(k(1)).checked).toBe(true);
    expect(session.last()?.state).toBe('saved');
    expect(session.pending()).toBe(0);
    expect(vehicles.all().find((v) => v.id === k(1))?.review_status).toBe('ok');
    expect(session.wrote.has(k(1))).toBe(true);
  });

  it('undoes a verdict with the ETag of its save and goes back to it', async () => {
    session.begin('s', scope, [k(1), k(2)], null);
    await settle();
    session.verdict('left');
    session.undo();
    expect(session.index()).toBe(0);
    expect(session.current()?.doc.review.status).toBe('unreviewed');
    await settle();
    expect(api.calls.filter((c) => c.startsWith('PUT'))).toEqual([`PUT ${k(1)} not_ok e1`, `PUT ${k(1)} unreviewed e2`]);
    expect(api.files.get(k(1))?.status).toBe('unreviewed');
    expect(session.current()?.doc.review.status).toBe('unreviewed');
    expect(session.canUndo()).toBe(false);
    expect(session.last()).toMatchObject({ undo: true, state: 'saved' });
  });

  it('chains the writes of one item in order; the GT verdict marks, its undo unmarks', async () => {
    session.begin('s', findScope('bad-gt', [])!, [k(1), k(2)], null);
    await settle();
    session.verdict('right'); // GT incorrect: the prelabel depends on the GT, so Not OK
    expect(session.items().get(k(1))).toMatchObject({ doc: { review: { status: 'not_ok' }, ground_truth_incorrect: { by: 'user' } } });
    session.back();
    session.verdict('left'); // bad data
    session.undo();
    session.undo();
    expect(session.index()).toBe(0);
    expect(session.current()?.doc.review).toMatchObject({ status: 'unreviewed', comment: '' });
    expect(session.current()?.doc.ground_truth_incorrect).toBeNull();
    await settle();
    expect(api.calls.filter((c) => c.startsWith('PUT'))).toEqual([
      `PUT ${k(1)} not_ok e1`, `PUT ${k(1)} bad_data e2`, `PUT ${k(1)} not_ok e3`, `PUT ${k(1)} unreviewed e4`,
    ]);
    expect(api.edits.map((e) => e.ground_truth_incorrect)).toEqual([true, null, null, false]);
    expect(api.files.get(k(1))).toMatchObject({ status: 'unreviewed', comment: '', mark: null });
  });

  it('counts a verdict as checked for uncertain axles; its undo removes only a stamp it set', async () => {
    api.file(k(2)).checked = true;
    session.begin('s', scope, [k(1), k(2)], null);
    await settle();
    session.verdict('right');
    expect(session.items().get(k(1))).toMatchObject({ doc: { uncertain_checked_at: expect.any(String) } });
    session.verdict('right');
    session.undo();
    session.undo();
    expect(session.current()?.doc.uncertain_checked_at).toBeNull();
    await settle();
    expect(api.edits.map((e) => e.uncertain_checked)).toEqual([true, true, true, false]);
    expect(api.file(k(1)).checked).toBe(false);
    expect(api.file(k(2)).checked).toBe(true);
  });

  it('decides on the class only: keep the class, accept the proposal; undo puts the decision before back', async () => {
    for (const n of [1, 2, 3]) Object.assign(api.file(k(n)), { db: 'Lkw', proposal: n === 3 ? null : 'LkwAnh' });
    api.file(k(3)).checked = false;
    session.begin('s', findScope('class-keep-accept', [])!, [k(1), k(2), k(3)], null);
    await settle();
    expect(session.canVerdict('right')).toBe(true);
    session.verdict('right'); // accept
    expect(session.index()).toBe(1);
    expect(session.last()).toMatchObject({ key: k(1), text: 'Accept Lkw+A', state: 'saving' });
    await settle();
    session.verdict('left'); // keep
    await settle();
    // no open proposal: only keeping the class can be given
    expect([session.canVerdict('left'), session.canVerdict('right')]).toEqual([true, false]);
    expect(api.file(k(1)).cls).toMatchObject({ vehicle_class: 'LkwAnh', by: 'prelabeler', original: 'Lkw' });
    expect(api.file(k(2)).cls).toMatchObject({ vehicle_class: 'Lkw', by: 'user' });
    // nothing else is written: the review, the comment and the uncertainty check stay (a better
    // prelabel may still replace these label files)
    expect(api.edits).toEqual([]);
    expect(api.file(k(1))).toMatchObject({ status: 'unreviewed', comment: '' });
    expect(api.file(k(1)).checked).toBeUndefined();
    expect(TestBed.inject(VehicleStore).all().find((v) => v.id === k(1))).toMatchObject({ vehicle_class_set: 'LkwAnh' });

    session.undo();
    session.undo();
    expect(session.index()).toBe(0);
    await settle();
    expect(api.calls.filter((c) => c.startsWith('CLS'))).toEqual([
      `CLS ${k(1)} LkwAnh accept e1`, `CLS ${k(2)} Lkw e1`, `CLS ${k(2)} none e2`, `CLS ${k(1)} none e2`,
    ]);
    expect([api.file(k(1)).cls, api.file(k(2)).cls]).toEqual([null, null]);
    expect(session.canUndo()).toBe(false);
  });

  it('sets a class by hand without moving on; its undo restores the decision before it', async () => {
    const before: VehicleClassReview = {
      vehicle_class: 'Bus', original: 'Lkw', by: 'user', reason: 'a bus', proposal: null, at: '2000-01-01T10:00:00Z',
    };
    Object.assign(api.file(k(1)), { db: 'Lkw', cls: before });
    session.begin('s', scope, [k(1), k(2)], null);
    await settle();
    session.setClass({ vehicle_class: 'Pkw' }, 'Class Pkw');
    expect(session.index()).toBe(0);
    await settle();
    expect(api.file(k(1)).cls).toMatchObject({ vehicle_class: 'Pkw', by: 'user' });
    expect(session.current()?.doc.vehicle_class_review).toMatchObject({ vehicle_class: 'Pkw' });
    session.skip(); // decided here: not counted as a skip
    expect(session.skips()).toEqual({});
    session.undo();
    await settle();
    expect(api.file(k(1)).cls).toEqual(before);
    expect(api.calls.filter((c) => c.startsWith('CLS'))).toEqual([`CLS ${k(1)} Pkw e1`, `CLS ${k(1)} restore e2`]);
  });

  it('marks Bad data with a comment in any scope', async () => {
    session.begin('s', scope, [k(1), k(2)], null);
    await settle();
    session.markBad('smeared');
    expect(session.index()).toBe(1);
    await settle();
    expect(api.file(k(1))).toMatchObject({ status: 'bad_data', comment: 'smeared', checked: true });
    expect(session.last()).toMatchObject({ text: 'Bad data: smeared', state: 'saved' });
  });

  it("keeps the status of a GT-independent prelabel, and a prelabeler's mark on undo", async () => {
    Object.assign(api.file(k(1)), { mark: 'prelabeler', depends: { axle: false, lift_axle: false } });
    session.begin('s', findScope('bad-gt', [])!, [k(1), k(2)], null);
    await settle();
    session.verdict('right');
    session.undo();
    await settle();
    expect(api.calls.filter((c) => c.startsWith('PUT'))).toEqual([`PUT ${k(1)} unreviewed e1`, `PUT ${k(1)} unreviewed e2`]);
    expect(api.edits.map((e) => e.ground_truth_incorrect)).toEqual([true, null]);
    expect(api.file(k(1)).mark).toBe('prelabeler');
  });

  it('puts the old review back when a write fails', async () => {
    const notify = TestBed.inject(Notify);
    api.conflicts.add(k(1));
    session.begin('s', scope, [k(1), k(2)], null);
    await settle();
    session.verdict('right');
    expect(session.canUndo()).toBe(true);
    await settle();
    expect(session.canUndo()).toBe(false);
    expect(session.last()).toMatchObject({ key: k(1), state: 'failed' });
    expect(notify.toasts().at(-1)?.text).toContain('changed elsewhere');
    // read again, as the server has it
    expect(api.calls.filter((c) => c === `GET ${k(1)}`).length).toBe(2);
    expect(session.items().get(k(1))).toMatchObject({ kind: 'ready', doc: { review: { status: 'unreviewed' } } });
    // an undo pressed before the failure was known does nothing
    session.back();
    await settle();
    session.verdict('right');
    session.undo();
    await settle();
    expect(api.calls.filter((c) => c.startsWith('PUT'))).toEqual([`PUT ${k(1)} ok e1`, `PUT ${k(1)} ok e1`]);
  });

  it('uses the selected-frames prelabel, then accepts it; its undo puts the axles and the prelabel back', async () => {
    const edited = [axle(8.95)];
    api.withSf.add(k(1));
    api.file(k(1)).axles = edited;
    session.begin('s', findScope('sf-ok-notok', [])!, [k(1), k(2)], null);
    await settle();
    expect(session.canVerdict('right')).toBe(true);
    session.verdict('right');
    expect(session.last()).toMatchObject({ key: k(1), text: 'SF prelabel + OK', state: 'saving' });
    await settle();
    const writes = () => api.calls.filter((c) => !c.startsWith('GET') && !c.startsWith('PTS') && !c.startsWith('SF'));
    expect(writes()).toEqual([`POST ${k(1)} selected_frames e1`, `PUT ${k(1)} ok e2`]);
    expect(api.edits[0].axles).toEqual(SF_AXLES);
    expect(api.file(k(1))).toMatchObject({ status: 'ok', source: 'selected_frames', axles: SF_AXLES });
    expect(session.items().get(k(1))).toMatchObject({ doc: { axles: SF_AXLES, review: { status: 'ok' } }, selected: SF_PRELABEL });

    session.undo();
    expect(session.index()).toBe(0);
    await settle();
    expect(writes().slice(2)).toEqual([`POST ${k(1)} own e3`, `PUT ${k(1)} unreviewed e4`]);
    expect(api.file(k(1))).toMatchObject({ status: 'unreviewed', source: 'own', axles: edited });
    expect(session.current()?.doc.axles).toEqual(edited);
    expect(session.last()).toMatchObject({ undo: true, state: 'saved' });
  });

  it('gives the up verdict, and the SF verdict only with a selected-frames prelabel', async () => {
    session.begin('s', findScope('sf-ok-notok', [])!, [k(1), k(2)], null);
    await settle();
    expect(session.canVerdict('right')).toBe(false);
    session.verdict('right');
    expect(session.index()).toBe(0);
    expect(session.canVerdict('up')).toBe(true);
    session.verdict('up');
    expect(session.index()).toBe(1);
    await settle();
    expect(api.calls.filter((c) => c.startsWith('PUT') || c.startsWith('POST'))).toEqual([`PUT ${k(1)} ok e1`]);
    // a two-verdict scope has no up verdict
    session.begin('s2', scope, [k(1)], null);
    await settle();
    expect(session.canVerdict('up')).toBe(false);
  });

  it('does not use the SF prelabel on a label file changed elsewhere', async () => {
    const notify = TestBed.inject(Notify);
    api.withSf.add(k(1));
    session.begin('s', findScope('sf-ok-notok', [])!, [k(1), k(2)], null);
    await settle();
    api.file(k(1)).etag = 7; // written elsewhere since it was loaded
    session.verdict('right');
    await settle();
    expect(api.calls.filter((c) => c.startsWith('PUT') || c.startsWith('POST'))).toEqual([`POST ${k(1)} selected_frames e1`]);
    expect(api.file(k(1))).toMatchObject({ source: 'own', axles: AXLES });
    expect(session.last()).toMatchObject({ key: k(1), state: 'failed' });
    expect(notify.toasts().at(-1)?.text).toContain('changed elsewhere');
    expect(session.canUndo()).toBe(false);
  });

  it('steps, stops at the ends and resumes', async () => {
    session.begin('s', scope, [k(1), k(2)], k(2));
    expect(session.index()).toBe(1);
    session.skip();
    expect(session.done()).toBe(true);
    session.skip();
    expect(session.index()).toBe(2);
    session.back();
    session.back();
    session.back();
    expect(session.index()).toBe(0);
    expect(session.resume('other', null)).toBe(false);
    expect(session.resume('s', k(2))).toBe(true);
    expect(session.index()).toBe(1);
    session.clear();
    expect(session.resume('s', null)).toBe(false);
    expect(session.done()).toBe(true);
    await settle();
  });

  it('counts a skip once per session, only on a vehicle shown without a verdict', async () => {
    api.broken.add(k(3));
    session.begin('s', scope, [k(1), k(2), k(3), k(4)], null);
    await settle();
    session.skip();
    await settle();
    session.back();
    session.skip();
    // a verdict, then back and on again: no skip
    session.verdict('right');
    session.back();
    await settle();
    session.skip();
    await settle();
    // failed to load: not looked at
    expect(session.item()?.kind).toBe('error');
    session.skip();
    expect(session.skips()).toEqual({ [scope.id]: { [k(1)]: 1 } });
    expect(JSON.parse(localStorage.getItem('axel-labler.review.skips.v1')!)).toEqual(session.skips());
    // a new session counts again
    session.begin('s2', scope, [k(1)], null);
    await settle();
    session.skip();
    expect(session.skips()[scope.id]).toEqual({ [k(1)]: 2 });
    await settle();
  });

  it('forgets the skip of a vehicle in the scope that decides it, and the skips of a scope', async () => {
    const other = { ...customScope({ status: 'bad_data', comment: '' }, { status: 'not_ok', comment: '' }, EMPTY_FILTER), id: 'c-other' };
    session.begin('a', other, [k(1), k(2)], null);
    await settle();
    session.skip();
    await settle();
    session.skip();
    session.begin('b', scope, [k(1), k(2)], null);
    await settle();
    session.skip();
    session.back();
    session.verdict('right');
    expect(session.skips()).toEqual({ [other.id]: { [k(1)]: 1, [k(2)]: 1 } });
    session.forgetSkips(other.id);
    expect(session.skips()).toEqual({});
    expect(localStorage.getItem('axel-labler.review.skips.v1')).toBe('{}');
    await settle();
  });
});

describe('EditSession', () => {
  let api: FakeApi;
  let session: EditSession;
  const scope = EDIT_SCOPES[0];
  const moved = [axle(9.3)];
  const puts = () => api.calls.filter((c) => c.startsWith('PUT'));

  beforeEach(() => {
    api = new FakeApi();
    localStorage.clear();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: Api, useValue: api }] });
    session = TestBed.inject(EditSession);
  });

  it('saves the edited axles with OK and moves on; undo writes the old axles and status back', async () => {
    api.file(k(1)).status = 'not_ok';
    session.begin('s', scope, [k(1), k(2)], null);
    await settle();
    session.save(moved, true);
    expect(session.index()).toBe(1);
    expect(session.items().get(k(1))).toMatchObject({ doc: { axles: moved, review: { status: 'ok' } } });
    expect(session.last()).toMatchObject({ key: k(1), text: 'Edit + OK', state: 'saving' });
    await settle();
    expect(puts()).toEqual([`PUT ${k(1)} ok e1`]);
    expect(api.file(k(1))).toMatchObject({ status: 'ok', axles: moved });

    session.undo();
    expect(session.index()).toBe(0);
    expect(session.current()?.doc).toMatchObject({ axles: AXLES, review: { status: 'not_ok' } });
    await settle();
    expect(puts()).toEqual([`PUT ${k(1)} ok e1`, `PUT ${k(1)} not_ok e2`]);
    expect(api.file(k(1))).toMatchObject({ status: 'not_ok', axles: AXLES });
  });

  it('keeps OK when a vehicle saved OK is edited and saved OK again: axles first, then the review', async () => {
    api.file(k(1)).status = 'ok';
    session.begin('s', scope, [k(1), k(2)], null);
    await settle();
    session.save(moved, true);
    await settle();
    expect(puts()).toEqual([`PUT ${k(1)} unreviewed e1`, `PUT ${k(1)} ok e2`]);
    expect(api.file(k(1))).toMatchObject({ status: 'ok', axles: moved });
    // its undo too: the old axles with OK
    session.undo();
    await settle();
    expect(puts().slice(2)).toEqual([`PUT ${k(1)} unreviewed e3`, `PUT ${k(1)} ok e4`]);
    expect(api.file(k(1))).toMatchObject({ status: 'ok', axles: AXLES });
  });

  it('saves without a verdict: unreviewed', async () => {
    api.file(k(1)).status = 'not_ok';
    session.begin('s', scope, [k(1)], null);
    await settle();
    session.save(moved, false);
    await settle();
    expect(puts()).toEqual([`PUT ${k(1)} unreviewed e1`]);
    expect(api.file(k(1))).toMatchObject({ status: 'unreviewed', axles: moved, checked: true });
    expect(session.done()).toBe(true);
  });

  it('saves OK without changes: writes the uncertainty check, axles and review as they were', async () => {
    api.file(k(1)).status = 'ok';
    session.begin('s', scope, [k(1)], null);
    await settle();
    session.save(AXLES, true);
    await settle();
    expect(puts()).toEqual([`PUT ${k(1)} ok e1`]);
    expect(api.file(k(1))).toMatchObject({ status: 'ok', axles: AXLES, checked: true });
  });

  it('keeps its skips apart from the review', async () => {
    session.begin('s', scope, [k(1), k(2)], null);
    await settle();
    session.skip();
    expect(session.skips()).toEqual({ [scope.id]: { [k(1)]: 1 } });
    expect(JSON.parse(localStorage.getItem('axel-labler.edit.skips.v1')!)).toEqual(session.skips());
    expect(localStorage.getItem('axel-labler.review.skips.v1')).toBeNull();
    expect(TestBed.inject(ReviewSession).skips()).toEqual({});
    await settle();
  });
});

describe('ClassSession', () => {
  let api: FakeApi;
  let session: ClassSession;
  const classes = () => api.calls.filter((c) => c.startsWith('CLS'));

  beforeEach(() => {
    api = new FakeApi();
    localStorage.clear();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: Api, useValue: api }] });
    session = TestBed.inject(ClassSession);
  });

  it('saves a class and moves on; undo restores the decision before it and goes back', async () => {
    Object.assign(api.file(k(1)), { db: 'Lkw' });
    session.begin('s', CLASS_SCOPE, [k(1), k(2)], null);
    await settle();
    session.pick({ vehicle_class: 'Lkw' }, 'Class Lkw');
    expect(session.index()).toBe(1);
    expect(session.last()).toMatchObject({ key: k(1), text: 'Class Lkw', state: 'saving' });
    await settle();
    expect(classes()).toEqual([`CLS ${k(1)} Lkw e1`]);
    expect(api.file(k(1)).cls).toMatchObject({ vehicle_class: 'Lkw', original: 'Lkw', by: 'user' });
    expect(api.calls.some((c) => c.startsWith('PUT'))).toBe(false); // the review stays
    expect(session.last()).toMatchObject({ state: 'saved' });

    session.undo();
    expect(session.index()).toBe(0);
    await settle();
    expect(classes()).toEqual([`CLS ${k(1)} Lkw e1`, `CLS ${k(1)} none e2`]);
    expect(api.file(k(1)).cls).toBeNull();
    expect(session.canUndo()).toBe(false);
  });

  it('accepts the open proposal and moves on', async () => {
    Object.assign(api.file(k(1)), { db: 'Lkw', proposal: 'LkwAnh' });
    session.begin('s', CLASS_SCOPE, [k(1), k(2)], null);
    await settle();
    expect(session.current()?.proposal?.vehicle_class).toBe('LkwAnh');
    session.pick({ vehicle_class: 'LkwAnh', accept_proposal: true }, 'Accept Lkw+A');
    expect(session.index()).toBe(1);
    await settle();
    expect(classes()).toEqual([`CLS ${k(1)} LkwAnh accept e1`]);
    expect(api.file(k(1)).cls).toMatchObject({ vehicle_class: 'LkwAnh', by: 'prelabeler' });
  });

  it('keeps its own skips', async () => {
    session.begin('s', CLASS_SCOPE, [k(1), k(2)], null);
    await settle();
    session.skip();
    expect(session.skips()).toEqual({ class: { [k(1)]: 1 } });
    expect(localStorage.getItem('axel-labler.class.skips.v1')).toBe(JSON.stringify({ class: { [k(1)]: 1 } }));
    expect(localStorage.getItem('axel-labler.review.skips.v1')).toBeNull();
    await settle();
  });
});
