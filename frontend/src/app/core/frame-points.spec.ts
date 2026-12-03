import { TestBed } from '@angular/core/testing';

import { Api, computeBounds } from './api';
import { FramePointsStore, combineFrames } from './frame-points';
import { Points } from './models';

function cloud(...xyzr: number[][]): Points {
  const data = new Float32Array(xyzr.flat());
  return { data, count: xyzr.length, bounds: computeBounds(data) };
}

describe('combineFrames', () => {
  it('concatenates the frames and remembers the frame of each point', () => {
    const set = combineFrames([7, 3], [cloud([0, 1, 2, 3], [4, 5, 6, 7]), cloud([-1, 9, 0.5, 1])]);
    expect(set.frames).toEqual([7, 3]);
    expect(set.points.count).toBe(3);
    expect([...set.points.data]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, -1, 9, 0.5, 1]);
    expect([...set.frameOf]).toEqual([0, 0, 1]);
    expect(set.points.bounds).toMatchObject({ xMin: -1, xMax: 4, yMin: 1, yMax: 9, zMin: 0.5, zMax: 6 });
  });

  it('gives an empty set without frames', () => {
    const set = combineFrames([], []);
    expect(set.points.count).toBe(0);
    expect(set.frameOf.length).toBe(0);
  });
});

describe('FramePointsStore', () => {
  let calls: number[];

  beforeEach(() => {
    calls = [];
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{
        provide: Api,
        useValue: {
          points: (_id: string, n: number) => {
            calls.push(n);
            return Promise.resolve(cloud([n, n, n, n]));
          },
        },
      }],
    });
  });

  it('loads the frames once and toggles them', async () => {
    const store = TestBed.inject(FramePointsStore);
    await store.load('veh-0001', [1, 2, 3]);
    await store.load('veh-0001', [1, 2, 3]);
    expect(calls).toEqual([1, 2, 3]);
    expect(store.set()?.points.count).toBe(3);
    expect(store.loading()).toBe(0);

    store.toggle(2);
    expect([...store.hidden()]).toEqual([2]);
    store.toggle(2);
    expect(store.hidden().size).toBe(0);
    store.solo(3);
    expect([...store.hidden()].sort()).toEqual([1, 2]);
    store.showAll();
    expect(store.hidden().size).toBe(0);

    store.toggle(1);
    await store.load('veh-0002', [5]);
    expect(store.hidden().size).toBe(0);
    expect(store.set()?.frames).toEqual([5]);
  });
});
