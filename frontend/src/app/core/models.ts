// File formats come from the generated types (docs/schema -> npm run gen:types).
import type {
  AxelLabels,
  GroundTruth,
  LabelAxle,
  PrelabelAxle,
  Review,
  VehicleClassReview,
} from './generated/axel-labels.v1.schema';
import type { AxelLabelsExport } from './generated/axel-labels-export.v2.schema';
import type { AxelPrelabel } from './generated/axel-prelabel.v1.schema';
import type { AxelVehicleClass } from './generated/axel-vehicle-class.v1.schema';

export type {
  AxelLabels, AxelLabelsExport, AxelPrelabel, AxelVehicleClass, GroundTruth, LabelAxle, PrelabelAxle, Review,
  VehicleClassReview,
};

export type AxleType = LabelAxle['type'];
export type ReviewStatus = Review['status'];
/** The review statuses in the order of the review buttons, with their words. */
export const REVIEW_STATUS_TEXT: Record<ReviewStatus, string> = {
  ok: 'OK',
  not_ok: 'Not OK',
  bad_data: 'Bad data',
  unreviewed: 'Unreviewed',
};
export const REVIEW_STATUSES = Object.keys(REVIEW_STATUS_TEXT) as ReviewStatus[];
export type LabelState = 'none' | 'prelabel_available' | 'prelabeled' | 'edited';

/** `own`: the item's prelabel file; `selected_frames`: the aggregate's selected-frames prelabel. */
export type PrelabelSource = 'own' | 'selected_frames';

/**
 * Where the imported prelabel of a label file comes from: the item's own prelabel file, or (aggregate
 * only) the prelabel of selected_frames.pcd. Null without an imported prelabel.
 */
export function prelabelSourceOf(doc: AxelLabels): PrelabelSource | null {
  if (!doc.prelabel) return null;
  const own = doc.single_frame != null || doc.prelabel.document.pcd.file !== 'selected_frames.pcd';
  return own ? 'own' : 'selected_frames';
}
/** `incorrect`: the ground truth is marked incorrect (by the prelabeler or a person). */
export type GtState = 'missing' | 'invalid' | 'count_mismatch' | 'gap_mismatch' | 'match' | 'incorrect';
/** Who marked the ground truth incorrect. */
export type GtMarkBy = 'prelabeler' | 'user';

/** A label axle being edited; `key` is a client-side identity, never sent to the server. */
export interface EditAxle extends LabelAxle {
  key: number;
}

/** List entry of the aggregate `id`, or (frame_index set) of one of its single frames. */
export interface VehicleSummary {
  /** The vehicle key `<day>/<vehicle_id>` (see core/keys.ts). */
  id: string;
  /** The day folder `YYYY-MM-DD` the vehicle is in. */
  day: string;
  frame_index: number | null;
  /** Single frames only: fused into the aggregate. */
  selected: boolean | null;
  has_pcd: boolean;
  has_prelabel: boolean;
  axle_count: number;
  lift_axle_count: number;
  /** Axles marked `uncertain_axle` / `uncertain_lift` (label files only). */
  uncertain_axle_count: number;
  uncertain_lift_count: number;
  /** The label file has an `uncertain_checked_at`: someone checked its axles for uncertain ones. */
  uncertain_checked: boolean;
  label_state: LabelState;
  prelabel_updated: boolean;
  review_status: ReviewStatus;
  gt_state: GtState;
  stale: boolean | null;
  updated_at: string | null;
  error: string | null;
  /** Aggregates only: number of frame label files, and how many of them are reviewed. */
  frames_labeled: number;
  frames_reviewed: number;
  /** Single frames only: number of points in the frame's PCD (from its header). */
  point_count?: number | null;
  /** `vehicle_class` of the vehicle's transform.json, verbatim (null if unknown). */
  vehicle_class: string | null;
  /** From transform.json as well (null if unknown): the weight (kg) and speed (km/h) the weighing
   * station measured, and the source of the record (`data_source_identifier`). */
  total_weight: number | null;
  speed: number | null;
  data_source_identifier: string | null;
  /**
   * The vehicle's class decision (a frame has its aggregate's): the class a person set, where it came
   * from, the reason. The class of the vehicle is `vehicle_class_set`, else `vehicle_class`.
   */
  vehicle_class_set: string | null;
  vehicle_class_by: GtMarkBy | null;
  vehicle_class_reason: string;
  /** The class of the vehicle's proposal file (`<uuid>.vehicle-class.json`), and its reason. */
  vehicle_class_proposal: string | null;
  vehicle_class_proposal_reason: string;
  /** The proposal differs from the class in effect, and nobody decided on it yet. */
  vehicle_class_proposal_open: boolean;
  /** The vehicle's GT mark (a frame has its aggregate's), and the reason given with it. */
  gt_incorrect: GtMarkBy | null;
  gt_incorrect_reason: string;
  /** The prelabel in use (imported, else the one to import) placed its axles using the GT spacing. */
  prelabel_depends_on_gt: boolean;
  /** `ground_truth.axle_space`, verbatim. */
  gt_axle_space: string | null;
  review_comment: string;
  reviewed_at: string | null;
}

