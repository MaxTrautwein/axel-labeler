import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

import { buildDepthLut, buildLut } from './colors';
import { BUILTIN_SETTINGS, STORAGE_KEY, SettingsStore, parseSettings } from './settings';

describe('parseSettings', () => {
  it('falls back to the built-in defaults', () => {
    expect(parseSettings(null)).toEqual(BUILTIN_SETTINGS);
    expect(parseSettings('garbage')).toEqual(BUILTIN_SETTINGS);
  });

  it('merges stored values field by field and drops invalid ones', () => {
    const s = parseSettings({
      theme: 'light',
      colormap: 'nope',
      pointSize: 'big',
      framePointSize: 0.1,
      scales: { reflectivity: { mode: 'fixed', max: 800, lowPct: 250 } },
      bottomTab: 'axles',
      colorFrames: 'yes',
      rightCollapsed: true,
    });
    expect(s.theme).toBe('light');
    expect(s.colormap).toBe(BUILTIN_SETTINGS.colormap);
    expect(s.pointSize).toBe(BUILTIN_SETTINGS.pointSize);
    expect(s.framePointSize).toBe(0.25);
    expect(s.scales.reflectivity).toEqual({ ...BUILTIN_SETTINGS.scales.reflectivity, mode: 'fixed', max: 800, lowPct: 100 });
    expect(s.scales.x).toEqual(BUILTIN_SETTINGS.scales.x);
    expect(s.bottomTab).toBe('axles');
    expect(s.colorFrames).toBe(BUILTIN_SETTINGS.colorFrames);
    expect(s.rightCollapsed).toBe(true);
    expect(parseSettings({ rightCollapsed: 'no' }).rightCollapsed).toBe(false);
    expect(parseSettings({ filtersOpen: true }).filtersOpen).toBe(true);
    expect(parseSettings({ theme: 'system' }).theme).toBe('system');
    expect(parseSettings({ theme: 'blue' }).theme).toBe('dark');
    expect(parseSettings({ bottomTab: 'nope', colorFrames: true })).toMatchObject({ bottomTab: 'section', colorFrames: true });
    expect(parseSettings({ aggregatePoints: 'selected_frames' }).aggregatePoints).toBe('selected_frames');
    expect(parseSettings({ aggregatePoints: 'frames' }).aggregatePoints).toBe('aggregate');
  });

  it('colours by depth with a window that is never empty', () => {
    // settings stored before depth existed
    expect(parseSettings({ scales: { x: { mode: 'fixed' } } }).scales.depth).toEqual(BUILTIN_SETTINGS.scales.depth);
    const s = parseSettings({ colorBy: 'depth', scales: { depth: { min: 0, max: 0.3 } } });
    expect(s.colorBy).toBe('depth');
    expect([s.scales.depth.min, s.scales.depth.max]).toEqual([0, 0.3]);
    const bad = parseSettings({ scales: { depth: { min: 0.3, max: 0.1 } } }).scales.depth;
    expect([bad.min, bad.max]).toEqual([BUILTIN_SETTINGS.scales.depth.min, BUILTIN_SETTINGS.scales.depth.max]);
  });

  it('opens table rows in the labeling view unless the viewer is chosen', () => {
    // settings stored before the option existed
    expect(parseSettings({ theme: 'light' }).tableOpens).toBe('labeling');
    expect(parseSettings({ tableOpens: 'viewer' }).tableOpens).toBe('viewer');
    expect(parseSettings({ tableOpens: 'popup' }).tableOpens).toBe('labeling');
  });
});

describe('SettingsStore', () => {
  beforeEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    TestBed.resetTestingModule();
  });

  it('keeps toolbar changes for the session until saved as default', () => {
    const store = TestBed.inject(SettingsStore);
    store.patchView({ colorBy: 'reflectivity' });
    expect(store.modified()).toBe(true);
    expect(store.defaults().colorBy).toBe('x');
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

    store.resetView();
    expect(store.view().colorBy).toBe('x');

    store.patchView({ colorBy: 'reflectivity' });
    store.saveViewAsDefault();
    expect(store.modified()).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).colorBy).toBe('reflectivity');
  });

  it('colours by depth with its own table and window', () => {
    const store = TestBed.inject(SettingsStore);
    expect(store.lut()).toBe(buildLut(BUILTIN_SETTINGS.colormap));
    store.patchView({ colorBy: 'depth', colormap: 'plasma', reverseColormap: true });
    expect(store.lut()).toBe(buildDepthLut('dark'));
    expect(store.colorSpec().scale).toEqual(BUILTIN_SETTINGS.scales.depth);
    store.patchView({ theme: 'light' });
    expect(store.lut()).toBe(buildDepthLut('light'));
    expect(store.lutFor('x', 'light')).toBe(buildLut('plasma', true));
  });

  it('follows the system theme when asked to', () => {
    let listener: ((e: { matches: boolean }) => void) | undefined;
    const original = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => (listener = fn),
    });
    try {
      const store = TestBed.inject(SettingsStore);
      expect(store.theme()).toBe('dark');
      store.patchView({ theme: 'system' });
      expect(store.theme()).toBe('light');
      listener!({ matches: true });
      expect(store.theme()).toBe('dark');
      expect(store.palette().background).toBe('#0a0c0f');
    } finally {
      window.matchMedia = original;
    }
  });

  it('applies default changes to the live view and persists them', () => {
    const store = TestBed.inject(SettingsStore);
    store.patchView({ leftCollapsed: true });
    store.patchDefaults({ theme: 'light' });
    store.patchDefaultScale('reflectivity', { mode: 'fixed' });
    expect(store.view().theme).toBe('light');
    expect(store.view().leftCollapsed).toBe(true);
    expect(store.view().scales.reflectivity.mode).toBe('fixed');
    const stored = parseSettings(JSON.parse(localStorage.getItem(STORAGE_KEY)!));
    expect(stored.theme).toBe('light');
    expect(stored.leftCollapsed).toBe(false);
    expect(stored.scales.reflectivity.mode).toBe('fixed');

    expect(TestBed.runInInjectionContext(() => new SettingsStore()).defaults().theme).toBe('light');
  });
});
