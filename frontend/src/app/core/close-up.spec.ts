import { closeUpWindow, ownSegment } from './close-up';

describe('axle close-ups', () => {
  it('fit the same window size around each axle', () => {
    const front = { y: 4, z: 0.3, radius: 0.3 };
    const rear = { y: 1.2, z: 0.35, radius: 0.35 };
    const w = closeUpWindow([front, rear], front);
    expect(w.u1 - w.u0).toBeCloseTo(2 * 1.3 * 0.35);
    expect((w.u0 + w.u1) / 2).toBeCloseTo(4);
    expect(w.v0).toBeCloseTo(-0.15);
    expect(w.v1).toBeCloseTo(0.9);
    const r = closeUpWindow([front, rear], rear);
    expect((r.u0 + r.u1) / 2).toBeCloseTo(1.2);
    expect(r.u1 - r.u0).toBeCloseTo(w.u1 - w.u0);
    expect([r.v0, r.v1]).toEqual([w.v0, w.v1]);
  });

  it('give each axle the part up to halfway to its neighbours', () => {
    const ys = [9, 5, 3.6]; // front first
    expect(ownSegment(ys, 0)).toEqual([7, Infinity]);
    expect(ownSegment(ys, 1)).toEqual([4.3, 7]);
    expect(ownSegment(ys, 2)).toEqual([-Infinity, 4.3]);
    expect(ownSegment([2], 0)).toEqual([-Infinity, Infinity]);
  });
});
