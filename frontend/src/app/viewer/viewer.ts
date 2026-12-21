import {
  Component, ElementRef, Injector, afterNextRender, afterRenderEffect, computed, effect, inject, input, signal, untracked, viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { AppState } from '../core/app-state';
import { FRAME_COLORS, PALETTES, Palette, colorize, frameColors } from '../core/colors';
import { FramePointsStore } from '../core/frame-points';
import { GT_WORD, compareGt, gtGuideFront, parseAxleSpace } from '../core/gt';
import { Icon, IconName } from '../core/icon';
import { itemCommands, shortId, splitKey } from '../core/keys';
import { mediaSignal } from '../core/media';
import { GtState, REVIEW_STATUS_TEXT, ReviewStatus, VehicleSummary, isUncertain } from '../core/models';
import { Notify } from '../core/notify';
import { SettingsStore } from '../core/settings';
import { CLASS_SHORT, LABEL_BADGE, REVIEW_ICON, VehicleFilter, VehicleStore, classOf, filterFromParams, filterToParams } from '../core/vehicles';
import {
  CameraPreset, Overlay, VIEW_COLORS, ViewBase, ViewColor, ViewMode, ViewSnapshot, ViewState, ViewerStore, exportName, frameColorIndex,
  hasWebgl, subsetFrames, viewCommands, viewFromParams, viewToParams,
} from '../core/viewer';
import { FrameChips } from '../frame-chips/frame-chips';
import { VehicleList } from '../vehicle-list/vehicle-list';
import { View3d } from '../view-3d/view-3d';
import { ExportDialog } from './export-dialog';
import { Viewer2d } from './viewer-2d';

const PREFS_KEY = 'axel-labler.viewer.v1';
type Tone = 'success' | 'danger' | 'warning' | 'neutral' | 'info';

const STATUS_TONE: Record<ReviewStatus, Tone> = { ok: 'success', not_ok: 'danger', bad_data: 'warning', unreviewed: 'neutral' };
const GT_ICON: Record<GtState, IconName> = {
  match: 'check', gap_mismatch: 'x', count_mismatch: 'x', missing: 'circle-dashed', invalid: 'alert-triangle', incorrect: 'alert-triangle',
};
export const COLOR_TEXT: Record<ViewColor, string> = { x: 'Lateral x', reflectivity: 'Reflectivity', none: 'None', frame: 'By frame' };
export const CAMERA_TEXT: Record<CameraPreset, string> = { side: 'Side', top: 'Top', front: 'Front', iso: 'Iso' };
const CAMERA_TITLE: Record<CameraPreset, string> = {
  side: 'From the sensor side, front to the right', top: 'From above, front to the right', front: 'From the front',
  iso: 'From the sensor side, a bit behind and above',
};
/** Keys of the labeling view that change labels: the viewer tells once that it changes nothing. */
const EDIT_KEYS = new Set(['a', 't', 'd', 'g', 'u', 'U', 'o', 'n', 'b', 'Delete', 'Backspace', '[', ']', '{', '}']);

const num = (n: number) => n.toLocaleString('en-US');

function loadPrefs(): { listHidden: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as { listHidden?: unknown };
    return { listHidden: raw.listHidden === true };
  } catch {
    return { listHidden: false };
  }
}

/**
 * The viewer page: any vehicle of the (filtered) list, as aggregate, selected frames (all or some)
 * or a single frame, in 2D or 3D, with the overlays chosen; the current view exported as a PNG.
 * Read-only: nothing is written to the share. Its state is in the URL (a view can be shared).
 */
