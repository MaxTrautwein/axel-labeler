"""Pydantic models: the single source of truth for all file formats (see docs/*.md).

The JSON Schemas in docs/schema/ are generated from these models (`axel-labler schema`).
"""

from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

LABEL_FORMAT = "axel-labels"
PRELABEL_FORMAT = "axel-prelabel"
EXPORT_FORMAT = "axel-labels-export"
FORMAT_VERSION = 1
EXPORT_FORMAT_VERSION = 2

AxleType = Literal["axle", "lift_axle"]
ReviewStatus = Literal["unreviewed", "ok", "not_ok", "bad_data"]
LabelState = Literal["none", "prelabel_available", "prelabeled", "edited"]
# "incorrect": the ground truth is marked incorrect (by the prelabeler or a person)
GtState = Literal["missing", "invalid", "count_mismatch", "gap_mismatch", "match", "incorrect"]
GtMarkBy = Literal["prelabeler", "user"]


def _round4(value: float) -> float:
    return round(value, 4)


# Geometry in metres, finite, rounded to 0.1 mm by the labeler.
Metres = Annotated[float, Field(allow_inf_nan=False), AfterValidator(_round4)]
PositiveMetres = Annotated[float, Field(gt=0, allow_inf_nan=False), AfterValidator(_round4)]
# Prelabel values are kept exactly as the prelabeler wrote them (no rounding).
Finite = Annotated[float, Field(allow_inf_nan=False)]
PositiveFinite = Annotated[float, Field(gt=0, allow_inf_nan=False)]


def utc_now() -> datetime:
    return datetime.now(UTC)


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", json_schema_serialization_defaults_required=True)


def _check_depth(x_min: float | None, x_max: float | None) -> None:
    if x_min is not None and x_max is not None and not x_min < x_max:
        raise ValueError(f"x_min ({x_min}) must be smaller than x_max ({x_max})")


# --- shared ---------------------------------------------------------------------------------


class GroundTruth(Strict):
    """Weighing-station axle spacing, copied 1:1 from the database."""

    axle_space: str | None = Field(
        description="Verbatim weighing-station database value: ';'-separated centimetres, one "
        "value per axle on the ground. null if the database field is empty."
    )
    source: str | None = Field(
        default=None,
        description="Where the value comes from, e.g. 'DB.Table'.",
    )
    weighing_data_id: int | None = Field(
        default=None, description="Id of the database row, for traceability."
    )


class GtIncorrectClaim(Strict):
    """The prelabeler's statement that the ground truth is wrong."""

    reason: str = Field(default="", description="Short free text, shown in the labeler.")


class GtDependence(Strict):
    """Whether the proposed axles of each type were placed using `ground_truth.axle_space`."""

    axle: bool = Field(description="The regular axles were placed using the GT spacing.")
    lift_axle: bool = Field(description="The lift axles were placed using the GT spacing.")


class GtIncorrect(Strict):
    """The mark: the ground-truth axle spacing does not describe the vehicle."""

    by: GtMarkBy = Field(
        description="'prelabeler': taken over from the imported prelabel; 'user': set in the "
        "labeler."
    )
    reason: str = Field(default="", description="The prelabeler's reason, if any.")
    at: datetime = Field(
        description="When it was set (for the prelabeler: the prelabel's `created_at`)."
    )


# --- prelabel input (written by the prelabeler) ----------------------------------------------


class PrelabelPcd(Strict):
    file: str = Field(description="File name of the PCD the prelabel was computed on.")
    sha256: str | None = Field(default=None, description="SHA-256 of that PCD file, if known.")


class PrelabelTool(Strict):
    name: str = Field(description="Tool name, e.g. 'my-prelabeler'.")
    version: str | None = Field(default=None, description="Tool version, e.g. a git commit.")


