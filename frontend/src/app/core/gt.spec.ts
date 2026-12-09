import { AxelLabels } from './models';
import {
  compareGt, dependsOnGt, gtGuideFront, gtPositions, parseAxleSpace, prelabelDependsOnGt, statusAfterGtMark,
} from './gt';

describe('ground truth', () => {
  it('parses verbatim axle_space strings', () => {
    expect(parseAxleSpace('0;411;133')).toEqual([0, 411, 133]);
    expect(parseAxleSpace(' 0 ; 360.5 ;')).toEqual([0, 360.5]);
    for (const bad of ['', ';', 'a;b', '3,5;2']) expect(parseAxleSpace(bad)).toBeNull();
  });

  it('compares like the backend', () => {
    const ys = [9.13, 5.02, 3.69];
    expect(compareGt('0;411;133', ys, 0.1).state).toBe('match');
    expect(compareGt('0;411;133', [...ys].reverse(), 0.1).state).toBe('match');
    expect(compareGt('0;411;150', ys, 0.1).state).toBe('gap_mismatch');
    expect(compareGt('0;411', ys, 0.1).state).toBe('count_mismatch');
    expect(compareGt('x', ys, 0.1).state).toBe('invalid');
    expect(compareGt(null, ys, 0.1).state).toBe('missing');
    const rows = compareGt('0;411;150', ys, 0.1).rows;
    expect(rows.map((r) => r.ok)).toEqual([true, false]);
    expect(rows[1].deltaM).toBeCloseTo(1.33 - 1.5);
  });

  it('places GT axles behind the anchor', () => {
    const p = gtPositions(10, [0, 400, 130]);
    expect(p[0]).toBe(10);
    expect(p[1]).toBeCloseTo(6);
    expect(p[2]).toBeCloseTo(4.7);
  });

  it('places GT axles around an anchor further back', () => {
    const p = gtPositions(6, [0, 400, 130], 1);
    expect(p[0]).toBeCloseTo(10);
    expect(p[1]).toBe(6);
    expect(p[2]).toBeCloseTo(4.7);
  });

  it('hangs the guide on the front-most regular axle', () => {
    const axles = [
      { type: 'axle', y: 6, z: 0.5, radius: 0.5 },
      { type: 'lift_axle', y: 12, z: 0.7, radius: 0.4 },
      { type: 'axle', y: 10, z: 0.52, radius: 0.51 },
    ];
    const g = gtGuideFront(axles, [0, 400, 130])!;
    expect(g.z).toBe(0.52);
    expect(g.radius).toBe(0.51);
    expect(g.positions[0]).toBe(10);
    expect(g.positions[1]).toBeCloseTo(6);
    expect(gtGuideFront(axles, null)).toBeNull();
    expect(gtGuideFront([{ type: 'lift_axle', y: 1, z: 1, radius: 1 }], [0, 400])).toBeNull();
  });

  it('tells whether a prelabel depends on the GT, like the backend', () => {
    expect(dependsOnGt(undefined)).toBe(true); // unknown counts as dependent
    expect(dependsOnGt(null)).toBe(true);
    expect(dependsOnGt({ axle: false, lift_axle: true })).toBe(true);
    expect(dependsOnGt({ axle: false, lift_axle: false })).toBe(false);
    const doc = (document: object | null) => ({ prelabel: document === null ? null : { document } }) as unknown as AxelLabels;
    expect(prelabelDependsOnGt(doc(null))).toBe(false); // labeled by hand
    expect(prelabelDependsOnGt(doc({ axles: [] }))).toBe(true);
    expect(prelabelDependsOnGt(doc({ depends_on_ground_truth: { axle: false, lift_axle: false } }))).toBe(false);
  });

  it('makes labels Not OK when the GT they follow is marked incorrect', () => {
    expect(statusAfterGtMark('unreviewed', true)).toBe('not_ok');
    expect(statusAfterGtMark('ok', true)).toBe('not_ok');
    expect(statusAfterGtMark('bad_data', true)).toBe('bad_data');
    expect(statusAfterGtMark('ok', false)).toBe('ok');
  });
});