@Component({
  selector: 'app-viewer',
  imports: [RouterLink, Icon, VehicleList, FrameChips, Viewer2d, View3d, ExportDialog],
  providers: [ViewerStore],
  host: {
    '(window:keydown)': 'onKey($event)',
    '(document:pointerdown)': 'outside($event)',
    '(document:fullscreenchange)': 'fullscreenChanged()',
  },
  templateUrl: './viewer.html',
  styleUrl: './viewer.css',
})
export class Viewer {
  readonly app = inject(AppState);
  readonly store = inject(ViewerStore);
  readonly vehicles = inject(VehicleStore);
  readonly fp = inject(FramePointsStore);
  readonly settings = inject(SettingsStore);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly shortId = shortId;
  readonly fmt = num;
  readonly colorText = COLOR_TEXT;
  readonly cameraText = CAMERA_TEXT;
  readonly cameraTitle = CAMERA_TITLE;
  readonly cameras = Object.keys(CAMERA_TEXT) as CameraPreset[];
  readonly viewColors = VIEW_COLORS;

  /** Route parameters (`/view/:day/:id`, `/view/:day/:id/f/:frame`). */
  readonly day = input<string | undefined>();
  readonly id = input<string | undefined>();
  readonly frame = input<string | undefined>();
  readonly key = computed(() => {
    const day = this.day();
    const id = this.id();
    return day && id ? `${day}/${id}` : null;
  });
  readonly frameIndex = computed(() => {
    const f = this.frame();
    return f !== undefined && /^\d+$/.test(f) ? Number(f) : null;
  });
  private readonly query = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  /** The view as the URL has it. */
  readonly view = computed(() => viewFromParams((k) => this.query().get(k)));

  /** Wide enough for the list as a column (else it is a drawer). */
  readonly wide = mediaSignal('(min-width: 1200px)');
  readonly listHidden = signal(loadPrefs().listHidden);
  readonly drawerOpen = signal(false);
  readonly overlaysOpen = signal(false);
  readonly framesOpen = signal(false);
  readonly menuOpen = signal(false);
  readonly infoOpen = signal(false);
  readonly exportOpen = signal(false);
  readonly fullscreen = signal(false);
  readonly fullscreenEnabled = !!document.fullscreenEnabled;
  readonly webgl = hasWebgl();
  /** 3D: turned by hand since the last preset. */
  readonly camMoved = signal(false);
  readonly camRequest = signal(0);
  readonly fitRequest = signal(0);
  private warned = false;
  /** The last frame shown per vehicle (the Frame button goes back to it). */
  private readonly lastFrame = new Map<string, number>();

  private readonly v2 = viewChild<Viewer2d>('v2');
  private readonly v3 = viewChild<ViewSnapshot>('v3');
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  private readonly menuBtn = viewChild<ElementRef<HTMLElement>>('menuBtn');

  // --- the selected frames of the open vehicle ---------------------------------------------------

  /** The vehicle whose selected frames were asked for (their state in FramePointsStore is its). */
  private readonly sfTried = signal<string | null>(null);
  readonly sfSet = computed(() => (this.key() !== null && this.fp.setOf() === this.key() ? this.fp.set() : null));
  readonly sfMissing = computed(() => this.sfTried() === this.key() && this.fp.missing());
  readonly sfError = computed(() => (this.sfTried() === this.key() ? this.fp.error() : null));
  readonly sfLoading = computed(() => this.sfTried() === this.key() && this.fp.loading());
  readonly hidden = computed(() => new Set(this.view().hidden));
  readonly sfShown = computed(() => {
    const set = this.sfSet();
    return set ? subsetFrames(set, this.hidden()) : null;
  });
  /** The frames of the set that are shown; null: all of them. */
  readonly shownFrames = computed(() => {
    const set = this.sfSet();
    if (!set) return null;
    const shown = set.frames.filter((n) => !this.hidden().has(n));
    return shown.length === set.frames.length ? null : shown;
  });

  // --- what is shown -------------------------------------------------------------------------------

