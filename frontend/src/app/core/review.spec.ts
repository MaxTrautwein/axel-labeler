import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { Api } from './api';
import { AxelLabels, FrameSet, LabelEdit, Points, ReviewStatus, VehicleSummary } from './models';
import { Notify } from './notify';
import {
  BUILTIN_SCOPES,
  Clouds,
  ReviewSession,
  applyAction,
  cardPoints,
  closeUpColumns,
  findScope,
  parseReviewPrefs,
  scopeText,
  serializeReviewPrefs,
} from './review';
import { EMPTY_FILTER, VehicleStore } from './vehicles';

const DAY = '2000-01-01';
const k = (n: number) => `${DAY}/veh-000${n}`;

describe('review actions', () => {
  it('sets the status and adds a preset comment once', () => {
    const incorrect = { status: 'bad_data' as const, comment: 'Incorrect GT' };
    expect(applyAction({ status: 'unreviewed', comment: '' }, incorrect)).toEqual({ status: 'bad_data', comment: 'Incorrect GT' });
    expect(applyAction({ status: 'bad_data', comment: 'Rain ' }, incorrect)).toEqual({ status: 'bad_data', comment: 'Rain; Incorrect GT' });
    expect(applyAction({ status: 'bad_data', comment: 'Incorrect GT; rain' }, incorrect).comment).toBe('Incorrect GT; rain');
    // no preset comment: the comment stays
    expect(applyAction({ status: 'bad_data', comment: 'Rain' }, { status: 'ok', comment: '' })).toEqual({ status: 'ok', comment: 'Rain' });
  });

  it('names the scopes by their verdicts', () => {
    expect(BUILTIN_SCOPES.map(scopeText)).toEqual([
      '← Not OK · OK →',
      '← Bad data · Bad data: Incorrect GT →',
      '← Bad data · OK →',
    ]);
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

describe('review prefs', () => {
  it('falls back to the defaults', () => {
    const p = parseReviewPrefs(null);
    expect(p.scope).toBe('ok-notok');
    expect(p.filter.review).toEqual(['unreviewed']);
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
        { id: 'ok-notok', left: { status: 'ok' }, right: { status: 'ok' } },
      ],
    });
    expect(p.custom.map((c) => c.id)).toEqual(['c-1']);
    expect(p.custom[0].right).toEqual({ status: 'ok', comment: '' });
    expect(p.custom[0].filter).toEqual({ ...EMPTY_FILTER, review: ['unreviewed'], days: [DAY] });
    expect(p.scope).toBe('c-1');
    expect(p.filter).toEqual(p.custom[0].filter);
    expect(p.mode).toBe('pad');
    expect(p.sidePoints).toBe('selected_frames');
    expect(parseReviewPrefs(JSON.parse(JSON.stringify(serializeReviewPrefs(p))))).toEqual(p);
    expect(findScope('c-1', p.custom)).toBe(p.custom[0]);
    expect(findScope('bad-gt', [])?.right.comment).toBe('Incorrect GT');
  });
});

function summary(key: string, status: ReviewStatus): VehicleSummary {
  return {
    id: key, day: DAY, frame_index: null, selected: null, has_pcd: true, has_prelabel: false, axle_count: 2,
    lift_axle_count: 0, label_state: 'edited', prelabel_updated: false, review_status: status, gt_state: 'missing',
    stale: null, updated_at: null, error: null, frames_labeled: 0, frames_reviewed: 0, vehicle_class: null,
  };
}

const pts = (count: number): Points => ({ data: new Float32Array(4 * count), count, bounds: {} as Points['bounds'] });

const AXLES = [{ type: 'axle' as const, y: 9, z: 0.5, radius: 0.5, x_min: 0, x_max: 0.3, prelabel_index: null }];

/** A server in memory: label files with a counter as ETag. */
class FakeApi {
  readonly calls: string[] = [];
  readonly edits: LabelEdit[] = [];
  readonly files = new Map<string, { status: ReviewStatus; comment: string; etag: number }>();
  /** Keys whose PUT fails with 409. */
  readonly conflicts = new Set<string>();
  /** Keys without selected_frames.pcd (404), and keys whose selected frames fail (500). */
  readonly noFrames = new Set<string>();
  readonly badFrames = new Set<string>();

  private file(key: string) {
    if (!this.files.has(key)) this.files.set(key, { status: 'unreviewed', comment: '', etag: 1 });
    return this.files.get(key)!;
  }

  private doc(key: string): AxelLabels {
    const f = this.file(key);
    return { vehicle_id: key, axles: AXLES, review: { status: f.status, comment: f.comment, reviewed_at: null } } as unknown as AxelLabels;
  }

  vehicle(key: string) {
    this.calls.push(`GET ${key}`);
    const f = this.file(key);
    return Promise.resolve({
      body: { doc: this.doc(key), summary: summary(key, f.status), vehicle: summary(key, f.status), stale: false },
      etag: `e${f.etag}`,
    });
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
    Object.assign(f, edit.review, { etag: f.etag + 1 });
    const s = summary(key, f.status);
    return Promise.resolve({ body: { doc: this.doc(key), summary: s, vehicle: s }, etag: `e${f.etag}` });
  }
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('ReviewSession', () => {
  let api: FakeApi;
  let session: ReviewSession;
  const scope = BUILTIN_SCOPES[0];

  beforeEach(() => {
    api = new FakeApi();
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
    expect(api.edits[0]).toEqual({ axles: AXLES, review: { status: 'ok', comment: '' } });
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

  it('chains the writes of one item in order', async () => {
    session.begin('s', BUILTIN_SCOPES[1], [k(1), k(2)], null);
    await settle();
    session.verdict('right'); // bad data: Incorrect GT
    session.back();
    session.verdict('left'); // bad data, the comment stays
    session.undo();
    session.undo();
    expect(session.index()).toBe(0);
    expect(session.current()?.doc.review).toMatchObject({ status: 'unreviewed', comment: '' });
    await settle();
    expect(api.calls.filter((c) => c.startsWith('PUT'))).toEqual([
      `PUT ${k(1)} bad_data e1`, `PUT ${k(1)} bad_data e2`, `PUT ${k(1)} bad_data e3`, `PUT ${k(1)} unreviewed e4`,
    ]);
    expect(api.edits.map((e) => e.review.comment)).toEqual(['Incorrect GT', 'Incorrect GT', 'Incorrect GT', '']);
    expect(api.files.get(k(1))).toMatchObject({ status: 'unreviewed', comment: '' });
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
});
