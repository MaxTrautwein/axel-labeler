import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { TimeoutError, firstValueFrom, timeout } from 'rxjs';

import {
  AppConfig,
  BulkEdit,
  BulkResult,
  Bounds,
  DepthFit,
  ExportInfo,
  ExportJob,
  FrameSet,
  Health,
  ImportReport,
  ImportResult,
  LabelEdit,
  Points,
  ReviewStatus,
  STRIDE,
  SaveResponse,
  VehicleClassEdit,
  VehicleResponse,
  VehicleSummary,
} from './models';
import { vehiclePath } from './keys';

export interface WithEtag<T> {
  body: T;
  etag: string;
}

export function errorMessage(err: unknown): string {
  if (err instanceof HttpErrorResponse) {
    if (err.status === 0) return 'Server not reachable';
    const detail = err.error?.detail;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) return detail.map((d) => d.msg ?? String(d)).join('; ');
    return `${err.status} ${err.statusText}`;
  }
  return err instanceof Error ? err.message : String(err);
}

export function isConflict(err: unknown): boolean {
  return err instanceof HttpErrorResponse && err.status === 409;
}

export function isNotFound(err: unknown): boolean {
  return err instanceof HttpErrorResponse && err.status === 404;
}

/**
 * The API could not be reached: no connection (a locked phone, a VPN reconnecting), a proxy that
 * lost it, or no answer in time (a request through a tunnel that is gone may hang instead of failing).
 */
export function isConnectionLost(err: unknown): boolean {
  return err instanceof TimeoutError || (err instanceof HttpErrorResponse && [0, 502, 503, 504].includes(err.status));
}

/** How long a poll of a running job waits for its answer before it counts as a lost connection. */
const POLL_TIMEOUT_MS = 10_000;

export function computeBounds(data: Float32Array): Bounds {
  const b: Bounds = {
    xMin: Infinity, xMax: -Infinity, yMin: Infinity, yMax: -Infinity,
    zMin: Infinity, zMax: -Infinity, rMin: Infinity, rMax: -Infinity,
  };
  for (let i = 0; i < data.length; i += STRIDE) {
    const x = data[i], y = data[i + 1], z = data[i + 2], r = data[i + 3];
    if (x < b.xMin) b.xMin = x;
    if (x > b.xMax) b.xMax = x;
    if (y < b.yMin) b.yMin = y;
    if (y > b.yMax) b.yMax = y;
    if (z < b.zMin) b.zMin = z;
    if (z > b.zMax) b.zMax = z;
    if (r < b.rMin) b.rMin = r;
    if (r > b.rMax) b.rMax = r;
  }
  if (data.length === 0) {
    return { xMin: 0, xMax: 1, yMin: 0, yMax: 1, zMin: 0, zMax: 1, rMin: 0, rMax: 1 };
  }
  return b;
}

/**
 * Body of `/selected-frames/points`: float32 [x, y, z, reflectivity] per point, then one uint16 per
 * point, the position of its frame in `X-Frames` (comma-separated frame indices). `X-Same-Transform`
 * `1`: the points share the aggregate's coordinates.
 */
export function parseFrameSet(buffer: ArrayBuffer, framesHeader: string, sameTransform = false): FrameSet {
  const count = buffer.byteLength / (STRIDE * 4 + 2);
  if (!Number.isInteger(count)) throw new Error('selected frames: unexpected response size');
  const data = new Float32Array(buffer, 0, count * STRIDE);
  const frameOf = new Uint16Array(buffer, count * STRIDE * 4, count);
  const frames = framesHeader ? framesHeader.split(',').map(Number) : [];
  return { frames, points: { data, count, bounds: computeBounds(data) }, frameOf, sameTransform };
}

