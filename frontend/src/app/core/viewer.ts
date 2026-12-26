import { Injectable, computed, inject, signal } from '@angular/core';

import { Api, computeBounds, errorMessage } from './api';
import { ColorBy, Palette } from './colors';
import { shortId, splitKey } from './keys';
import { FrameSet, Points, STRIDE, VehicleResponse } from './models';
import { VehicleStore } from './vehicles';

// The viewer page: its state in the URL, the frame subsets it draws, and the export file names.

/** What the viewer shows: the aggregate's own points, its selected frames, or a single frame. */
export type ViewBase = 'aggregate' | 'selected_frames' | 'frame';
export type ViewMode = '2d' | '3d';
export const CAMERAS = ['side', 'top', 'front', 'iso'] as const;
export type CameraPreset = (typeof CAMERAS)[number];
/** The point colours: a channel of the colour settings, none, or by frame (selected frames only). */
export type ViewColor = ColorBy | 'frame';
export const VIEW_COLORS: readonly ViewColor[] = ['x', 'reflectivity', 'depth', 'none', 'frame'];
export const OVERLAYS = ['labels', 'pre', 'sfpre', 'gt'] as const;
export type Overlay = (typeof OVERLAYS)[number];

export interface ViewState {
  /** Without a frame in the route: the aggregate's own points or those of its selected frames. */
  points: 'aggregate' | 'selected_frames';
  /** Frames of the selected frames switched off, sorted. */
  hidden: number[];
  mode: ViewMode;
  /** 3D: the camera preset chosen last. */
  cam: CameraPreset;
  ortho: boolean;
  show: Record<Overlay, boolean>;
  /** null: the colouring of the shared view settings. */
  color: ViewColor | null;
}

export const DEFAULT_VIEW: ViewState = {
  points: 'aggregate', hidden: [], mode: '2d', cam: 'iso', ortho: false,
  show: { labels: true, pre: false, sfpre: false, gt: false }, color: null,
};

/** The view from URL query parameters (unknown values fall back to the defaults). */
export function viewFromParams(get: (key: string) => string | null): ViewState {
  const d = DEFAULT_VIEW;
  const hidden = (get('hide') ?? '').split(',').filter((x) => /^\d+$/.test(x)).map(Number);
  const cam = get('cam');
  const color = get('color');
  const show = get('show');
  const shown = show === null ? null : show.split(',');
  return {
    points: get('base') === 'sf' ? 'selected_frames' : 'aggregate',
    hidden: [...new Set(hidden)].sort((a, b) => a - b),
    mode: get('mode') === '3d' ? '3d' : '2d',
    cam: CAMERAS.includes(cam as CameraPreset) ? (cam as CameraPreset) : d.cam,
    ortho: get('ortho') === '1',
    show: shown === null ? d.show : (Object.fromEntries(OVERLAYS.map((o) => [o, shown.includes(o)])) as Record<Overlay, boolean>),
    color: VIEW_COLORS.includes(color as ViewColor) ? (color as ViewColor) : null,
  };
}

/** Query parameters of a view; null (a default) removes the parameter. */
export function viewToParams(v: ViewState): Record<string, string | null> {
  const d = DEFAULT_VIEW;
  const shown = OVERLAYS.filter((o) => v.show[o]);
  const same = OVERLAYS.every((o) => v.show[o] === d.show[o]);
  return {
    base: v.points === 'selected_frames' ? 'sf' : null,
    hide: v.hidden.length ? [...v.hidden].sort((a, b) => a - b).join(',') : null,
    mode: v.mode === '3d' ? '3d' : null,
    cam: v.cam === d.cam ? null : v.cam,
    ortho: v.ortho ? '1' : null,
    show: same ? null : shown.join(',') || 'none',
    color: v.color,
  };
}

/** Router commands of the viewer for the aggregate (frame null) or a single frame. */
export function viewCommands(key: string, frame: number | null): (string | number)[] {
  const { day, id } = splitKey(key);
  return frame === null ? ['/view', day, id] : ['/view', day, id, 'f', frame];
}