  /** Asked for by the route and the URL. */
  readonly base = computed<ViewBase>(() => (this.frameIndex() !== null ? 'frame' : this.view().points));
  /** Shown: missing selected frames show the aggregate. */
  readonly shownBase = computed<ViewBase>(() => (this.base() === 'selected_frames' && this.sfMissing() ? 'aggregate' : this.base()));
  readonly mode = computed<ViewMode>(() => (this.view().mode === '3d' && this.webgl ? '3d' : '2d'));
  readonly cloud = computed(() => (this.shownBase() === 'selected_frames' ? (this.sfShown()?.points ?? null) : this.store.points()));
  /** The dense clouds (frames) have a point size of their own. */
  readonly pointSize = computed(() => {
    const v = this.settings.view();
    return this.shownBase() === 'aggregate' ? v.pointSize : v.framePointSize;
  });
  readonly colorChoice = computed<ViewColor>(() => this.view().color ?? this.settings.view().colorBy);
  /** By frame is for the selected frames; elsewhere lateral x (the choice is kept for them). */
  readonly color = computed<ViewColor>(() =>
    this.colorChoice() === 'frame' && this.shownBase() !== 'selected_frames' ? 'x' : this.colorChoice(),
  );
  private readonly scale = computed(
    () => {
      const s = this.settings.view().scales;
      return this.color() === 'reflectivity' ? s.reflectivity : s.x;
    },
    { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  readonly coloring = computed(() => {
    const c = this.color();
    if (c === 'frame') {
      const s = this.sfShown();
      return { index: s ? frameColorIndex(s.frameOf, FRAME_COLORS.length) : null, lo: 0, hi: 0, log: false };
    }
    return colorize(this.cloud(), c, this.scale());
  });
  readonly table = computed(() => (this.color() === 'frame' ? frameColors(this.settings.theme()) : this.settings.lut().css));
  /** The palette and colour table of an image: the screen's, or (print) the light ones. */
  readonly look = (print: boolean): { palette: Palette; table: readonly string[] } => {
    const theme = print ? 'light' : this.settings.theme();
    return { palette: PALETTES[theme], table: this.color() === 'frame' ? frameColors(theme) : this.settings.lut().css };
  };
  /** Changes with the item shown: the views fit to it. */
  readonly fitKey = computed(() => this.store.shownFor());

  // --- labels and overlays -------------------------------------------------------------------------

  readonly doc = computed(() => this.store.response()?.doc ?? null);
  /** The axles are those of a label file (else the vehicle was never opened for labeling). */
  readonly onDisk = computed(() => this.store.response()?.labels_on_disk ?? true);
  private readonly docAxles = computed(() => [...(this.doc()?.axles ?? [])].sort((a, b) => b.y - a.y));
  private readonly prelabelAll = computed(() => this.doc()?.prelabel?.document.axles ?? []);
  private readonly sfPrelabelAll = computed(() => this.store.response()?.selected_prelabel?.axles ?? []);
  private readonly gtValues = computed(() => {
    const s = this.doc()?.ground_truth?.axle_space;
    return s == null ? null : parseAxleSpace(s);
  });
  readonly show = computed(() => this.view().show);
  readonly labelAxles = computed(() => (this.onDisk() && this.show().labels ? this.docAxles() : []));
  /** Without a label file the prelabel stands in for the labels. */
  readonly prelabelShown = computed(() => (this.show().pre || (!this.onDisk() && this.show().labels) ? this.prelabelAll() : []));
  readonly sfPrelabelShown = computed(() => (this.show().sfpre ? this.sfPrelabelAll() : []));
  readonly guide = computed(() => (this.show().gt ? gtGuideFront(this.docAxles(), this.gtValues()) : null));
  /** What each overlay can show for this item (else its checkbox is off). */
  readonly available = computed<Record<Overlay, boolean>>(() => ({
    labels: this.onDisk() ? this.docAxles().length > 0 : this.prelabelAll().length > 0,
    pre: this.prelabelAll().length > 0,
    sfpre: this.sfPrelabelAll().length > 0,
    gt: gtGuideFront(this.docAxles(), this.gtValues()) !== null,
  }));
  readonly overlayCount = computed(() => (['labels', 'pre', 'sfpre', 'gt'] as const).filter((o) => this.show()[o] && this.available()[o]).length);

  readonly legend = computed(() => {
    const out: { kind: 'axle' | 'lift' | 'unc' | 'pre' | 'sfpre' | 'gt'; text: string }[] = [];
    const axles = this.labelAxles();
    if (axles.length) out.push({ kind: 'axle', text: 'Axle' });
    if (axles.some((a) => a.type === 'lift_axle')) out.push({ kind: 'lift', text: 'Lift axle' });
    if (axles.some(isUncertain)) out.push({ kind: 'unc', text: 'Uncertain' });
    if (this.prelabelShown().length) out.push({ kind: 'pre', text: this.onDisk() ? 'Prelabel' : 'Prelabel (no labels yet)' });
    if (this.sfPrelabelShown().length) out.push({ kind: 'sfpre', text: 'Selected-frames prelabel' });
    if (this.guide()) out.push({ kind: 'gt', text: 'GT guide' });
    return out;
  });
  readonly colorbar = computed(() => {
    const c = this.coloring();
    const by = this.color();
    if (!c.index || by === 'frame' || by === 'none') return null;
    const x = by === 'x';
    const f = (v: number) => (x ? v.toFixed(2).replace('-', '−') : String(Math.round(v)));
    return { label: x ? 'x' : c.log ? 'Reflectivity (log)' : 'Reflectivity', lo: f(c.lo), hi: f(c.hi) + (x ? ' m' : ''), gradient: this.settings.lut().gradient };
  });
  /** By frame: the frames shown with their colour. */
  readonly frameLegend = computed(() => {
    const set = this.sfSet();
    if (this.color() !== 'frame' || !set) return [];
    const colors = this.table();
    return set.frames.map((n, k) => ({ n, color: colors[k % colors.length] })).filter((f) => !this.hidden().has(f.n));
  });
  readonly pal = this.settings.palette;

  // --- the vehicle and its frames ------------------------------------------------------------------

  /** The item's summary (aggregate or frame) and the vehicle's (for the list). */
  readonly summary = computed(() => this.store.response()?.summary ?? null);
  readonly vehicle = computed<VehicleSummary | null>(() => {
    const k = this.key();
    return this.vehicles.all().find((v) => v.id === k) ?? this.store.response()?.vehicle ?? null;
  });
  /** The frames of the open vehicle (once they are loaded). */
  private readonly framesHere = computed(() => this.vehicles.framesOf() === this.key());
  readonly frameGroups = computed(() => (this.framesHere() ? this.vehicles.frameGroups() : { good: [], rest: [] }));
  readonly hasFrames = computed(() => [...this.frameGroups().good, ...this.frameGroups().rest].some((f) => f.has_pcd));
  readonly selectedFrameIds = computed(() =>
    this.framesHere() ? this.vehicles.frames().filter((f) => f.selected).map((f) => f.frame_index!) : [],
  );
  readonly frameSummary = computed(() => {
    const n = this.frameIndex();
    return n === null || !this.framesHere() ? null : (this.vehicles.frames().find((f) => f.frame_index === n) ?? null);
  });
  readonly minPoints = computed(() => num(this.settings.view().minFramePoints));

  /** The frame is one of the listed frames (else the frame select gets an option of its own for it). */
  frameListed(n: number | null): boolean {
    return n === null || (this.framesHere() && this.vehicles.frames().some((f) => f.frame_index === n));
  }
  /** Position of the vehicle in the filtered list, `12 of 1,204`. */
  readonly position = computed(() => {
    const list = this.vehicles.filtered();
    const i = list.findIndex((v) => v.id === this.key());
    return i < 0 ? `${num(list.length)} in the list` : `${num(i + 1)} of ${num(list.length)}`;
  });

  readonly info = computed(() => {
    const doc = this.doc();
    const s = this.summary();
    const v = this.vehicle();
    const status: ReviewStatus = doc?.review.status ?? s?.review_status ?? 'unreviewed';
    const axles = this.onDisk() ? this.docAxles() : this.prelabelAll();
    const regular = axles.filter((a) => a.type === 'axle');
    const lift = axles.length - regular.length;
    const gt = compareGt(doc?.ground_truth?.axle_space, regular.map((a) => a.y), this.app.config().gt_tolerance_m);
    const marked = this.frameIndex() === null ? !!doc?.ground_truth_incorrect : !!s?.gt_incorrect;
    const gtState: GtState = marked ? 'incorrect' : gt.state;
    const cls = v ? classOf(v) : 'none';
    const what = this.onDisk() ? '' : 'Prelabel: ';
    const hasPrelabel = this.prelabelAll().length > 0;
    return {
      status: { text: REVIEW_STATUS_TEXT[status], tone: STATUS_TONE[status], icon: REVIEW_ICON[status] },
      label: this.onDisk() || !s ? (s ? LABEL_BADGE[s.label_state] : null) : null,
      notOpened: !this.onDisk(),
      notOpenedTitle: hasPrelabel ? 'No label file yet: the prelabel is shown in place of labels.' : 'No label file and no prelabel yet.',
      cls: cls === 'none' ? (v?.vehicle_class ?? '') : CLASS_SHORT[cls],
      axles: doc && (this.onDisk() || hasPrelabel) ? `${what}${regular.length} axle${regular.length === 1 ? '' : 's'}${lift ? ` + ${lift} lift` : ''}` : '',
      weight: v?.total_weight != null ? `${num(Math.round(v.total_weight))} kg` : '',
      speed: v?.speed != null ? `${num(Math.round(v.speed))} km/h` : '',
      points: this.cloud() ? `${num(this.cloud()!.count)} points` : '',
      gaps: gt.rows.filter((r) => r.measuredM !== null).map((r) => ({ m: r.measuredM!.toFixed(2), off: r.ok === false, delta: r.deltaM })),
      gtGaps: gt.rows.filter((r) => r.gtM !== null).map((r) => r.gtM!.toFixed(2)),
      // without axles there is nothing to compare
      gt: doc && (axles.length > 0 || gtState !== 'count_mismatch')
        ? { text: gtState === 'missing' ? 'No GT' : `GT ${GT_WORD[gtState].text.toLowerCase()}`, tone: GT_WORD[gtState].tone, icon: GT_ICON[gtState] }
        : null,
      stale: this.store.response()?.stale ?? false,
      otherTransform: this.shownBase() === 'selected_frames' && this.sfSet() !== null && !this.sfSet()!.sameTransform,
      warnings: this.store.response()?.warnings ?? [],
      comment: doc?.review.comment ?? '',
    };
  });

  readonly title = computed(() => {
    const k = this.key();
    return k ? splitKey(k).id : 'No vehicle open';
  });
  readonly baseText = computed(() => {
    switch (this.shownBase()) {
      case 'aggregate': return 'aggregate';
      case 'frame': return `frame ${this.frameIndex()}`;
      default: return this.shownFrames() ? `frames ${this.shownFrames()!.join(', ')}` : 'selected frames';
    }
  });
  /** The canvas in words (screen readers cannot read it). */
  readonly canvasLabel = computed(() => {
    if (!this.key()) return 'No vehicle open';
    const parts = [`${this.mode() === '2d' ? 'Side view' : '3D view'} of ${shortId(this.key()!)}, ${this.baseText()}`];
    const n = this.labelAxles().length;
    if (n) parts.push(`${n} axle${n === 1 ? '' : 's'}`);
    if (this.prelabelShown().length) parts.push('prelabel shown');
    if (this.sfPrelabelShown().length) parts.push('selected-frames prelabel shown');
    if (this.guide()) parts.push('GT guide shown');
    return parts.join(', ');
  });
  readonly loadingText = computed(() => {
    const k = this.key();
    if (!k) return null;
    if (this.store.loading()) return this.frameIndex() === null ? `Loading ${shortId(k)}…` : `Loading frame ${this.frameIndex()}…`;
    if (this.base() === 'selected_frames' && this.sfLoading()) return 'Loading the selected frames…';
    return null;
  });
  /** A message in place of the view (with its action). */
  readonly stageMsg = computed<{ text: string; action?: 'choose' | 'aggregate' | 'showAll' | 'retrySf' | 'retry' } | null>(() => {
    const k = this.key();
    if (!k) return this.wide() ? { text: 'Select a vehicle on the left (or press ↓).' } : { text: 'No vehicle open.', action: 'choose' };
    if (this.frameSummary()?.has_pcd === false) {
      return { text: `Frame ${this.frameIndex()} has no PCD file. Only its label file is left.`, action: 'aggregate' };
    }
    if (this.mode() === '3d' && !this.webgl) return { text: '3D needs WebGL, which is off in this browser.' };
    if (this.shownBase() === 'selected_frames') {
      const err = this.sfError();
      if (err) return { text: err, action: 'retrySf' };
      const set = this.sfSet();
      if (set && set.points.count === 0) return { text: 'selected_frames.pcd of this vehicle has no points.' };
      if (set && this.sfShown()?.points.count === 0) return { text: 'All frames are hidden.', action: 'showAll' };
    }
    return null;
  });
  readonly canExport = computed(() => !!this.key() && this.store.current() && !!this.cloud() && !this.stageMsg());
  /** The default file name of an export. */
  readonly fileName = computed(() => {
    const k = this.key();
    return k ? exportName(k, this.shownBase(), this.frameIndex(), this.shownFrames(), this.mode(), this.camMoved() ? null : this.view().cam) : 'view';
  });
  readonly snapTarget = computed<ViewSnapshot | null>(() => (this.mode() === '3d' ? (this.v3() ?? null) : (this.v2() ?? null)));

  /** Back to the labeling view, with the same vehicle, frame and filters. */
  readonly labelLink = computed(() => {
    const k = this.key();
    const queryParams: Record<string, string> = {};
    for (const [p, v] of Object.entries(filterToParams(this.vehicles.filter()))) if (v) queryParams[p] = v;
    return { commands: k ? itemCommands(k, this.frameIndex()) : ['/'], queryParams };
  });

  constructor() {
    const q = this.route.snapshot.queryParamMap;
    this.vehicles.filter.set(filterFromParams((k) => q.get(k)));
    if (this.vehicles.all().length === 0) void this.vehicles.refresh();

    effect(() => {
      const key = this.key();
      const frame = this.frameIndex();
      untracked(() => {
        if (key) void this.store.load(key, frame);
        if (key && frame !== null) this.lastFrame.set(key, frame);
      });
    });
    effect(() => {
      const key = this.key();
      if (key && this.base() === 'selected_frames') {
        untracked(() => {
          this.sfTried.set(key);
          void this.fp.load(key);
        });
      }
    });
    // another item: the presets apply again
    effect(() => {
      this.store.shownFor();
      untracked(() => this.camMoved.set(false));
    });
    effect(() => {
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify({ listHidden: this.listHidden() }));
      } catch {
        // storage unavailable: for this session only
      }
    });
    // the drawer takes the focus when it opens
    afterRenderEffect(() => {
      if (this.drawerOpen() && !this.wide()) {
        untracked(() => this.host.nativeElement.querySelector<HTMLElement>('#vl-search')?.focus());
      }
    });
  }

