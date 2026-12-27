"""FastAPI app (API only; the Angular build is served by nginx)."""

import contextlib
import logging
import threading
import uuid
from collections.abc import AsyncIterator, Callable
from typing import Any, Literal

import numpy as np
from fastapi import Body, FastAPI, Header, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from axel_labler import __version__
from axel_labler.config import Config, setup_logging
from axel_labler.export import export_folder, list_exports, run_export, run_import
from axel_labler.model import (
    BulkEdit,
    BulkResult,
    ExportInfo,
    ExportManifest,
    ImportReport,
    LabelDoc,
    LabelEdit,
    PrelabelDoc,
    ReviewStatus,
    VehicleClassDoc,
    VehicleClassEdit,
    VehicleSummary,
)
from axel_labler.store import (
    NEW_ETAG,
    NotFoundError,
    OpenResult,
    Store,
    StoreError,
    etag,
    make_key,
)

log = logging.getLogger(__name__)


class VehicleResponse(BaseModel):
    doc: LabelDoc
    summary: VehicleSummary | None = Field(description="The opened item (aggregate or frame).")
    vehicle: VehicleSummary | None = Field(description="The aggregate, for the vehicle list.")
    stale: bool
    prelabel_updated: bool
    warnings: list[str]
    selected_prelabel: PrelabelDoc | None = Field(
        default=None,
        description="Aggregate only: the prelabel of `<id>/selected_frames.pcd`, for comparison.",
    )
    vehicle_class_proposal: VehicleClassDoc | None = Field(
        default=None,
        description="The vehicle's class proposal (`<id>.vehicle-class.json`, read now).",
    )
    labels_on_disk: bool = Field(
        default=True,
        description="The axles are those of a label file (False: there is none yet, or `readonly` "
        "imported the prelabel in memory only).",
    )


class SaveResponse(BaseModel):
    doc: LabelDoc
    summary: VehicleSummary | None
    vehicle: VehicleSummary | None


class AutodepthRequest(BaseModel):
    y: float
    z: float
    radius: float = Field(gt=0)


class AutodepthResponse(BaseModel):
    x_min: float
    x_max: float
    n_points: int
    warning: str | None


class ExportRequest(BaseModel):
    review_status: list[ReviewStatus] = Field(default_factory=lambda: ["ok"], min_length=1)


class ExportResponse(BaseModel):
    folder: str
    manifest: ExportManifest


JobKind = Literal["export", "import", "import_prelabels"]


class Job(BaseModel):
    """A long task (export, import of an export, prelabel import) running in the API,
    independent of the request that started it: a phone that locks or a VPN that reconnects
    loses the request, not the task."""

    id: str
    kind: JobKind
    state: Literal["running", "done", "failed"] = "running"
    # export: ExportResponse; import: ImportReport; import_prelabels: the counts of `import_all`
    result: ExportResponse | ImportReport | dict[str, Any] | None = None
    error: str | None = None


# the jobs the API remembers (in memory: there is one worker process)
JOBS_KEPT = 20


