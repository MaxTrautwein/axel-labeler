// Ground-truth interpretation; mirrors backend/src/axel_labler/gt.py.
// axle_space: ';'-separated cm, one value per axle on the ground. values[1:] are the gaps between
// consecutive regular axles (front to back); values[0] is not used.
import { AxelLabels, GtState, ReviewStatus } from './models';

export interface GapRow {
  index: number;
  gtM: number | null;
  measuredM: number | null;
  deltaM: number | null;
  ok: boolean | null;
}

/** The GT state in words, with the badge tone that repeats it. */
export const GT_WORD: Record<GtState, { text: string; tone: 'success' | 'danger' | 'warning' | 'neutral' }> = {
  match: { text: 'Match', tone: 'success' },
  gap_mismatch: { text: 'Gap off', tone: 'danger' },
  count_mismatch: { text: 'Count off', tone: 'danger' },
  missing: { text: 'No GT', tone: 'neutral' },
  invalid: { text: 'Unreadable', tone: 'warning' },
  incorrect: { text: 'Incorrect', tone: 'warning' },
};

/**
 * `depends_on_ground_truth` of a prelabel: true if the axles of any type were placed using the GT
 * spacing; unknown (null or missing) counts as dependent.
 */
export function dependsOnGt(value: unknown): boolean {
  if (!value || typeof value !== 'object') return true;
  const v = value as { axle?: unknown; lift_axle?: unknown };
  return v.axle === true || v.lift_axle === true;
}

/** The imported prelabel of the doc depends on the GT (false without one). */
export function prelabelDependsOnGt(doc: Pick<AxelLabels, 'prelabel'>): boolean {
  const d = doc.prelabel?.document as { depends_on_ground_truth?: unknown } | undefined;
  return d !== undefined && dependsOnGt(d.depends_on_ground_truth);
}

/**
 * The review status after a person marks the GT incorrect: unreviewed or OK labels of a prelabel
 * that depends on the GT become Not OK (they follow the wrong spacing); otherwise it stays.
 */
export function statusAfterGtMark(status: ReviewStatus, dependsOnGt: boolean): ReviewStatus {
  return dependsOnGt && (status === 'unreviewed' || status === 'ok') ? 'not_ok' : status;
}

export interface GtComparison {
  state: GtState;
  values: number[] | null;
  rows: GapRow[];
}

const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

export function parseAxleSpace(axleSpace: string): number[] | null {
  const tokens = axleSpace.split(';').map((t) => t.trim()).filter((t) => t.length > 0);
  if (tokens.length === 0 || tokens.some((t) => !NUMBER.test(t))) return null;
  return tokens.map(Number);
}

export function compareGt(
  axleSpace: string | null | undefined,
  regularY: number[],
  tolM: number,
): GtComparison {
  if (axleSpace == null) return { state: 'missing', values: null, rows: [] };
  const values = parseAxleSpace(axleSpace);
  if (values === null) return { state: 'invalid', values: null, rows: [] };
  const ys = [...regularY].sort((a, b) => b - a);
  const gtGaps = values.slice(1).map((v) => v / 100);
  const measured = ys.slice(0, -1).map((y, i) => y - ys[i + 1]);
  const rows: GapRow[] = [];
  for (let i = 0; i < Math.max(gtGaps.length, measured.length); i++) {
    const g = i < gtGaps.length ? gtGaps[i] : null;
    const m = i < measured.length ? measured[i] : null;
    const d = g !== null && m !== null ? m - g : null;
    rows.push({ index: i, gtM: g, measuredM: m, deltaM: d, ok: d === null ? null : Math.abs(d) <= tolM });
  }
  let state: GtState = 'match';
  if (ys.length !== values.length) state = 'count_mismatch';
  else if (rows.some((r) => r.ok === false)) state = 'gap_mismatch';
  return { state, values, rows };
}

/** Axle positions (front to back) when the regular axle number anchorIndex (0 = front-most) sits at anchorY. */
export function gtPositions(anchorY: number, values: number[], anchorIndex = 0): number[] {
  const out = [0];
  for (const v of values.slice(1)) out.push(out[out.length - 1] - v / 100);
  const shift = anchorY - out[anchorIndex];
  return out.map((y) => y + shift);
}

/** The GT axles drawn as dashed circles: centres along y (front to back), at the anchor's height and size. */
export interface GtGuide {
  positions: number[];
  z: number;
  radius: number;
}

/**
 * The GT guide hung on the front-most regular axle (as the labeling view without a selection); null
 * without readable GT values or without a regular axle.
 */
export function gtGuideFront(
  axles: readonly { type: string; y: number; z: number; radius: number }[],
  values: number[] | null,
): GtGuide | null {
  if (!values) return null;
  const front = axles.filter((a) => a.type === 'axle').sort((a, b) => b.y - a.y)[0];
  return front ? { positions: gtPositions(front.y, values, 0), z: front.z, radius: front.radius } : null;
}
