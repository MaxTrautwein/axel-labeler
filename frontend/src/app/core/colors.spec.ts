import {
  ChannelScale, DEPTH_LUT_SIZE, LUT_SIZE, PALETTES, buildDepthLut, buildLut, colorize, depthIndex, depthReference, localDepthReference,
  percentile,
} from './colors';
import { Points, STRIDE } from './models';

function cloud(values: { x?: number; r?: number }[]): Points {
  const data = new Float32Array(values.length * STRIDE);
  values.forEach((v, i) => {
    data[i * STRIDE] = v.x ?? 0;
    data[i * STRIDE + 3] = v.r ?? 0;
  });
  const xs = values.map((v) => v.x ?? 0);
  const rs = values.map((v) => v.r ?? 0);
  return {
    data,
    count: values.length,
    bounds: {
      xMin: Math.min(...xs), xMax: Math.max(...xs), yMin: 0, yMax: 1, zMin: 0, zMax: 1,
      rMin: Math.min(...rs), rMax: Math.max(...rs),
    },
  };
}

const AUTO: ChannelScale = { mode: 'auto', log: false, lowPct: 0, highPct: 100, min: 0, max: 1 };

describe('colorize', () => {
  it('stretches x over the vehicle bounds in auto mode', () => {
    const c = colorize(cloud([{ x: 0 }, { x: 1 }, { x: 2 }]), 'x', AUTO);
    expect([...c.index!]).toEqual([0, Math.round((LUT_SIZE - 1) / 2), LUT_SIZE - 1]);
    expect([c.lo, c.hi]).toEqual([0, 2]);
  });

  it('clamps to a fixed range, the same for every vehicle', () => {
    const fixed: ChannelScale = { ...AUTO, mode: 'fixed', min: 1, max: 2 };
    const c = colorize(cloud([{ x: 0 }, { x: 1.5 }, { x: 5 }]), 'x', fixed);
    expect(c.index![0]).toBe(0);
    expect(c.index![2]).toBe(LUT_SIZE - 1);
    expect([c.lo, c.hi]).toEqual([1, 2]);
  });

  it('keeps typical reflectivity apart from retroreflectors with the log stretch', () => {
    // median ~36, a few percent at several thousand (like vehicle 73f25491)
    const values = [
      ...Array.from({ length: 95 }, (_, i) => ({ r: 4 + i })),
      ...Array.from({ length: 5 }, () => ({ r: 5000 })),
    ];
    const scale: ChannelScale = { ...AUTO, lowPct: 1, highPct: 99 };
    const median = 50;
    const linear = colorize(cloud(values), 'reflectivity', scale).index![median];
    const log = colorize(cloud(values), 'reflectivity', { ...scale, log: true }).index![median];
    expect(linear).toBeLessThan(2);
    expect(log).toBeGreaterThan(LUT_SIZE / 4);
  });

  it('returns no colours for "none" or no points', () => {
    expect(colorize(cloud([{ x: 1 }]), 'none', AUTO).index).toBeNull();
    expect(colorize(null, 'x', AUTO).index).toBeNull();
  });

  it('uses nearest-rank percentiles', () => {
    const s = Array.from({ length: 100 }, (_, i) => i);
    expect(percentile(s, 0)).toBe(0);
    expect(percentile(s, 50)).toBe(50);
    expect(percentile(s, 100)).toBe(99);
    expect(percentile([], 50)).toBe(0);
  });
});

describe('buildLut', () => {
  it('reverses and caches', () => {
    const a = buildLut('viridis');
    const r = buildLut('viridis', true);
    expect(r.css[0]).toBe(a.css[LUT_SIZE - 1]);
    expect(buildLut('viridis')).toBe(a);
  });
});

/** Points from [x, y, z, reflectivity] rows, as Float32 as the app loads them. */
function rows(list: number[][]): Points {
  const data = new Float32Array(list.flat());
  const col = (c: number) => list.map((r) => r[c]);
  const [xs, ys, zs, rs] = [col(0), col(1), col(2), col(3)];
  return {
    data,
    count: list.length,
    bounds: {
      xMin: Math.min(...xs), xMax: Math.max(...xs), yMin: Math.min(...ys), yMax: Math.max(...ys),
      zMin: Math.min(...zs), zMax: Math.max(...zs), rMin: Math.min(...rs), rMax: Math.max(...rs),
    },
  };
}