export interface VehicleResponse {
  doc: AxelLabels;
  /** The opened item (aggregate or frame). */
  summary: VehicleSummary | null;
  /** The aggregate, for the vehicle list. */
  vehicle: VehicleSummary | null;
  stale: boolean;
  prelabel_updated: boolean;
  warnings: string[];
  /** Aggregate only: the prelabel of `<id>/selected_frames.pcd`, for comparison (never imported). */
  selected_prelabel: AxelPrelabel | null;
  /** The vehicle's class proposal (`<uuid>.vehicle-class.json`, read when opened). */
  vehicle_class_proposal: AxelVehicleClass | null;
  /**
   * The axles are those of a label file. False: there is none yet, or a read-only open imported the
   * prelabel in memory only (the axles are then the prelabel's).
   */
  labels_on_disk: boolean;
}

export interface SaveResponse {
  doc: AxelLabels;
  summary: VehicleSummary | null;
  vehicle: VehicleSummary | null;
}

export interface LabelEdit {
  axles: LabelAxle[];
  review: { status: ReviewStatus; comment: string };
  /** Aggregates only. true: mark the GT incorrect; false: remove the mark; absent/null: keep it. */
  ground_truth_incorrect?: boolean | null;
  /** true: the axles were checked for uncertain ones (stamped once); false: remove the stamp; absent/null: keep it. */
  uncertain_checked?: boolean | null;
}

/**
 * A person's decision on the vehicle class (aggregates only): `vehicle_class` (null removes the
 * decision); `accept_proposal`: accept the current proposal, which must propose that class (409
 * otherwise); `restore`: undo, write this decision back as it was.
 */
export interface VehicleClassEdit {
  vehicle_class?: string | null;
  accept_proposal?: boolean;
  reason?: string;
  restore?: VehicleClassReview | null;
}

/** The two uncertainty marks of an axle. */
export type Uncertainty = 'axle' | 'lift';
export const UNCERTAIN_FIELD = { axle: 'uncertain_axle', lift: 'uncertain_lift' } as const;
export const UNCERTAIN_TEXT: Record<Uncertainty, string> = { axle: 'Uncertain axle', lift: 'Uncertain lift' };

/** An axle's label as drawn and listed: `2`, `3 lift`, with `?` for its marks (`2?`, `3 lift?`, `2? lift?`). */
export function axleLabel(a: { type: string; uncertain_axle?: boolean; uncertain_lift?: boolean }, n: number): string {
  const lift = a.type === 'lift_axle' || a.uncertain_lift ? ` lift${a.uncertain_lift ? '?' : ''}` : '';
  return `${n}${a.uncertain_axle ? '?' : ''}${lift}`;
}

/** The axle has a mark. */
export function isUncertain(a: { uncertain_axle?: boolean; uncertain_lift?: boolean }): boolean {
  return !!(a.uncertain_axle || a.uncertain_lift);
}

/** Changes for several vehicles: comment, then review status, then GT mark (null/absent: keep). */
export interface BulkEdit {
  ids: string[];
  comment_remove?: string | null;
  comment_set?: string | null;
  review_status?: ReviewStatus | null;
  ground_truth_incorrect?: boolean | null;
}

