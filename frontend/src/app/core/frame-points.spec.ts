import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { Api, parseFrameSet } from './api';
import { FramePointsStore } from './frame-points';
import { FrameSet } from './models';

/** A response body as the server sends it: the points, then the frame position of each point. */
function body(points: number[][], positions: number[]): ArrayBuffer {
  const buffer = new ArrayBuffer(points.length * 18);
  new Float32Array(buffer, 0, points.length * 4).set(points.flat());
  new Uint16Array(buffer, points.length * 16, points.length).set(positions);
  return buffer;
}

describe('parseFrameSet', () => {
  it('splits the points from the frame of each point', () => {
    const set = parseFrameSet(body([[0, 1, 2, 3], [4, 5, 6, 7], [-1, 9, 0.5, 1]], [1, 1, 0]), '1001,1007');
    expect(set.frames).toEqual([1001, 1007]);
    expect(set.points.count).toBe(3);
    expect([...set.points.data]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, -1, 9, 0.5, 1]);
    expect([...set.frameOf]).toEqual([1, 1, 0]);
    expect(set.points.bounds).toMatchObject({ xMin: -1, xMax: 4, yMin: 1, yMax: 9, zMin: 0.5, zMax: 6 });
    expect(set.sameTransform).toBe(false);
    expect(parseFrameSet(body([[0, 0, 0, 0]], [0]), '1', true).sameTransform).toBe(true);
  });

  it('gives an empty set without points and rejects a truncated body', () => {
    const set = parseFrameSet(new ArrayBuffer(0), '');
    expect(set.points.count).toBe(0);
    expect(set.frames).toEqual([]);
    expect(() => parseFrameSet(new ArrayBuffer(17), '1')).toThrow();
  });
});

describe('FramePointsStore', () => {
  let calls: string[];

  beforeEach(() => {
    calls = [];
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{
        provide: Api,
        useValue: {
          selectedFrames: (id: string): Promise<FrameSet> => {
            calls.push(id);
            if (id === 'gone') return Promise.reject(new HttpErrorResponse({ status: 404 }));
            if (id === 'broken') return Promise.reject(new HttpErrorResponse({ status: 500 }));
            return Promise.resolve(parseFrameSet(body([[1, 1, 1, 1], [2, 2, 2, 2], [3, 3, 3, 3]], [0, 1, 2]), '1,2,3'));
          },
        },
      }],
    });
  });

  it('loads a vehicle once and toggles its frames', async () => {
    const store = TestBed.inject(FramePointsStore);
    await store.load('veh-0001');
    await store.load('veh-0001');
    expect(calls).toEqual(['veh-0001']);
    expect(store.set()?.points.count).toBe(3);
    expect(store.loading()).toBe(false);

    store.toggle(2);
    expect([...store.hidden()]).toEqual([2]);
    store.toggle(2);
    expect(store.hidden().size).toBe(0);
    store.solo(3);
    expect([...store.hidden()].sort()).toEqual([1, 2]);
    store.showAll();
    expect(store.hidden().size).toBe(0);

    store.toggle(1);
    await store.load('veh-0002');
    expect(store.hidden().size).toBe(0);
  });

  it('tells a missing file from a failure, and retries only the failure', async () => {
    const store = TestBed.inject(FramePointsStore);
    await store.load('gone');
    expect(store.missing()).toBe(true);
    expect(store.error()).toBeNull();
    await store.load('gone');
    await store.load('broken');
    expect(store.missing()).toBe(false);
    expect(store.error()).toContain('failed');
    await store.load('broken');
    expect(calls).toEqual(['gone', 'broken', 'broken']);
  });
});