  // --- navigation ----------------------------------------------------------------------------------

  /** To another item; another vehicle is a step in the history (Back goes to it), its hidden frames are reset. */
  private nav(key: string, frame: number | null, query: Record<string, string | null> = {}): void {
    const other = key !== this.key();
    void this.router.navigate(viewCommands(key, frame), {
      queryParams: other ? { hide: null, ...query } : query,
      queryParamsHandling: 'merge',
      replaceUrl: !other,
    });
  }

  /** Change the view (the URL, without a history step). */
  patch(p: Partial<ViewState>): void {
    void this.router.navigate([], { queryParams: viewToParams({ ...this.view(), ...p }), queryParamsHandling: 'merge', replaceUrl: true });
  }

  open(e: { id: string; frame: number | null }): void {
    this.drawerOpen.set(false);
    if (e.id !== this.key() || e.frame !== this.frameIndex()) this.nav(e.id, e.frame);
  }

  filterChanged(f: VehicleFilter): void {
    void this.router.navigate([], { queryParams: filterToParams(f), queryParamsHandling: 'merge', replaceUrl: true });
  }

  next(delta: number): void {
    const id = this.vehicles.neighbour(this.key(), delta);
    if (id) this.nav(id, null);
  }

  /** Previous / next item of the vehicle: the aggregate (or its selected frames), then its listed frames. */
  stepFrame(delta: number): void {
    const k = this.key();
    if (!k || !this.framesHere()) return;
    const order = this.vehicles.frameOrder();
    const i = order.indexOf(this.frameIndex());
    const j = i + delta;
    if (i >= 0 && j >= 0 && j < order.length) this.nav(k, order[j]);
  }

