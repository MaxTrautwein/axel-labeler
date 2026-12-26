import { Injectable, computed, effect, signal } from '@angular/core';

import { COLORMAP_NAMES, ChannelScale, ColorBy, ColormapName, Lut, PALETTES, Theme, buildDepthLut, buildLut } from './colors';

/** `system`: follow the operating system (prefers-color-scheme). */
export type ThemeSetting = Theme | 'system';

export interface ViewSettings {
  theme: ThemeSetting;
  colormap: ColormapName;
  reverseColormap: boolean;
  colorBy: ColorBy;
  /** depth: only min/max count, the window in metres behind the near side. */
  scales: { x: ChannelScale; reflectivity: ChannelScale; depth: ChannelScale };
  /** Multiplier on the adaptive point size, for the aggregate. */
  pointSize: number;
  /** The same for single frames (they have far more points). */
  framePointSize: number;
  showPrelabel: boolean;
  /** Overlay of the prelabel of selected_frames.pcd (aggregate only). */
  showSelectedPrelabel: boolean;
  leftCollapsed: boolean;
  /** The label panels (right column) are hidden. */
  rightCollapsed: boolean;
  /** The filter groups of the vehicle list are unfolded. */
  filtersOpen: boolean;
  bottomTab: 'section' | '3d' | 'axles';
  /** Axle close-ups tab: colour the points by frame instead of the colour channel. */
  colorFrames: boolean;
  /** Points the aggregate is shown with: its own, or those of selected_frames.pcd. */
  aggregatePoints: 'aggregate' | 'selected_frames';
  /** Single frames with fewer points are folded away in the list (selected frames never are). */
  minFramePoints: number;
  /** Where a row of the table page opens the vehicle (on a phone always the viewer). */
  tableOpens: 'labeling' | 'viewer';
}

export type ScaleChannel = keyof ViewSettings['scales'];

export const BUILTIN_SETTINGS: ViewSettings = {
  theme: 'dark',
  colormap: 'viridis',
  reverseColormap: false,
  colorBy: 'x',
  scales: {
    x: { mode: 'auto', log: false, lowPct: 0, highPct: 100, min: 0, max: 3 },
    reflectivity: { mode: 'auto', log: true, lowPct: 1, highPct: 99, min: 0, max: 500 },
    depth: { mode: 'fixed', log: false, lowPct: 0, highPct: 100, min: -0.02, max: 0.2 },
  },
  pointSize: 1,
  framePointSize: 0.5,
  showPrelabel: false,
  showSelectedPrelabel: false,
  leftCollapsed: false,
  rightCollapsed: false,
  filtersOpen: false,
  bottomTab: 'section',
  colorFrames: false,
  aggregatePoints: 'aggregate',
  minFramePoints: 2000,
  tableOpens: 'labeling',
};

/** The scale that colours by `colorBy` (x for none). */
export function scaleFor(scales: ViewSettings['scales'], colorBy: ColorBy | 'frame'): ChannelScale {
  return colorBy === 'reflectivity' ? scales.reflectivity : colorBy === 'depth' ? scales.depth : scales.x;
}

export const STORAGE_KEY = 'axel-labler.view-settings.v1';

function oneOf<T>(v: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(v as T) ? (v as T) : fallback;
}

function num(v: unknown, fallback: number, min = -Infinity, max = Infinity): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

type Raw = Record<string, unknown> | undefined;

function parseScale(raw: Raw, d: ChannelScale): ChannelScale {
  return {
    mode: oneOf(raw?.['mode'], ['auto', 'fixed'] as const, d.mode),
    log: bool(raw?.['log'], d.log),
    lowPct: num(raw?.['lowPct'], d.lowPct, 0, 100),
    highPct: num(raw?.['highPct'], d.highPct, 0, 100),
    min: num(raw?.['min'], d.min),
    max: num(raw?.['max'], d.max),
  };
}

/** The depth window must not be empty or inverted (else the default window). */
function depthWindow(s: ChannelScale): ChannelScale {
  const d = BUILTIN_SETTINGS.scales.depth;
  return s.max > s.min ? s : { ...s, min: d.min, max: d.max };
}

