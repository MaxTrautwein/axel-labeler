import { compareAxles } from './compare';
import { LabelAxle, PrelabelAxle } from './models';

const pre = (y: number, type: PrelabelAxle['type'] = 'axle'): PrelabelAxle => ({
  type, y, z: 0.5, radius: 0.5, x_min: null, x_max: null, score: null,
});
const label = (y: number, z = 0.5, radius = 0.5): LabelAxle => ({
  type: 'axle', y, z, radius, x_min: -0.4, x_max: 0, prelabel_index: null, uncertain_axle: false, uncertain_lift: false,
});

describe('compareAxles', () => {
  it('pairs by position along y, closest pairs first, each axle once', () => {
    const labels = [label(1.0), label(4.0, 0.48, 0.52), label(9.0)];
    // 4.1 and 3.95 both are near 4.0: the closer one (3.95) gets it, 4.1 has no other match
    const c = compareAxles([pre(4.1), pre(0.98), pre(3.95)], labels);
    expect(c.rows.map((r) => [r.index, r.label?.y ?? null])).toEqual([[0, null], [2, 4.0], [1, 1.0]]);
    const at4 = c.rows[1];
    expect(at4.dy).toBeCloseTo(-0.05);
    expect(at4.dz).toBeCloseTo(0.02);
    expect(at4.dr).toBeCloseTo(-0.02);
    expect(c.rows[0].dy).toBeNull();
    expect(c.onlyInLabels.map((a) => a.y)).toEqual([9.0]);
  });

  it('leaves axles farther apart than the reach unmatched', () => {
    const c = compareAxles([pre(2.0, 'lift_axle')], [label(2.6)]);
    expect(c.rows[0].label).toBeNull();
    expect(c.onlyInLabels.length).toBe(1);
    expect(compareAxles([pre(2.0, 'lift_axle')], [label(2.4)]).rows[0].label?.y).toBe(2.4); // any type
    expect(compareAxles([], []).rows).toEqual([]);
  });
});