/** The selected frames without the hidden ones: a copy of their points and frame positions (the set itself if none is hidden). */
export function subsetFrames(set: FrameSet, hidden: ReadonlySet<number>): { points: Points; frameOf: Uint16Array } {
  if (![...hidden].some((n) => set.frames.includes(n))) return { points: set.points, frameOf: set.frameOf };
  const keep = set.frames.map((n) => !hidden.has(n));
  const { data, count } = set.points;
  let n = 0;
  for (let i = 0; i < count; i++) if (keep[set.frameOf[i]]) n++;
  const out = new Float32Array(n * STRIDE);
  const frameOf = new Uint16Array(n);
  let j = 0;
  for (let i = 0; i < count; i++) {
    if (!keep[set.frameOf[i]]) continue;
    out.set(data.subarray(i * STRIDE, i * STRIDE + STRIDE), j * STRIDE);
    frameOf[j++] = set.frameOf[i];
  }
  return { points: { data: out, count: n, bounds: computeBounds(out) }, frameOf };
}

/** A colour index per point by its frame (its position in the set, cycled through `colors` colours). */
export function frameColorIndex(frameOf: Uint16Array, colors: number): Uint8Array {
  const out = new Uint8Array(frameOf.length);
  for (let i = 0; i < frameOf.length; i++) out[i] = frameOf[i] % colors;
  return out;
}

/**
 * `<short id>_<base>_<view>.png`: base `aggregate`, `selected-frames` (all of them), `frames-1-3-4`
 * (some) or `frame-12`; view `side`, `3d-iso` (a preset) or `3d` (turned by hand). The short id only,
 * no site names.
 */
export function exportName(
  key: string, base: ViewBase, frame: number | null, shownFrames: readonly number[] | null, mode: ViewMode, cam: CameraPreset | null,
): string {
  const what = base === 'frame' ? `frame-${frame}` : base === 'aggregate' ? 'aggregate'
    : shownFrames === null ? 'selected-frames' : `frames-${shownFrames.join('-')}`;
  const view = mode === '2d' ? 'side' : cam ? `3d-${cam}` : '3d';
  return `${shortId(key)}_${what}_${view}`;
}

/** A file name typed by hand, made safe (no path, no odd characters), without `.png`. */
export function cleanName(name: string): string {
  return name.trim().replace(/\.png$/i, '').replace(/[^\w.-]+/g, '_').replace(/^[._]+/, '') || 'view';
}

/** Canvas limits: iOS takes about 16.7 megapixels per canvas; desktop browsers far more. */
export const MAX_PIXELS_TOUCH = 16_777_216;
export const MAX_PIXELS = 100_000_000;

/** The image size at `scale` × the view's CSS size, and whether it fits the limits. */
export function exportSize(w: number, h: number, scale: number, maxPixels: number, maxSide: number): { w: number; h: number; ok: boolean } {
  const W = Math.round(w * scale);
  const H = Math.round(h * scale);
  return { w: W, h: H, ok: W > 0 && H > 0 && W * H <= maxPixels && Math.max(W, H) <= maxSide };
}

/** The export sizes, × the view's CSS size. */
export const EXPORT_SCALES = [1, 2, 4] as const;
export type ExportScale = (typeof EXPORT_SCALES)[number];

/** The options of the last export (remembered per browser). */
export interface ExportPrefs {
  scale: ExportScale;
  print: boolean;
  transparent: boolean;
  hideAxes: boolean;
}

export const DEFAULT_EXPORT: ExportPrefs = { scale: 2, print: false, transparent: false, hideAxes: false };

/** What the viewer keeps per browser: the vehicle list hidden, the export options. */
export interface ViewerPrefs {
  listHidden: boolean;
  export: ExportPrefs;
}

export const VIEWER_PREFS_KEY = 'axel-labler.viewer.v1';

const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

/** Stored JSON merged field by field over the defaults; invalid values fall back. */
export function parseViewerPrefs(raw: unknown): ViewerPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const e = (r['export'] && typeof r['export'] === 'object' ? r['export'] : {}) as Record<string, unknown>;
  const d = DEFAULT_EXPORT;
  return {
    listHidden: bool(r['listHidden'], false),
    export: {
      scale: EXPORT_SCALES.includes(e['scale'] as ExportScale) ? (e['scale'] as ExportScale) : d.scale,
      print: bool(e['print'], d.print),
      transparent: bool(e['transparent'], d.transparent),
      hideAxes: bool(e['hideAxes'], d.hideAxes),
    },
  };
}

