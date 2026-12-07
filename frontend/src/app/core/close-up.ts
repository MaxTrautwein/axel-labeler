/** Geometry of the axle close-ups (lower view): the window of a cell and the part it belongs to. */

interface Circle {
  y: number;
  z: number;
  radius: number;
}

/** World window (y from u0 to u1, z from v0 to v1). */
export interface Window {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

/** Margin around the largest wheel along y, in radii. */
const HALF_WIDTH_R = 1.3;

/**
 * The window a cell fits around its axle `a`: the same size in every cell (so they share the scale).
 * Vertically from below the ground to above the highest wheel. Along y only a little more than the
 * largest wheel: a narrow cell zooms in on its wheel, a wide one shows the neighbours as well.
 */
export function closeUpWindow(axles: readonly Circle[], a: Circle): Window {
  const rMax = Math.max(a.radius, ...axles.map((x) => x.radius));
  const top = Math.max(a.z + a.radius, ...axles.map((x) => x.z + x.radius)) + 0.2;
  const half = HALF_WIDTH_R * rMax;
  return { u0: a.y - half, u1: a.y + half, v0: -0.15, v1: top };
}

/**
 * The part of the vehicle along y that belongs to axle `i` of `ys` (sorted front first, y
 * descending): from halfway to the axle behind to halfway to the axle in front; open at the ends.
 */
export function ownSegment(ys: readonly number[], i: number): [number, number] {
  const lo = i + 1 < ys.length ? (ys[i] + ys[i + 1]) / 2 : -Infinity;
  const hi = i > 0 ? (ys[i - 1] + ys[i]) / 2 : Infinity;
  return [lo, hi];
}