  setBase(b: ViewBase, e?: Event): void {
    this.blurPointer(e);
    const k = this.key();
    if (!k || b === this.base()) return;
    if (b === 'frame') {
      const f = this.lastFrame.get(k) ?? this.vehicles.frameOrder()[1] ?? null;
      if (f !== null && this.framesHere()) this.nav(k, f);
      return;
    }
    this.nav(k, null, { base: b === 'selected_frames' ? 'sf' : null });
  }

  pickFrame(e: Event): void {
    const t = e.target as HTMLSelectElement;
    const k = this.key();
    if (k && /^\d+$/.test(t.value)) this.nav(k, Number(t.value));
    t.blur();
  }

  setMode(m: ViewMode, e?: Event): void {
    this.blurPointer(e);
    if (m === '3d' && !this.webgl) return;
    this.patch({ mode: m });
  }

  setCam(c: CameraPreset, e?: Event): void {
    this.blurPointer(e);
    this.camMoved.set(false);
    this.camRequest.update((n) => n + 1);
    if (c !== this.view().cam) this.patch({ cam: c });
  }

  fit(): void {
    if (this.mode() === '3d') {
      this.camMoved.set(false);
      this.camRequest.update((n) => n + 1);
    } else {
      this.fitRequest.update((n) => n + 1);
    }
  }