class PrelabelAxle(Strict):
    type: AxleType
    y: Finite = Field(description="Wheel centre along the vehicle (m), = pcd x.")
    z: PositiveFinite = Field(description="Wheel centre height above ground (m), = pcd z.")
    radius: PositiveFinite = Field(description="Wheel radius (m).")
    x_min: Finite | None = Field(
        default=None, description="Lateral start of the wheel set (m), = -pcd y."
    )
    x_max: Finite | None = Field(
        default=None, description="Lateral end of the wheel set (m), = -pcd y."
    )
    score: Finite | None = Field(default=None, description="Tool-specific confidence score.")

    @model_validator(mode="after")
    def _depth(self) -> "PrelabelAxle":
        _check_depth(self.x_min, self.x_max)
        return self


class PrelabelDoc(Strict):
    """One prelabel file `<day>/<vehicle_id>.prelabel.json` (aggregate),
    `<day>/<vehicle_id>/frame_<n>.prelabel.json` (single frame) or
    `<day>/<vehicle_id>/selected_frames.prelabel.json` (the selected frames in one cloud, compared
    only), written by the prelabeler."""

    model_config = ConfigDict(title="AxelPrelabel")

    format: Literal["axel-prelabel"] = PRELABEL_FORMAT
    format_version: Literal[1] = FORMAT_VERSION
    vehicle_id: str
    frame_index: int | None = Field(
        default=None,
        ge=0,
        description="Index n of the single frame `<vehicle_id>/frame_<n>.pcd` the prelabel is for; "
        "null for the aggregate `<vehicle_id>.pcd` and for `<vehicle_id>/selected_frames.pcd`.",
    )
    pcd: PrelabelPcd
    tool: PrelabelTool
    created_at: datetime
    ground_truth: GroundTruth | None = Field(
        description="null if no weighing record was found for this vehicle."
    )
    ground_truth_incorrect: GtIncorrectClaim | None = Field(
        default=None,
        description="Set if the prelabeler is sure that `ground_truth.axle_space` does not "
        "describe the vehicle in the PCD (`ground_truth` itself stays verbatim); only with a "
        "`ground_truth`.",
    )
    depends_on_ground_truth: GtDependence | None = Field(
        default=None,
        description="Whether the proposed axles were placed using the GT spacing, per axle "
        "type; null if unknown (counts as dependent).",
    )
    axles: list[PrelabelAxle] = Field(description="Proposed axles, any order.")
    tool_meta: dict[str, Any] = Field(
        default_factory=dict, description="Free-form tool data (fit parameters, debug values)."
    )

    @model_validator(mode="after")
    def _claim_needs_gt(self) -> "PrelabelDoc":
        if self.ground_truth_incorrect is not None and self.ground_truth is None:
            raise ValueError("ground_truth_incorrect needs a ground_truth")
        return self


# --- label file (owned by the labeler) ---------------------------------------------------------


class PcdInfo(Strict):
    file: str = Field(
        description="Path of the labeled PCD relative to the PCD directory: "
        "`<day>/<vehicle_id>.pcd` for the aggregate, `<day>/<vehicle_id>/frame_<n>.pcd` for a "
        "single frame (`<day>` = `YYYY-MM-DD`, the recording day)."
    )
    sha256: str = Field(description="SHA-256 of the PCD file the labels refer to.")
    point_count: int = Field(ge=0)


class Frame(Strict):
    name: Literal["side_view"] = Field(
        default="side_view",
        description="x lateral (sensor side positive), y longitudinal (vehicle front positive), "
        "z up (ground at 0), metres. Relative to the PCD axes: x = -pcd y, y = pcd x, "
        "z = pcd z.",
    )
    transform: dict[str, Any] | None = Field(
        default=None,
        description="Verbatim copy of `<vehicle_id>.transform.json` written by the transform step, "
        "or null if there was none.",
    )