/** Stored JSON merged field by field over the built-in defaults; invalid values fall back. */
export function parseSettings(raw: unknown): ViewSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const scales = r['scales'] as Record<string, Raw> | undefined;
  const d = BUILTIN_SETTINGS;
  return {
    theme: oneOf(r['theme'], ['dark', 'light', 'system'] as const, d.theme),
    colormap: oneOf(r['colormap'], COLORMAP_NAMES, d.colormap),
    reverseColormap: bool(r['reverseColormap'], d.reverseColormap),
    colorBy: oneOf(r['colorBy'], ['x', 'reflectivity', 'depth', 'none'] as const, d.colorBy),
    scales: {
      x: parseScale(scales?.['x'], d.scales.x),
      reflectivity: parseScale(scales?.['reflectivity'], d.scales.reflectivity),
      depth: depthWindow(parseScale(scales?.['depth'], d.scales.depth)),
    },
    pointSize: num(r['pointSize'], d.pointSize, 0.25, 5),
    framePointSize: num(r['framePointSize'], d.framePointSize, 0.25, 5),
    showPrelabel: bool(r['showPrelabel'], d.showPrelabel),
    showSelectedPrelabel: bool(r['showSelectedPrelabel'], d.showSelectedPrelabel),
    leftCollapsed: bool(r['leftCollapsed'], d.leftCollapsed),
    rightCollapsed: bool(r['rightCollapsed'], d.rightCollapsed),
    filtersOpen: bool(r['filtersOpen'], d.filtersOpen),
    bottomTab: oneOf(r['bottomTab'], ['section', '3d', 'axles'] as const, d.bottomTab),
    colorFrames: bool(r['colorFrames'], d.colorFrames),
    aggregatePoints: oneOf(r['aggregatePoints'], ['aggregate', 'selected_frames'] as const, d.aggregatePoints),
    minFramePoints: Math.round(num(r['minFramePoints'], d.minFramePoints, 0, 10_000_000)),
    tableOpens: oneOf(r['tableOpens'], ['labeling', 'viewer'] as const, d.tableOpens),
  };
}

function load(): ViewSettings {
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    return parseSettings(text ? JSON.parse(text) : null);
  } catch {
    return parseSettings(null);
  }
}

function withScale(s: ViewSettings, channel: ScaleChannel, patch: Partial<ChannelScale>): ViewSettings {
  return { ...s, scales: { ...s.scales, [channel]: { ...s.scales[channel], ...patch } } };
}

/**
 * View settings, stored per browser. `defaults` is what the settings page edits (persisted);
 * `view` is the live state of this session, changed by the toolbar and saved as default on request.
 */
@Injectable({ providedIn: 'root' })
export class SettingsStore {
  readonly defaults = signal<ViewSettings>(load());
  readonly view = signal<ViewSettings>(this.defaults());
  readonly modified = computed(() => JSON.stringify(this.view()) !== JSON.stringify(this.defaults()));
  /** The OS asks for a dark theme (tracked live; dark when the browser cannot tell). */
  private readonly systemDark = signal(true);
  /** The theme in use: the setting, or the OS's for `system`. */
  readonly theme = computed<Theme>(() => {
    const t = this.view().theme;
    return t === 'system' ? (this.systemDark() ? 'dark' : 'light') : t;
  });
  readonly palette = computed(() => PALETTES[this.theme()]);
  /** The colour-relevant part of the view settings; JSON equality so other setting changes don't recolour. */
  readonly colorSpec = computed(
    () => {
      const v = this.view();
      return { colorBy: v.colorBy, scale: scaleFor(v.scales, v.colorBy) };
    },
    { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  /** The colour table of the view's colouring (depth has its own; it depends on the theme). */
  readonly lut = computed(() => this.lutFor(this.view().colorBy, this.theme()));

  constructor() {
    const media = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    if (media) {
      this.systemDark.set(media.matches);
      media.addEventListener('change', (e) => this.systemDark.set(e.matches));
    }
    effect(() => {
      document.documentElement.dataset['bsTheme'] = this.theme();
    });
  }

  /** The colour table for colouring by `colorBy` on a canvas of `theme`. */
  lutFor(colorBy: ColorBy | 'frame', theme: Theme): Lut {
    const v = this.view();
    return colorBy === 'depth' ? buildDepthLut(theme) : buildLut(v.colormap, v.reverseColormap);
  }

  /** Change the live view only (until saved as default). */
  patchView(p: Partial<ViewSettings>): void {
    this.view.update((v) => ({ ...v, ...p }));
  }

  /** Change a default; it applies to the live view as well. */
  patchDefaults(p: Partial<ViewSettings>): void {
    this.defaults.update((d) => ({ ...d, ...p }));
    this.view.update((v) => ({ ...v, ...p }));
    this.persist();
  }

  patchDefaultScale(channel: ScaleChannel, p: Partial<ChannelScale>): void {
    this.defaults.update((d) => withScale(d, channel, p));
    this.view.update((v) => withScale(v, channel, p));
    this.persist();
  }

  saveViewAsDefault(): void {
    this.defaults.set(this.view());
    this.persist();
  }

  resetView(): void {
    this.view.set(this.defaults());
  }

  resetDefaults(): void {
    this.defaults.set(BUILTIN_SETTINGS);
    this.view.set(BUILTIN_SETTINGS);
    this.persist();
  }

  private persist(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.defaults()));
    } catch {
      // storage unavailable (private window, blocked): settings last for this session only
    }
  }
}