  toggleOverlay(o: Overlay): void {
    this.patch({ show: { ...this.show(), [o]: !this.show()[o] } });
  }

  setColor(e: Event): void {
    const t = e.target as HTMLSelectElement;
    this.patch({ color: t.value as ViewColor });
    t.blur();
  }

  nextColor(): void {
    const choices = this.viewColors.filter((c) => c !== 'frame' || this.shownBase() === 'selected_frames');
    const i = choices.indexOf(this.color());
    this.patch({ color: choices[(i + 1) % choices.length] });
  }

  // --- selected frames -----------------------------------------------------------------------------

  toggleFrame(n: number): void {
    const h = new Set(this.hidden());
    if (!h.delete(n)) h.add(n);
    this.patch({ hidden: [...h] });
  }

  soloFrame(n: number): void {
    this.patch({ hidden: (this.sfSet()?.frames ?? []).filter((x) => x !== n) });
  }

  showAllFrames(): void {
    this.patch({ hidden: [] });
  }

  retrySf(): void {
    const k = this.key();
    if (k) void this.fp.load(k);
  }

  msgAction(a: 'choose' | 'aggregate' | 'showAll' | 'retrySf' | 'retry'): void {
    if (a === 'choose') this.drawerOpen.set(true);
    else if (a === 'aggregate') this.setBase('aggregate');
    else if (a === 'showAll') this.showAllFrames();
    else if (a === 'retrySf') this.retrySf();
    else this.store.retry();
  }