class SingleFrame(Strict):
    """Identifies a single frame of the aggregate `<vehicle_id>.pcd`."""

    frame_index: int = Field(ge=0, description="n of the PCD file `<vehicle_id>/frame_<n>.pcd`.")
    selected: bool = Field(
        description="True if the frame is one of the frames fused into the aggregate (it is then "
        "registered to the aggregate's coordinates)."
    )
    metadata: dict[str, Any] | None = Field(
        default=None,
        description="Verbatim copy of `<vehicle_id>/frame_<n>.json` next to the frame PCD, or null "
        "if there was none.",
    )


class PrelabelRef(Strict):
    imported_at: datetime
    file_sha256: str = Field(description="SHA-256 of the imported prelabel file.")
    document: dict[str, Any] = Field(
        description="Verbatim content of the imported prelabel file (axel-prelabel format)."
    )


class LabelAxle(Strict):
    """One axle = the visible sensor-side wheel set, a cylinder with its axis parallel to x."""

    type: AxleType = Field(description="'axle', or 'lift_axle' for a RAISED lift axle.")
    y: Metres = Field(description="Wheel centre along the vehicle (m).")
    z: PositiveMetres = Field(description="Wheel centre height above ground (m).")
    radius: PositiveMetres = Field(description="Wheel radius (m).")
    x_min: Metres = Field(description="Lateral start of the visible wheel set (m).")
    x_max: Metres = Field(description="Lateral end of the visible wheel set (m).")
    prelabel_index: int | None = Field(
        default=None,
        ge=0,
        description="Index into prelabel.document.axles this axle was derived from; "
        "null if added manually.",
    )
    uncertain_axle: bool = Field(
        default=False,
        description="The labeler is not sure that this is an axle at all (a spare wheel, noise, "
        "a part of the body?).",
    )
    uncertain_lift: bool = Field(
        default=False,
        description="The labeler is not sure whether this is a raised lift axle or not (whatever "
        "`type` says).",
    )

    @model_validator(mode="after")
    def _depth(self) -> "LabelAxle":
        _check_depth(self.x_min, self.x_max)
        return self


def sort_axles(axles: list[LabelAxle]) -> list[LabelAxle]:
    """Front to back = descending y."""
    return sorted(axles, key=lambda a: -a.y)


class Review(Strict):
    status: ReviewStatus = "unreviewed"
    comment: str = ""
    reviewed_at: datetime | None = None


class LabelDoc(Strict):
    """One label file `<day>/<vehicle_id>.axles.json` (aggregate) or
    `<day>/<vehicle_id>/frame_<n>.axles.json` (single frame)."""

    model_config = ConfigDict(title="AxelLabels")

    format: Literal["axel-labels"] = LABEL_FORMAT
    format_version: Literal[1] = FORMAT_VERSION
    vehicle_id: str
    single_frame: SingleFrame | None = Field(
        default=None,
        description="Set if the labels are for a single frame of the vehicle; null for the "
        "aggregate.",
    )
    pcd: PcdInfo
    frame: Frame = Field(default_factory=Frame)
    ground_truth: GroundTruth | None = Field(
        default=None, description="Copied verbatim from the imported prelabel; null if unknown."
    )
    ground_truth_incorrect: GtIncorrect | None = Field(
        default=None,
        description="Set if the ground truth is marked incorrect; aggregates only (it applies "
        "to the vehicle's single frames too), always null for a single frame.",
    )
    prelabel: PrelabelRef | None = Field(
        default=None, description="Unchanged reference copy of the imported prelabel."
    )
    axles: list[LabelAxle] = Field(
        default_factory=list, description="Ordered front to back (descending y)."
    )
    review: Review = Field(default_factory=Review)
    uncertain_checked_at: datetime | None = Field(
        default=None,
        description="When a person last gave a review with the axles in view, and so checked "
        "them for uncertain axles (`uncertain_axle`, `uncertain_lift`); null if nobody did.",
    )
    created_at: datetime
    updated_at: datetime
    labeler_version: str

    @model_validator(mode="after")
    def _order(self) -> "LabelDoc":
        self.axles = sort_axles(self.axles)
        if self.single_frame is not None and self.ground_truth_incorrect is not None:
            raise ValueError("ground_truth_incorrect is set on the aggregate, not a single frame")
        return self