export interface BulkResult {
  changed: number;
  unchanged: number;
  failed: { id: string; error: string }[];
  /** The vehicles that changed. */
  summaries: VehicleSummary[];
}

export interface AppConfig {
  version: string;
  gt_tolerance_m: number;
  max_depth_m: number;
  prelabel_enabled: boolean;
  export_enabled: boolean;
}

export interface Health {
  ok: boolean;
  version: string;
  pcd_dir: boolean;
  /** Folders `YYYY-MM-DD` in the PCD folder. */
  day_folders: number;
  pcd_count: number;
  labels_dir_writable: boolean | null;
  prelabel_dir: boolean | null;
  export_dir_writable: boolean | null;
  /** The long task (rescan, import, export) the backend is running, if any. */
  activity: Activity | null;
  /** Duration of the last rescan in seconds (null before the first one). */
  last_rescan_s: number | null;
}

export type TaskName = 'startup' | 'rescan' | 'import_prelabels' | 'import' | 'export' | 'bulk_edit';

/** Progress of a long task: `step` with `done` of `total` (total 0: no count). */
export interface Activity {
  task: TaskName;
  step: string;
  done: number;
  total: number;
  /** Since the task started. */
  seconds: number;
  /** All steps of the task, known when it starts; steps with nothing to do are passed over. */
  steps: string[];
  /** Position of `step` in `steps` (null if it is not one of them). */
  step_index: number | null;
  /** Seconds left in the step at its speed so far (null until that can be told). */
  eta_s: number | null;
}

export interface DepthFit {
  x_min: number;
  x_max: number;
  n_points: number;
  warning: string | null;
}

export interface ImportResult {
  imported: number;
  /** Label files made anew from their changed prelabel file. */
  replaced: number;
  /** Vehicles that still have a changed prelabel file (reviewed or edited). */
  updated_left: number;
  /** `id`: the vehicle key. */
  failed: { id: string; frame_index: number | null; error: string }[];
}

export interface ExportResponse {
  folder: string;
  manifest: AxelLabelsExport;
}

/** The long tasks that run as a job in the API: the request that starts one answers at once. */
export type JobKind = 'export' | 'import' | 'import_prelabels';

/**
 * A long task running in the API, independent of the request that started it (`GET /api/jobs/{id}`
 * tells how it went). `result`: export → ExportResponse, import → ImportReport, import_prelabels →
 * ImportResult.
 */
export interface Job {
  id: string;
  kind: JobKind;
  state: 'running' | 'done' | 'failed';
  result: ExportResponse | ImportReport | ImportResult | null;
  error: string | null;
}

/** An export folder in the export directory, from its manifest (version 1 or 2). */
export interface ExportInfo {
  name: string;
  created_at: string | null;
  format_version: number;
  review_status: string[];
  count: number;
  /** The days of its items, sorted, without unknown ones. */
  days: string[];
}

export type ImportSkipReason = 'day_unknown' | 'missing_pcd' | 'pcd_changed' | 'already_labeled' | 'invalid';

export interface ImportReport {
  /** Label files taken over whole (identical PCD). */
  labels: number;
  /** Bad-data reviews taken over onto a changed PCD. */
  reviews: number;
  skipped: { vehicle_id: string; day: string | null; frame_index: number | null; reason: ImportSkipReason }[];
}

export interface Bounds {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  zMin: number;
  zMax: number;
  rMin: number;
  rMax: number;
}

/** Interleaved float32 [x, y, z, reflectivity] per point. */
export interface Points {
  data: Float32Array;
  count: number;
  bounds: Bounds;
}

export const STRIDE = 4;

/** The points of several single frames as one set. */
export interface FrameSet {
  /** Frame indices, in the given order. */
  frames: number[];
  points: Points;
  /** Per point: the position of its frame in `frames`. */
  frameOf: Uint16Array;
  /** Transformed like the aggregate (same coordinates); false: off by the difference of two transforms. */
  sameTransform: boolean;
}
