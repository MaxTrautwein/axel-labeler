import { computeBounds } from './api';
import { FrameSet, STRIDE } from './models';
import {
  DEFAULT_EXPORT, DEFAULT_VIEW, MAX_PIXELS_TOUCH, VIEWER_PREFS_KEY, ViewState, cleanName, exportName, exportSize, fitScale,
  frameColorIndex, loadViewerPrefs, parseViewerPrefs, saveViewerPrefs, subsetFrames, viewCommands, viewFromParams, viewToParams,
} from './viewer';

const params = (p: Record<string, string | null>) => (k: string) => p[k] ?? null;

/** Three frames (10, 11, 12) of two points each, y = the point's number. */
function frameSet(): FrameSet {
  const data = new Float32Array(6 * STRIDE);
  for (let i = 0; i < 6; i++) data.set([0.5, i, 1, 10 * i], i * STRIDE);
  return {
    frames: [10, 11, 12], points: { data, count: 6, bounds: computeBounds(data) },
    frameOf: Uint16Array.from([0, 0, 1, 1, 2, 2]), sameTransform: true,
  };
}

describe('viewer state in the URL', () => {
  it('has no parameters for the default view', () => {
    expect(viewFromParams(params({}))).toEqual(DEFAULT_VIEW);
    expect(Object.values(viewToParams(DEFAULT_VIEW)).every((v) => v === null)).toBe(true);
  });

  it('round-trips a view', () => {
    const v: ViewState = {
      points: 'selected_frames', hidden: [5, 3], mode: '3d', cam: 'top', ortho: true,
      show: { labels: false, pre: true, sfpre: true, gt: false }, color: 'frame',
    };
    const p = viewToParams(v);
    expect(p).toEqual({ base: 'sf', hide: '3,5', mode: '3d', cam: 'top', ortho: '1', show: 'pre,sfpre', color: 'frame' });
    expect(viewFromParams(params(p))).toEqual({ ...v, hidden: [3, 5] });
  });

  it('keeps "no overlays" apart from the default', () => {
    const none = { ...DEFAULT_VIEW, show: { labels: false, pre: false, sfpre: false, gt: false } };
    expect(viewToParams(none)['show']).toBe('none');
    expect(viewFromParams(params({ show: 'none' })).show).toEqual(none.show);
  });

  it('drops unknown values', () => {
    const v = viewFromParams(params({ base: 'x', hide: '3,a,3,-1', mode: '4d', cam: 'below', color: 'red' }));
    expect(v).toEqual({ ...DEFAULT_VIEW, hidden: [3] });
  });

  it('routes to the aggregate or a frame', () => {
    expect(viewCommands('2000-01-01/veh-0001', null)).toEqual(['/view', '2000-01-01', 'veh-0001']);
    expect(viewCommands('2000-01-01/veh-0001', 12)).toEqual(['/view', '2000-01-01', 'veh-0001', 'f', 12]);
  });
});

describe('selected-frames subset', () => {
  it('is the set itself with nothing hidden', () => {
    const set = frameSet();
    expect(subsetFrames(set, new Set()).points).toBe(set.points);
    expect(subsetFrames(set, new Set([99])).points).toBe(set.points); // not one of its frames
  });

  it('copies the points of the frames shown, with their frame', () => {
    const s = subsetFrames(frameSet(), new Set([11]));
    expect(s.points.count).toBe(4);
    expect([...s.frameOf]).toEqual([0, 0, 2, 2]);
    expect([0, 1, 2, 3].map((i) => s.points.data[i * STRIDE + 1])).toEqual([0, 1, 4, 5]);
    expect(s.points.bounds.yMin).toBe(0);
    expect(s.points.bounds.yMax).toBe(5);
    expect(subsetFrames(frameSet(), new Set([10, 11, 12])).points.count).toBe(0);
  });

  it('colours by frame position, cycled', () => {
    expect([...frameColorIndex(Uint16Array.from([0, 1, 2, 11]), 10)]).toEqual([0, 1, 2, 1]);
  });
});

describe('export', () => {
  const key = '2000-01-01/veh-0001-abcdef';
  it('names the file by the short id, the base and the view', () => {
    expect(exportName(key, 'aggregate', null, null, '2d', 'iso')).toBe('veh-0001_aggregate_side');
    expect(exportName(key, 'selected_frames', null, null, '3d', 'top')).toBe('veh-0001_selected-frames_3d-top');
    expect(exportName(key, 'selected_frames', null, [1, 3], '3d', null)).toBe('veh-0001_frames-1-3_3d');
    expect(exportName(key, 'frame', 12, null, '2d', null)).toBe('veh-0001_frame-12_side');
  });

  it('cleans a typed file name', () => {
    expect(cleanName(' my view.PNG ')).toBe('my_view');
    expect(cleanName('../x/y')).toBe('x_y');
    expect(cleanName('...')).toBe('view');
  });

  it('caps the image size', () => {
    expect(exportSize(1000, 500, 2, MAX_PIXELS_TOUCH, 16384)).toEqual({ w: 2000, h: 1000, ok: true });
    expect(exportSize(1440, 800, 4, MAX_PIXELS_TOUCH, 16384).ok).toBe(false); // 18.4 MP
    expect(exportSize(5000, 100, 4, 1e9, 16384).ok).toBe(false); // 20000 px wide
    expect(exportSize(0, 100, 2, 1e9, 16384).ok).toBe(false);
  });
});

describe('viewer prefs', () => {
  afterEach(() => localStorage.removeItem(VIEWER_PREFS_KEY));

  it('falls back to the defaults, field by field', () => {
    expect(parseViewerPrefs(null)).toEqual({ listHidden: false, export: DEFAULT_EXPORT });
    expect(parseViewerPrefs({ listHidden: true, export: { scale: 3, print: 'yes', transparent: true } })).toEqual({
      listHidden: true, export: { ...DEFAULT_EXPORT, transparent: true },
    });
    expect(parseViewerPrefs({ export: { scale: 4, hideAxes: true } }).export).toEqual({ ...DEFAULT_EXPORT, scale: 4, hideAxes: true });
  });

  it('keeps the list state and the export options apart', () => {
    saveViewerPrefs({ listHidden: true });
    saveViewerPrefs({ export: { scale: 1, print: true, transparent: true, hideAxes: true } });
    expect(loadViewerPrefs()).toEqual({ listHidden: true, export: { scale: 1, print: true, transparent: true, hideAxes: true } });
    localStorage.setItem(VIEWER_PREFS_KEY, '{not json');
    expect(loadViewerPrefs()).toEqual(parseViewerPrefs(null));
  });

  it('takes the remembered size, or the largest below it that fits', () => {
    expect(fitScale(4, () => true)).toBe(4);
    expect(fitScale(4, (s) => s <= 2)).toBe(2);
    expect(fitScale(2, () => true)).toBe(2);
    expect(fitScale(4, () => false)).toBe(1);
  });
});