  // --- panels, popovers, full screen, export -------------------------------------------------------

  toggleList(): void {
    if (this.wide()) this.listHidden.update((h) => !h);
    else if (this.drawerOpen()) this.closeDrawer();
    else this.drawerOpen.set(true);
  }

  /** Close the drawer; the focus goes back to its button (once the page is no longer inert). */
  closeDrawer(): void {
    this.drawerOpen.set(false);
    afterNextRender(() => this.menuBtn()?.nativeElement.focus(), { injector: this.injector });
  }

  toggleFullscreen(): void {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void this.stage()?.nativeElement.requestFullscreen().catch(() => this.notify.info('Full screen is not allowed here'));
  }

  openExport(): void {
    this.closePopovers();
    if (this.canExport() && this.snapTarget()) this.exportOpen.set(true);
  }

  private closePopovers(): void {
    this.overlaysOpen.set(false);
    this.framesOpen.set(false);
    this.menuOpen.set(false);
  }

  /** Close a popover on a click elsewhere. */
  outside(e: Event): void {
    const t = e.target as Element;
    const el = this.host.nativeElement;
    if (this.overlaysOpen() && !el.querySelector('.ov')?.contains(t)) this.overlaysOpen.set(false);
    if (this.framesOpen() && !el.querySelector('.fr')?.contains(t)) this.framesOpen.set(false);
    if (this.menuOpen() && !el.querySelector('.mn')?.contains(t)) this.menuOpen.set(false);
  }