@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);

  /** `key`: the vehicle key `<day>/<id>`. */
  private url(key: string, suffix = ''): string {
    return vehiclePath(key) + suffix;
  }

  /** Query parameters selecting a single frame (null = the aggregate). */
  private params(frame: number | null): Record<string, number> {
    return frame === null ? {} : { frame };
  }

  config(): Promise<AppConfig> {
    return firstValueFrom(this.http.get<AppConfig>('/api/config'));
  }

  async health(): Promise<Health> {
    try {
      return await firstValueFrom(this.http.get<Health>('/api/health'));
    } catch (err) {
      // 503 still carries the details
      if (err instanceof HttpErrorResponse && err.status === 503 && err.error) return err.error;
      throw err;
    }
  }

  vehicles(rescan = false): Promise<VehicleSummary[]> {
    const params = rescan ? { rescan: 'true' } : undefined;
    return firstValueFrom(this.http.get<VehicleSummary[]>('/api/vehicles', { params }));
  }

  /** The single frames of a vehicle. */
  frames(id: string): Promise<VehicleSummary[]> {
    return firstValueFrom(this.http.get<VehicleSummary[]>(this.url(id, '/frames')));
  }

  /** `readonly` (the viewer): nothing is written, not even a new label file or a prelabel import. */
  async vehicle(id: string, frame: number | null, readonly = false): Promise<WithEtag<VehicleResponse>> {
    const params = readonly ? { ...this.params(frame), readonly: 'true' } : this.params(frame);
    const r = await firstValueFrom(this.http.get<VehicleResponse>(this.url(id), { params, observe: 'response' }));
    return { body: r.body!, etag: r.headers.get('ETag') ?? '' };
  }

  async save(id: string, frame: number | null, edit: LabelEdit, etag: string): Promise<WithEtag<SaveResponse>> {
    const headers = new HttpHeaders({ 'If-Match': etag });
    const r = await firstValueFrom(
      this.http.put<SaveResponse>(this.url(id), edit, { headers, params: this.params(frame), observe: 'response' }),
    );
    return { body: r.body!, etag: r.headers.get('ETag') ?? '' };
  }

  /**
   * A person's decision on the vehicle class (aggregates only), saved at once; only the decision
   * changes. `etag`: the label file as read (409 if it changed since); null: no check.
   */
  async setVehicleClass(id: string, edit: VehicleClassEdit, etag: string | null): Promise<WithEtag<SaveResponse>> {
    const headers = etag === null ? undefined : new HttpHeaders({ 'If-Match': etag });
    const r = await firstValueFrom(
      this.http.put<SaveResponse>(this.url(id, '/vehicle-class'), edit, { headers, observe: 'response' }),
    );
    return { body: r.body!, etag: r.headers.get('ETag') ?? '' };
  }

  async points(id: string, frame: number | null): Promise<Points> {
    const buffer = await firstValueFrom(
      this.http.get(this.url(id, '/points'), { params: this.params(frame), responseType: 'arraybuffer' }),
    );
    const data = new Float32Array(buffer);
    return { data, count: data.length / STRIDE, bounds: computeBounds(data) };
  }

  /** `<id>/selected_frames.pcd`: the selected single frames in one cloud, with the frame of each point. */
  async selectedFrames(id: string): Promise<FrameSet> {
    const r = await firstValueFrom(
      this.http.get(this.url(id, '/selected-frames/points'), { responseType: 'arraybuffer', observe: 'response' }),
    );
    return parseFrameSet(r.body!, r.headers.get('X-Frames') ?? '', r.headers.get('X-Same-Transform') === '1');
  }

  /** `selectedFrames`: fit on the points of the aggregate's selected_frames.pcd. */
  autodepth(
    id: string, frame: number | null, y: number, z: number, radius: number, selectedFrames = false,
  ): Promise<DepthFit> {
    const params = selectedFrames ? { ...this.params(frame), selected_frames: 'true' } : this.params(frame);
    return firstValueFrom(this.http.post<DepthFit>(this.url(id, '/autodepth'), { y, z, radius }, { params }));
  }

  /**
   * `selectedFrames`: import the aggregate's selected-frames prelabel instead of its own. `etag`: the
   * label file as read (409 if it changed since); none: no check.
   */
  async reimport(
    id: string, frame: number | null, keepAxles: boolean, selectedFrames = false, etag: string | null = null,
  ): Promise<WithEtag<VehicleResponse>> {
    const headers = etag === null ? undefined : new HttpHeaders({ 'If-Match': etag });
    const r = await firstValueFrom(
      this.http.post<VehicleResponse>(
        this.url(id, '/reimport-prelabel'),
        { keep_axles: keepAxles, selected_frames: selectedFrames },
        { headers, params: this.params(frame), observe: 'response' },
      ),
    );
    return { body: r.body!, etag: r.headers.get('ETag') ?? '' };
  }

  async acceptPcd(id: string, frame: number | null): Promise<WithEtag<VehicleResponse>> {
    const r = await firstValueFrom(
      this.http.post<VehicleResponse>(
        this.url(id, '/accept-pcd'),
        {},
        { params: this.params(frame), observe: 'response' },
      ),
    );
    return { body: r.body!, etag: r.headers.get('ETag') ?? '' };
  }

  /** Change the comment, review status and GT mark of several vehicles (aggregates). */
  bulkEdit(edit: BulkEdit): Promise<BulkResult> {
    return firstValueFrom(this.http.post<BulkResult>('/api/vehicles/bulk-edit', edit));
  }

  /** `replaceUpdated`: also replace changed prelabels in label files nothing was done to by hand. */
  importPrelabels(replaceUpdated: boolean): Promise<ImportResult> {
    return firstValueFrom(this.http.post<ImportResult>('/api/prelabels/import', { replace_updated: replaceUpdated }));
  }

  /** Start an export in the API; it runs on if this page goes away. */
  startExport(reviewStatuses: ReviewStatus[]): Promise<ExportJob> {
    return firstValueFrom(this.http.post<ExportJob>('/api/export', { review_status: reviewStatuses }));
  }

  /** How the export `id` is going (404 if the API does not know it, e.g. after a restart). */
  exportJob(id: string): Promise<ExportJob> {
    return firstValueFrom(this.http.get<ExportJob>(`/api/export/${encodeURIComponent(id)}`).pipe(timeout(POLL_TIMEOUT_MS)));
  }

  /** The export folders in the export directory, newest first. */
  exports(): Promise<ExportInfo[]> {
    return firstValueFrom(this.http.get<ExportInfo[]>('/api/exports'));
  }

  /** Take the export folder `name` over into the current labels folder. */
  importExport(name: string): Promise<ImportReport> {
    return firstValueFrom(this.http.post<ImportReport>(`/api/exports/${name.split('/').map(encodeURIComponent).join('/')}/import`, {}));
  }
}
