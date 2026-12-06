import { TestBed } from '@angular/core/testing';

import { Api, computeBounds } from './api';
import { EditorStore, normalizeAxle, round4, shiftAxles, snapToGt } from './editor';
import { AxelLabels, EditAxle, FrameSet, Points } from './models';
import { STORAGE_KEY, SettingsStore } from './settings';

describe('normalizeAxle', () => {
  const base = { type: 'axle' as const, y: 1, z: 0.5, radius: 0.5, x_min: 1.6, x_max: 2.0, prelabel_index: null };

  it('rounds like the server', () => {
    expect(round4(1.234567)).toBe(1.2346);
    expect(normalizeAxle({ ...base, y: 1.234567 }).y).toBe(1.2346);
  });

  it('keeps the axle valid', () => {
    const a = normalizeAxle({ ...base, radius: -1, z: -2, x_min: 2.5, x_max: 2.0 });
    expect(a.radius).toBeGreaterThan(0);
    expect(a.z).toBeGreaterThan(0);
    expect(a.x_min).toBeLessThan(a.x_max);
  });
});

describe('snapToGt', () => {
  const axle = (key: number, y: number, type: EditAxle['type'] = 'axle'): EditAxle => ({
    key, type, y, z: 0.5 + key / 100, radius: 0.5, x_min: 1.6, x_max: 2.0, prelabel_index: null,
  });
  const gt = [0, 400, 130];
  const ys = (axles: EditAxle[]) => Object.fromEntries(axles.map((a) => [a.key, a.y]));

  it('moves the other regular axles onto the GT spacing around the anchor', () => {
    const axles = [axle(1, 10.2), axle(2, 6), axle(3, 4.5), axle(4, 8, 'lift_axle'), axle(5, 2)];
    const out = snapToGt(axles, 2, gt)!;
    expect(ys(out)).toEqual({ 1: 10, 2: 6, 3: 4.7, 4: 8, 5: 2 });
    expect(out[1]).toBe(axles[1]);
    expect(out[0].z).toBe(axles[0].z);
    expect(out[0].x_min).toBe(1.6);
  });

  it('needs a regular anchor with a GT position', () => {
    const axles = [axle(1, 10), axle(2, 6), axle(3, 4.5), axle(4, 3), axle(5, 8, 'lift_axle')];
    expect(snapToGt(axles, 5, gt)).toBeNull();
    expect(snapToGt(axles, 4, gt)).toBeNull();
    expect(snapToGt(axles, 9, gt)).toBeNull();
  });

  it('takes the rank from the state before the edit', () => {
    const before = [axle(1, 10), axle(2, 6), axle(3, 4.7)];
    const dragged = [axle(1, 10), axle(2, 11), axle(3, 4.7)];
    expect(ys(snapToGt(dragged, 2, gt, before)!)).toEqual({ 1: 15, 2: 11, 3: 9.7 });
  });
});

describe('shiftAxles', () => {
  it('moves every axle along y only, keeping the rest', () => {
    const axles: EditAxle[] = [
      { key: 1, type: 'axle', y: 9.12, z: 0.5, radius: 0.5, x_min: 1.6, x_max: 2.0, prelabel_index: null },
      { key: 2, type: 'lift_axle', y: 5.0, z: 0.7, radius: 0.45, x_min: 1.6, x_max: 2.0, prelabel_index: null },
    ];
    const out = shiftAxles(axles, -3.00004);
    expect(out.map((a) => a.y)).toEqual([6.12, 2]);
    expect(out.map((a) => [a.key, a.type, a.z, a.radius, a.x_min])).toEqual([
      [1, 'axle', 0.5, 0.5, 1.6],
      [2, 'lift_axle', 0.7, 0.45, 1.6],
    ]);
  });
});

describe('EditorStore point source of the aggregate', () => {
  const cloud = (n: number): Points => {
    const data = new Float32Array(n * 4).fill(n);
    return { data, count: n, bounds: computeBounds(data) };
  };
  const aggregate = cloud(2);
  const dense = cloud(5);
  const frame = cloud(3);
  let selectedCalls: string[];

  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    selectedCalls = [];
    const doc = { axles: [], review: { status: 'unreviewed', comment: '' } } as unknown as AxelLabels;
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{
        provide: Api,
        useValue: {
          frames: () => Promise.resolve([]),
          vehicle: () => Promise.resolve({
            etag: 'e',
            body: { doc, summary: null, vehicle: null, stale: false, prelabel_updated: false, warnings: [], selected_prelabel: null },
          }),
          points: (_id: string, n: number | null) => Promise.resolve(n === null ? aggregate : frame),
          selectedFrames: (id: string): Promise<FrameSet> => {
            selectedCalls.push(id);
            return Promise.resolve({ frames: [1], points: dense, frameOf: new Uint16Array(5), sameTransform: true });
          },
        },
      }],
    });
  });

  it('shows the selected frames only for the aggregate, once they are loaded', async () => {
    const settings = TestBed.inject(SettingsStore);
    const ed = TestBed.inject(EditorStore);
    await ed.load('veh-0001', null);
    TestBed.tick();
    expect(selectedCalls).toEqual([]); // not asked for: not loaded
    expect(ed.points()).toBe(aggregate);

    settings.patchView({ aggregatePoints: 'selected_frames' });
    expect(ed.points()).toBe(aggregate); // until they are there
    TestBed.tick();
    await new Promise((r) => setTimeout(r));
    expect(selectedCalls).toEqual(['veh-0001']);
    expect(ed.showsSelectedFrames()).toBe(true);
    expect(ed.points()).toBe(dense);
    expect(ed.loadedPoints()).toBe(aggregate);
    expect(ed.pointSize()).toBe(settings.view().framePointSize);

    await ed.load('veh-0001', 7); // a single frame shows its own points
    expect(ed.showsSelectedFrames()).toBe(false);
    expect(ed.points()).toBe(frame);

    settings.patchView({ aggregatePoints: 'aggregate' });
    await ed.load('veh-0001', null);
    expect(ed.points()).toBe(aggregate);
    expect(ed.pointSize()).toBe(settings.view().pointSize);
  });
});