# --- API payloads (not file formats) --------------------------------------------------------


class ReviewEdit(Strict):
    status: ReviewStatus
    comment: str = ""


class LabelEdit(Strict):
    axles: list[LabelAxle]
    review: ReviewEdit
    ground_truth_incorrect: bool | None = Field(
        default=None,
        description="Aggregates only. true: mark the ground truth incorrect; false: remove the "
        "mark; null: keep it.",
    )
    uncertain_checked: bool | None = Field(
        default=None,
        description="true: the axles were checked for uncertain axles (sets "
        "`uncertain_checked_at` unless it is set); false: remove the stamp; null: keep it.",
    )


class VehicleSummary(BaseModel):
    """List entry of the aggregate `id`, or (frame_index set) of one of its single frames."""

    id: str = Field(description="`<day>/<vehicle_id>`")
    day: str
    frame_index: int | None = None
    selected: bool | None = None
    has_pcd: bool
    has_prelabel: bool
    axle_count: int = 0
    lift_axle_count: int = 0
    # axles marked `uncertain_axle` / `uncertain_lift` (label files only)
    uncertain_axle_count: int = 0
    uncertain_lift_count: int = 0
    # the label file has an `uncertain_checked_at`
    uncertain_checked: bool = False
    label_state: LabelState = "none"
    prelabel_updated: bool = False
    review_status: ReviewStatus = "unreviewed"
    gt_state: GtState = "missing"
    stale: bool | None = None
    updated_at: datetime | None = None
    error: str | None = None
    frames_labeled: int = 0
    frames_reviewed: int = 0
    # single frames only: number of points in the frame's PCD (from its header)
    point_count: int | None = None
    # `vehicle_class` of `<id>.transform.json`, verbatim (None if unknown)
    vehicle_class: str | None = None
    # from `<id>.transform.json` as well, verbatim (None if unknown): the weight (kg) and the
    # speed (km/h) measured by the weighing station, and the source of the record
    total_weight: float | None = None
    speed: float | None = None
    data_source_identifier: str | None = None
    # the vehicle's GT mark (a frame has its aggregate's), and the reason given with it
    gt_incorrect: GtMarkBy | None = None
    gt_incorrect_reason: str = ""
    # the prelabel in use (imported, else the one to import) placed axles using the GT spacing
    prelabel_depends_on_gt: bool = False
    # `ground_truth.axle_space`, verbatim
    gt_axle_space: str | None = None
    review_comment: str = ""
    reviewed_at: datetime | None = None


class BulkEdit(Strict):
    """Changes for several vehicles (aggregates), applied in this order: comment, review status,
    GT mark (so the mark's Not-OK rule sees the new status)."""

    ids: list[str] = Field(min_length=1, description="Vehicle keys `<day>/<vehicle_id>`.")
    comment_remove: str | None = Field(
        default=None,
        min_length=1,
        description="Remove this text from the comment (any case), with the `; ` next to it.",
    )
    comment_set: str | None = Field(default=None, description="Replace the comment.")
    review_status: ReviewStatus | None = None
    ground_truth_incorrect: bool | None = Field(
        default=None, description="true: mark the ground truth incorrect; false: remove the mark."
    )

    @model_validator(mode="after")
    def _ops(self) -> "BulkEdit":
        if self.comment_remove is not None and self.comment_set is not None:
            raise ValueError("comment_remove and comment_set exclude each other")
        ops = (self.comment_remove, self.comment_set, self.review_status)
        if all(o is None for o in ops) and self.ground_truth_incorrect is None:
            raise ValueError("nothing to change")
        return self