describe('depth colouring', () => {
  // Synthetic test vectors of the reference implementation: a near side at x = -0.20 for y < 3 and at
  // -0.35 beyond, two rows of points (z 0.3 and 0.6, y every 0.1 m from 0.0137), three high points
  // (they only set the y range) and ten probes (points 123..132) at z 0.45.
  const list: number[][] = [];
  for (let k = 0; k < 60; k++) {
    const y = 0.0137 + 0.1 * k;
    const x = k < 30 ? -0.2 : -0.35;
    list.push([x, y, 0.3, 10], [x, y, 0.6, 10]);
  }
  list.push([0, 0, 2, 10], [0, 3, 2, 10], [0, 6, 2, 10]);
  const probes = [
    { x: -0.2, y: 1.5, ref: -0.2, index: 232, rgb: [229, 81, 18] },
    { x: -0.25, y: 1.5, ref: -0.2, index: 174, rgb: [239, 195, 54] },
    { x: -0.32, y: 1.5, ref: -0.2, index: 93, rgb: [63, 242, 142] },
    { x: -0.41, y: 1.5, ref: -0.2, index: 0, rgb: [70, 76, 86] },
    { x: -0.35, y: 4.5, ref: -0.35, index: 232, rgb: [229, 81, 18] },
    { x: -0.4, y: 4.5, ref: -0.35, index: 174, rgb: [239, 195, 54] },
    { x: -0.5, y: 4.5, ref: -0.35, index: 59, rgb: [42, 201, 214] },
    { x: -0.6, y: 4.5, ref: -0.35, index: 0, rgb: [70, 76, 86] },
    { x: -0.3, y: 0.05, ref: -0.2, index: 116, rgb: [129, 249, 88] },
    { x: -0.3, y: 3.0, ref: -0.2, index: 116, rgb: [129, 249, 88] },
  ];
  for (const p of probes) list.push([p.x, p.y, 0.45, 10]);
  const pts = rows(list);
  const first = 123;

  it('finds the near side of the whole vehicle and locally', () => {
    expect(depthReference(pts)).toBeCloseTo(-0.2, 6);
    const ref = localDepthReference(pts);
    probes.forEach((p, k) => expect(ref[first + k]).toBeCloseTo(p.ref, 6));
  });

  it('reproduces the indices and colours of the reference', () => {
    const index = depthIndex(pts, -0.02, 0.2);
    const lut = buildDepthLut('dark');
    expect(probes.map((_, k) => index[first + k])).toEqual(probes.map((p) => p.index));
    expect(probes.map((_, k) => lut.rgb[index[first + k]])).toEqual(probes.map((p) => p.rgb));
  });

  it('has grey for deeper, then trimmed turbo from the far end to the near end', () => {
    const dark = buildDepthLut('dark');
    expect(dark.rgb.length).toBe(DEPTH_LUT_SIZE);
    expect(dark.rgb[0]).toEqual([70, 76, 86]);
    expect(dark.rgb[1]).toEqual([66, 89, 193]);
    expect(dark.rgb[255]).toEqual([196, 43, 8]);
    expect(buildDepthLut('dark')).toBe(dark);
    const light = buildDepthLut('light');
    expect(light.css[0]).not.toBe(dark.css[0]);
    expect(light.rgb[0]).toEqual([1, 3, 5].map((i) => parseInt(PALETTES.light.depthBeyond.slice(i, i + 2), 16)));
    expect(light.rgb.slice(1)).toEqual(dark.rgb.slice(1));
    // the colour bar starts at the near end
    expect(dark.gradient.startsWith(`linear-gradient(to right, ${dark.css[255]}`)).toBe(true);
  });

  it('is a colour mode with the window as its range', () => {
    const c = colorize(pts, 'depth', { ...AUTO, min: -0.02, max: 0.2 });
    expect([c.lo, c.hi, c.log]).toEqual([-0.02, 0.2, false]);
    expect(c.index![first]).toBe(232);
  });
});