def create_app(cfg: Config | None = None) -> FastAPI:
    # uvicorn logs nothing until this factory returns
    setup_logging()
    cfg = cfg or Config.from_env()
    log.info(
        "axel-labler %s starting: pcd %s, labels %s, prelabels %s, cache %s",
        __version__,
        cfg.pcd_dir,
        cfg.labels_dir,
        cfg.prelabel_dir,
        cfg.cache_dir,
    )
    store = Store(cfg)
    # the first scan of a share can be slow: the API answers meanwhile, `health` reports it
    store.start_background()

    @contextlib.asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        yield
        # between long tasks the caches are written at most every 30 s: keep what is new
        store.flush(timeout=5)

    app = FastAPI(title="axel-labler", version=__version__, lifespan=lifespan)
    app.state.store = store

    @app.exception_handler(StoreError)
    def _store_error(_request: Request, exc: StoreError) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=exc.status)

    def vehicle_response(
        vid: str, frame: int | None, result: OpenResult, response: Response
    ) -> VehicleResponse:
        tag = etag(result.doc) if result.exists else NEW_ETAG
        response.headers["ETag"] = f'"{tag}"'
        selected, selected_warnings = store.selected_prelabel(vid) if frame is None else (None, [])
        proposal, class_warnings = store.class_proposal(vid)
        return VehicleResponse(
            doc=result.doc,
            summary=store.summary(vid, frame),
            vehicle=store.summary(vid),
            stale=result.stale,
            prelabel_updated=result.prelabel_updated,
            warnings=result.warnings + selected_warnings + class_warnings,
            selected_prelabel=selected,
            vehicle_class_proposal=proposal,
            labels_on_disk=result.on_disk,
        )

    @app.get("/api/health")
    def health(response: Response) -> dict:
        info = store.health()
        if not info["ok"]:
            response.status_code = 503
        return info

    @app.get("/api/config")
    def config() -> dict:
        return {
            "version": __version__,
            "gt_tolerance_m": cfg.gt_tolerance_m,
            "max_depth_m": cfg.max_depth_m,
            "prelabel_enabled": cfg.prelabel_dir is not None,
            "export_enabled": cfg.export_dir is not None,
        }

    @app.get("/api/vehicles")
    def vehicles(rescan: bool = False) -> list[VehicleSummary]:
        if rescan:
            store.rescan()
        return store.summaries()

    @app.post("/api/vehicles/bulk-edit")
    def bulk_edit(edit: BulkEdit) -> BulkResult:
        """Change the comment, review status and GT mark of several vehicles (aggregates)."""
        return store.bulk_edit(edit)

    # A vehicle is `{day}/{vid}` (its day folder and id); `frame` (query parameter) selects a single
    # frame of it, omitted = the aggregate.

    @app.get("/api/vehicles/{day}/{vid}")
    def get_vehicle(
        day: str, vid: str, response: Response, frame: int | None = None, readonly: bool = False
    ) -> VehicleResponse:
        """`readonly` (the viewer): write nothing, not even a new label file or a prelabel
        import (it is done in memory only)."""
        key = make_key(day, vid)
        return vehicle_response(key, frame, store.open(key, frame, write=not readonly), response)

    @app.put("/api/vehicles/{day}/{vid}")
    def put_vehicle(
        day: str,
        vid: str,
        edit: LabelEdit,
        response: Response,
        frame: int | None = None,
        if_match: str | None = Header(None),
    ) -> SaveResponse:
        key = make_key(day, vid)
        doc = store.save(key, edit, if_match, frame)
        response.headers["ETag"] = f'"{etag(doc)}"'
        return SaveResponse(doc=doc, summary=store.summary(key, frame), vehicle=store.summary(key))

    @app.put("/api/vehicles/{day}/{vid}/vehicle-class")
    def put_vehicle_class(
        day: str,
        vid: str,
        edit: VehicleClassEdit,
        response: Response,
        if_match: str | None = Header(None),
    ) -> SaveResponse:
        """A person's decision on the vehicle class (aggregates only); saved at once, only the
        decision changes. `If-Match` (optional): refuse (409) if the label file changed."""
        key = make_key(day, vid)
        doc = store.set_vehicle_class(key, edit, if_match)
        response.headers["ETag"] = f'"{etag(doc)}"'
        return SaveResponse(doc=doc, summary=store.summary(key), vehicle=store.summary(key))

    @app.get("/api/vehicles/{day}/{vid}/frames")
    def frames(day: str, vid: str) -> list[VehicleSummary]:
        return store.frames(make_key(day, vid))

    @app.get("/api/vehicles/{day}/{vid}/points")
    def points(day: str, vid: str, frame: int | None = None) -> Response:
        pts = store.points(make_key(day, vid), frame)
        return Response(
            content=pts.astype("<f4").tobytes(),
            media_type="application/octet-stream",
            headers={"X-Point-Count": str(len(pts)), "X-Point-Fields": "x,y,z,reflectivity"},
        )

    @app.get("/api/vehicles/{day}/{vid}/selected-frames/points")
    def selected_points(day: str, vid: str) -> Response:
        """`<id>/selected_frames.pcd`: float32 [x, y, z, reflectivity] per point, then one uint16
        per point, the position of its frame in `X-Frames`. `X-Same-Transform` 1: it shares the
        aggregate's coordinates."""
        key = make_key(day, vid)
        pts, frame_index = store.selected_points(key)
        frames, position = np.unique(frame_index, return_inverse=True)
        return Response(
            content=pts.astype("<f4").tobytes() + position.astype("<u2").tobytes(),
            media_type="application/octet-stream",
            headers={
                "X-Point-Count": str(len(pts)),
                "X-Point-Fields": "x,y,z,reflectivity",
                "X-Frames": ",".join(str(n) for n in frames),
                "X-Same-Transform": "1" if store.selected_frames_aligned(key) else "0",
            },
        )

    @app.post("/api/vehicles/{day}/{vid}/autodepth")
    def autodepth(
        day: str,
        vid: str,
        req: AutodepthRequest,
        frame: int | None = None,
        selected_frames: bool = False,
    ) -> AutodepthResponse:
        key = make_key(day, vid)
        fit = store.autodepth(key, req.y, req.z, req.radius, frame, selected_frames)
        return AutodepthResponse(
            x_min=fit.x_min, x_max=fit.x_max, n_points=fit.n_points, warning=fit.warning
        )

    @app.post("/api/vehicles/{day}/{vid}/reimport-prelabel")
    def reimport(
        day: str,
        vid: str,
        response: Response,
        frame: int | None = None,
        keep_axles: bool = Body(False, embed=True),
        selected_frames: bool = Body(False, embed=True),
        if_match: str | None = Header(None),
    ) -> VehicleResponse:
        """`If-Match` (optional): refuse (409) if the label file changed since it was read."""
        key = make_key(day, vid)
        result = store.reimport_prelabel(key, keep_axles, frame, selected_frames, if_match)
        return vehicle_response(key, frame, result, response)

    @app.post("/api/vehicles/{day}/{vid}/accept-pcd")
    def accept_pcd(
        day: str, vid: str, response: Response, frame: int | None = None
    ) -> VehicleResponse:
        key = make_key(day, vid)
        return vehicle_response(key, frame, store.accept_pcd(key, frame), response)

    jobs: dict[str, Job] = {}

    def start_job(kind: JobKind, work: Callable[[], Any]) -> Job:
        """Run `work` in a thread of its own; `GET /api/jobs/{id}` tells how it went. It runs on
        when the client goes away; no proxy timeout ends it."""
        job = Job(id=uuid.uuid4().hex, kind=kind)
        jobs[job.id] = job
        for old in list(jobs)[:-JOBS_KEPT]:
            jobs.pop(old, None)
        started = job.model_copy()  # the thread changes `job`, maybe before the answer is sent

        def run() -> None:
            try:
                job.result = work()
                job.state = "done"
            except StoreError as exc:
                job.error, job.state = str(exc), "failed"
            except Exception as exc:
                log.exception("%s job %s failed", kind, job.id)
                job.error, job.state = f"{type(exc).__name__}: {exc}", "failed"

        threading.Thread(target=run, name=kind, daemon=True).start()
        return started

    @app.get("/api/jobs/{job_id}")
    def get_job(job_id: str) -> Job:
        job = jobs.get(job_id)
        if job is None:
            raise NotFoundError("unknown job (did the API restart?)")
        return job

    @app.post("/api/prelabels/import", status_code=202)
    def import_prelabels(replace_updated: bool = Body(False, embed=True)) -> Job:
        """Start importing the prelabels (a job). `replace_updated`: also replace the label files
        whose prelabel file changed, if nothing was done to them by hand."""
        return start_job("import_prelabels", lambda: store.import_all(replace_updated))

    @app.post("/api/export", status_code=202)
    def export(req: ExportRequest) -> Job:
        """Start an export (a job)."""
        if cfg.export_dir is None:
            raise StoreError("no export directory configured (AXEL_EXPORT_DIR)")

        def work() -> ExportResponse:
            manifest, _folder = run_export(store, req.review_status)
            return ExportResponse(folder=manifest.roots.export, manifest=manifest)

        return start_job("export", work)

    @app.get("/api/exports")
    def exports() -> list[ExportInfo]:
        return list_exports(store)

    @app.post("/api/exports/{name:path}/import", status_code=202)
    def import_export(name: str) -> Job:
        """Start taking the export folder `name` (`<timestamp>` or `<day>/<timestamp>`) over into
        the current labels folder (a job)."""
        folder = export_folder(store, name)  # an unknown name is refused at once (404)
        return start_job("import", lambda: run_import(store, folder))

    return app