class BulkFailure(BaseModel):
    id: str
    error: str


class BulkResult(BaseModel):
    changed: int = 0
    unchanged: int = 0
    failed: list[BulkFailure] = Field(default_factory=list)
    summaries: list[VehicleSummary] = Field(
        default_factory=list, description="The vehicles that changed."
    )


# --- export manifest ----------------------------------------------------------------------------


class ExportFilter(Strict):
    review_status: list[ReviewStatus] = Field(
        default_factory=lambda: ["ok"],
        min_length=1,
        description="The review statuses of the exported label files.",
    )


class ExportRoots(Strict):
    pcd: str = Field(description="Directory of the PCD files (host path).")
    export: str = Field(description="This export folder (host path).")


class ExportItem(Strict):
    vehicle_id: str
    frame_index: int | None = Field(
        default=None,
        description="`single_frame.frame_index` of the label file; null for the aggregate.",
    )
    selected: bool | None = Field(
        default=None,
        description="`single_frame.selected` of the label file; null for the aggregate.",
    )
    day: str = Field(description="The recording day `YYYY-MM-DD` (the PCD's day folder).")
    pcd: str = Field(description="Absolute (host) path of the PCD file.")
    labels: str = Field(description="Absolute (host) path of the exported label JSON copy.")
    review_status: ReviewStatus = Field(description="`review.status` of the label file.")
    axle_count: int
    lift_axle_count: int
    reviewed_at: datetime | None


class ExportSkipped(Strict):
    vehicle_id: str
    day: str
    frame_index: int | None = None
    reason: Literal["stale_pcd", "missing_pcd", "invalid"]


class ExportManifest(Strict):
    """`manifest.json` of one export folder."""

    model_config = ConfigDict(title="AxelLabelsExport")

    format: Literal["axel-labels-export"] = EXPORT_FORMAT
    format_version: Literal[2] = EXPORT_FORMAT_VERSION
    created_at: datetime
    labeler_version: str
    filter: ExportFilter
    roots: ExportRoots
    count: int
    items: list[ExportItem]
    skipped: list[ExportSkipped]


# --- import of an export folder (API payloads, not file formats) -------------------------------

ImportSkipReason = Literal[
    "day_unknown", "missing_pcd", "pcd_changed", "already_labeled", "invalid"
]


class ExportInfo(BaseModel):
    """An export folder in the export directory, from its manifest."""

    name: str
    created_at: str | None
    format_version: int
    review_status: list[str]
    count: int
    days: list[str] = Field(description="The days of the items (sorted, without unknown).")


class ImportSkipped(BaseModel):
    vehicle_id: str
    day: str | None = None
    frame_index: int | None = None
    reason: ImportSkipReason


class ImportReport(BaseModel):
    labels: int = Field(default=0, description="Label files taken over (identical PCD).")
    reviews: int = Field(
        default=0,
        description="Bad-data reviews and ground-truth marks taken over (PCD changed).",
    )
    skipped: list[ImportSkipped] = Field(default_factory=list)


JSON_SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema"

SCHEMA_FILES: dict[str, type[BaseModel]] = {
    "axel-labels.v1.schema.json": LabelDoc,
    "axel-prelabel.v1.schema.json": PrelabelDoc,
    "axel-labels-export.v2.schema.json": ExportManifest,
}


def json_schemas() -> dict[str, dict[str, Any]]:
    """Generated JSON Schemas, keyed by file name."""
    out = {}
    for name, model in SCHEMA_FILES.items():
        schema = model.model_json_schema(mode="serialization")
        out[name] = {"$schema": JSON_SCHEMA_DIALECT, "$id": name, **schema}
    # The verbatim prelabel copy is described by the prelabel schema file.
    document = out["axel-labels.v1.schema.json"]["$defs"]["PrelabelRef"]["properties"]["document"]
    document["$ref"] = "axel-prelabel.v1.schema.json"
    return out
