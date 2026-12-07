// Pointer gestures of the review screen (swipes, pans, pinches, taps) without the DOM: positions in
// CSS px, times in ms. Plain pointer events feed them; there is no gesture library.

export type Swipe = 'left' | 'right' | 'up' | 'down';

/** Starting values; tune them on the phone. */
export const SWIPE = {
  /** A swipe goes at least this far (px)… */
  minPx: 80,
  /** …and at least this share of the width (left/right) or height (up/down). */
  widthShare: 0.3,
  heightShare: 0.2,
  /** A shorter flick counts from this distance on (px)… */
  flickPx: 40,
  /** …at this speed (px/ms). */
  flickSpeed: 0.6,
  /** The main direction must lead the other by this ratio. */
  dominance: 1.2,
};

/** Taps: moved less than TAP_PX, shorter than TAP_MS; a double tap comes within these of the first. */
const TAP_PX = 10;
const TAP_MS = 300;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;
/** The release speed is taken over this last stretch of the movement (ms). */
const VELOCITY_MS = 80;

/** The distance a swipe in this direction needs (in an area of w × h px). */
function needed(horizontal: boolean, w: number, h: number): number {
  return Math.max(SWIPE.minPx, horizontal ? SWIPE.widthShare * w : SWIPE.heightShare * h);
}

/** The direction the movement points in, if one dominates. */
function dominant(dx: number, dy: number): Swipe | null {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax >= ay * SWIPE.dominance && ax > 0) return dx > 0 ? 'right' : 'left';
  if (ay >= ax * SWIPE.dominance && ay > 0) return dy > 0 ? 'down' : 'up';
  return null;
}

/**
 * The swipe a released drag makes: far enough in one dominant direction, or a fast flick in it.
 * dx, dy: the whole movement; vx, vy: the speed at release (px/ms); w × h: the area swiped on.
 */
export function classifySwipe(dx: number, dy: number, vx: number, vy: number, w: number, h: number): Swipe | null {
  const dir = dominant(dx, dy);
  if (!dir) return null;
  const horizontal = dir === 'left' || dir === 'right';
  const d = horizontal ? dx : dy;
  const v = horizontal ? vx : vy;
  if (Math.abs(d) >= needed(horizontal, w, h)) return dir;
  return Math.abs(d) >= SWIPE.flickPx && Math.abs(v) >= SWIPE.flickSpeed && Math.sign(v) === Math.sign(d) ? dir : null;
}

/** While dragging: the direction it would go, and how close it is to the distance a swipe needs (0…1). */
export function swipeHint(dx: number, dy: number, w: number, h: number): { dir: Swipe; t: number } | null {
  const dir = dominant(dx, dy);
  if (!dir) return null;
  const horizontal = dir === 'left' || dir === 'right';
  return { dir, t: Math.min(1, Math.abs(horizontal ? dx : dy) / needed(horizontal, w, h)) };
}

/** What a pointer move did. */
export interface GestureMove {
  /** `drag`: one pointer down; `pinch`: two or more (the first two count). */
  kind: 'drag' | 'pinch';
  /** drag: movement since the gesture started. */
  dx: number;
  dy: number;
  /** Movement since the last move (pinch: of the midpoint), for panning. */
  stepX: number;
  stepY: number;
  /** pinch: change of the finger distance since the last move (1 = none), about (cx, cy). */
  factor: number;
  cx: number;
  cy: number;
}

/** How a gesture ended (the last pointer went up). */
export interface GestureEnd {
  dx: number;
  dy: number;
  /** Speed at release (px/ms). */
  vx: number;
  vy: number;
  /** More than one pointer was down at some time: never a swipe or a tap. */
  multi: boolean;
  tap: boolean;
  /** The second of two taps close in time and place. */
  doubleTap: boolean;
}

interface Sample {
  x: number;
  y: number;
  t: number;
}

interface Track {
  x: number;
  y: number;
  samples: Sample[];
}

/**
 * Follows the pointers of one gesture: from the first pointer down to the last pointer up. A second
 * pointer turns it into a pinch for good (`multi`); lifting one of two goes on as a drag (a pan).
 */
export class PointerTracker {
  private readonly tracks = new Map<number, Track>();
  private start: Sample = { x: 0, y: 0, t: 0 };
  private lastTap: Sample | null = null;
  multi = false;

  get count(): number {
    return this.tracks.size;
  }

  down(id: number, x: number, y: number, t: number): void {
    if (this.tracks.size === 0) {
      this.multi = false;
      this.start = { x, y, t };
    } else {
      this.multi = true;
    }
    this.tracks.set(id, { x, y, samples: [{ x, y, t }] });
  }

  move(id: number, x: number, y: number, t: number): GestureMove | null {
    const p = this.tracks.get(id);
    if (!p) return null;
    if (this.tracks.size >= 2) {
      const [a, b] = [...this.tracks.values()];
      const before = pair(a, b);
      this.place(p, x, y, t);
      const after = pair(a, b);
      return {
        kind: 'pinch', dx: x - this.start.x, dy: y - this.start.y,
        stepX: after.cx - before.cx, stepY: after.cy - before.cy,
        factor: before.d >= 1 && after.d >= 1 ? after.d / before.d : 1, cx: after.cx, cy: after.cy,
      };
    }
    const stepX = x - p.x;
    const stepY = y - p.y;
    this.place(p, x, y, t);
    return { kind: 'drag', dx: x - this.start.x, dy: y - this.start.y, stepX, stepY, factor: 1, cx: x, cy: y };
  }

  /** The end of the gesture when the last pointer goes up; null while others are still down. */
  up(id: number, x: number, y: number, t: number): GestureEnd | null {
    const p = this.tracks.get(id);
    if (!p) return null;
    this.place(p, x, y, t);
    this.tracks.delete(id);
    if (this.tracks.size > 0) return null;
    const dx = x - this.start.x;
    const dy = y - this.start.y;
    const from = p.samples.find((s) => s.t >= t - VELOCITY_MS) ?? p.samples[p.samples.length - 1];
    const dt = t - from.t;
    const vx = dt > 0 ? (x - from.x) / dt : 0;
    const vy = dt > 0 ? (y - from.y) / dt : 0;
    const tap = !this.multi && Math.hypot(dx, dy) < TAP_PX && t - this.start.t < TAP_MS;
    const last = this.lastTap;
    const doubleTap = tap && last !== null && t - last.t < DOUBLE_TAP_MS && Math.hypot(x - last.x, y - last.y) < DOUBLE_TAP_PX;
    this.lastTap = tap && !doubleTap ? { x, y, t } : null;
    return { dx, dy, vx, vy, multi: this.multi, tap, doubleTap };
  }

  /** The browser took the gesture over (pointercancel), or it is dropped: forget it. */
  cancel(): void {
    this.tracks.clear();
    this.lastTap = null;
  }

  private place(p: Track, x: number, y: number, t: number): void {
    p.x = x;
    p.y = y;
    p.samples.push({ x, y, t });
    // keep what the release speed needs (and one older sample)
    while (p.samples.length > 2 && p.samples[1].t < t - VELOCITY_MS) p.samples.shift();
  }
}

function pair(a: Track, b: Track): { cx: number; cy: number; d: number } {
  return { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
}