export function loadViewerPrefs(): ViewerPrefs {
  try {
    const text = localStorage.getItem(VIEWER_PREFS_KEY);
    return parseViewerPrefs(text ? JSON.parse(text) : null);
  } catch {
    return parseViewerPrefs(null);
  }
}

/** Change some of the stored prefs (read again first, so the others are kept). */
export function saveViewerPrefs(patch: Partial<ViewerPrefs>): void {
  try {
    localStorage.setItem(VIEWER_PREFS_KEY, JSON.stringify({ ...loadViewerPrefs(), ...patch }));
  } catch {
    // storage unavailable (private window, blocked): for this session only
  }
}

/** The remembered scale if the image fits at it, else the largest that fits (1× at least). */
export function fitScale(stored: ExportScale, fits: (s: ExportScale) => boolean): ExportScale {
  const ok = EXPORT_SCALES.filter((s) => s <= stored && fits(s));
  return ok.length ? ok[ok.length - 1] : 1;
}

/** How an image of the view is made. */
export interface SnapshotOptions {
  palette: Palette;
  /** The colour per colour index (the colormap's, or the frame colours). */
  table: readonly string[];
  /** Grid, ground line and metre labels. */
  grid: boolean;
  transparent: boolean;
}

/** A view that can be exported as an image (the 2D and the 3D view). */
export interface ViewSnapshot {
  /** The view's size in CSS px. */
  cssSize(): { w: number; h: number };
  /** The largest side an image may have (px). */
  maxSide(): number;
  /** The view as it is now, at `scale` × its CSS size. */
  snapshot(scale: number, o: SnapshotOptions): HTMLCanvasElement;
}

let webgl: boolean | null = null;

/** The browser can draw WebGL (the 3D view). */
export function hasWebgl(): boolean {
  if (webgl === null) {
    try {
      const c = document.createElement('canvas');
      webgl = !!(c.getContext('webgl2') ?? c.getContext('webgl'));
    } catch {
      webgl = false;
    }
  }
  return webgl;
}

/**
 * The item the viewer shows: label file and points, opened read-only (nothing is written). The old
 * item stays until the new one is there; provided per viewer page.
 */
@Injectable()
export class ViewerStore {
  private readonly api = inject(Api);
  private readonly vehicles = inject(VehicleStore);

  /** The item asked for. */
  readonly key = signal<string | null>(null);
  readonly frame = signal<number | null>(null);
  readonly response = signal<VehicleResponse | null>(null);
  /** The aggregate's own points or the frame's. */
  readonly points = signal<Points | null>(null);
  /** `<key>|<frame>` of `response` and `points` (empty: nothing loaded). */
  readonly shownFor = signal('');
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  /** The item asked for is the one shown. */
  readonly current = computed(() => this.key() !== null && this.shownFor() === itemId(this.key()!, this.frame()));
  private token = 0;

  async load(key: string, frame: number | null, force = false): Promise<void> {
    if (!force && this.key() === key && this.frame() === frame && (this.loading() || this.current())) return;
    const token = ++this.token;
    this.key.set(key);
    this.frame.set(frame);
    this.loading.set(true);
    this.error.set(null);
    if (this.vehicles.framesOf() !== key) void this.vehicles.loadFrames(key);
    try {
      const [v, points] = await Promise.all([this.api.vehicle(key, frame, true), this.api.points(key, frame)]);
      if (token !== this.token) return;
      this.response.set(v.body);
      this.points.set(points);
      this.shownFor.set(itemId(key, frame));
      this.vehicles.publish(v.body);
    } catch (err) {
      if (token !== this.token) return;
      this.response.set(null);
      this.points.set(null);
      this.shownFor.set('');
      this.error.set(errorMessage(err));
    } finally {
      if (token === this.token) this.loading.set(false);
    }
  }

  retry(): void {
    const key = this.key();
    if (key) void this.load(key, this.frame(), true);
  }
}

export function itemId(key: string, frame: number | null): string {
  return `${key}|${frame ?? ''}`;
}