  /** Blur a button clicked with a pointer (it would swallow the keys); keyboard users keep the focus. */
  private blurPointer(e?: Event): void {
    if (e instanceof MouseEvent && e.detail > 0) (e.currentTarget as HTMLElement | null)?.blur();
  }

  fullscreenChanged(): void {
    this.fullscreen.set(!!document.fullscreenElement);
  }

  onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      if (this.overlaysOpen() || this.framesOpen() || this.menuOpen()) {
        this.closePopovers();
        e.preventDefault();
      } else if (this.drawerOpen() && !document.querySelector('app-dialog')) {
        this.closeDrawer();
        e.preventDefault();
      }
      return;
    }
    const t = e.target as HTMLElement;
    // not while typing, nor while a dialog or the drawer is open
    if (t.closest('input, textarea, select, [contenteditable="true"]') || document.querySelector('[aria-modal="true"]')) return;
    if (this.drawerOpen() && !this.wide()) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key;
    if (ctrl && ['s', 'z', 'y'].includes(k.toLowerCase())) {
      e.preventDefault();
      this.warnEdit();
      return;
    }
    if (ctrl || e.altKey) return;
    let handled = true;
    // no auto-repeat on the moves: every step reads a PCD from the share
    const step = (fn: () => void) => {
      if (!e.repeat) fn();
    };
    if (k === 'PageDown' || k === 'ArrowDown') step(() => this.next(1));
    else if (k === 'PageUp' || k === 'ArrowUp') step(() => this.next(-1));
    else if (k === 'ArrowRight' || k === '.') step(() => this.stepFrame(1));
    else if (k === 'ArrowLeft' || k === ',') step(() => this.stepFrame(-1));
    else if (k === 's' || k === 'S') this.setBase(this.base() === 'selected_frames' ? 'aggregate' : 'selected_frames');
    else if (k === 'f') this.fit();
    else if (k === 'p') this.toggleOverlay('pre');
    else if (k === 'P') this.toggleOverlay('sfpre');
    else if (k === 'G') this.toggleOverlay('gt');
    else if (k === 'h') this.toggleOverlay('labels');
    else if (k === 'v') this.setMode(this.mode() === '2d' ? '3d' : '2d');
    else if (k === 'c') this.nextColor();
    else if (k === 'e') this.openExport();
    else if (k === 'l') this.toggleList();
    else if (k === '?') this.app.shortcutsOpen.set(true);
    else if (EDIT_KEYS.has(k) || /^[1-9]$/.test(k)) this.warnEdit();
    else handled = false;
    if (handled) e.preventDefault();
  }

  /** Once per visit: the viewer changes nothing. */
  private warnEdit(): void {
    if (this.warned) return;
    this.warned = true;
    this.notify.info('The viewer changes nothing. Open the vehicle in the labeling view to edit.');
  }
}
