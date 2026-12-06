// Comparison of the prelabel of selected_frames.pcd with the aggregate's labels (read-only).
import { LabelAxle, PrelabelAxle } from './models';

/** A prelabel axle farther than this along y from every free label axle has no match (m). */
export const MATCH_REACH_M = 0.5;

export interface ComparedAxle<L> {
  /** Position in the prelabel's `axles`. */
  index: number;
  axle: PrelabelAxle;
  label: L | null;
  /** prelabel − label (m); null without a match. */
  dy: number | null;
  dz: number | null;
  dr: number | null;
}

export interface AxleComparison<L> {
  /** The prelabel axles, front to back. */
  rows: ComparedAxle<L>[];
  /** Label axles no prelabel axle was matched to, front to back. */
  onlyInLabels: L[];
}

/**
 * Pair the prelabel axles with the label axles by their position along y: the closest pairs first,
 * each axle at most once, at most `reach` apart. The type is not considered.
 */
export function compareAxles<L extends LabelAxle>(
  prelabel: PrelabelAxle[],
  labels: L[],
  reach = MATCH_REACH_M,
): AxleComparison<L> {
  const pairs: [number, number, number][] = [];
  prelabel.forEach((p, i) =>
    labels.forEach((l, j) => {
      const d = Math.abs(p.y - l.y);
      if (d <= reach) pairs.push([d, i, j]);
    }),
  );
  pairs.sort((a, b) => a[0] - b[0]);
  const labelOf = new Map<number, number>();
  const used = new Set<number>();
  for (const [, i, j] of pairs) {
    if (labelOf.has(i) || used.has(j)) continue;
    labelOf.set(i, j);
    used.add(j);
  }
  const rows = prelabel.map((axle, index): ComparedAxle<L> => {
    const j = labelOf.get(index);
    const label = j === undefined ? null : labels[j];
    if (label === null) return { index, axle, label, dy: null, dz: null, dr: null };
    return { index, axle, label, dy: axle.y - label.y, dz: axle.z - label.z, dr: axle.radius - label.radius };
  });
  rows.sort((a, b) => b.axle.y - a.axle.y);
  const onlyInLabels = labels.filter((_, j) => !used.has(j)).sort((a, b) => b.y - a.y);
  return { rows, onlyInLabels };
}
