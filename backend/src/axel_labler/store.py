"""Label documents on disk and the in-memory index of vehicle summaries.

Directory layout (each may be a CIFS share); every root holds one folder per recording day
`<day>` = `YYYY-MM-DD` (files elsewhere are ignored):
    pcd_dir/<day>/       <id>.pcd (+ optional <id>.transform.json)             read-only
                         <id>/frame_<n>.pcd (+ optional frame_<n>.json)        read-only
                         <id>/transform.json, <id>/vehicle.json (optional)     read-only
                         <id>/selected_frames.pcd (optional)                   read-only
    prelabel_dir/<day>/  <id>.prelabel.json, <id>/frame_<n>.prelabel.json      read-only
                         <id>/selected_frames.prelabel.json (optional, compared only)
                         <id>.vehicle-class.json (optional class proposal, read live)
    labels_dir/<day>/    <id>.axles.json, <id>/frame_<n>.axles.json            written by us

A vehicle is keyed `<day>/<id>` (`<id>` = `vehicle_id`, the PCD file stem), so `_rel` gives its
paths below each root. An item is the aggregate `<id>.pcd` (frame None) or one of its single frames
(frame n). Single frames are only listed per vehicle (`frames`); `rescan` does not scan the PCD
subfolders.
"""

import contextlib
import json
import logging
import os
import re
import threading
import time
from collections.abc import Callable, Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime
from functools import partial
from pathlib import Path
from typing import Any, Literal

import numpy as np
from pydantic import ValidationError

from axel_labler import __version__
from axel_labler.autodepth import DepthFit, fit_depth
from axel_labler.config import Config
from axel_labler.fsio import (
    atomic_write_bytes,
    cleanup_tmp,
    is_tmp,
    sha256_bytes,
    sha256_file,
)
from axel_labler.gt import apply_gt_mark, compare, depends_on_gt, prelabel_depends_on_gt
from axel_labler.model import (
    VEHICLE_CLASSES,
    BulkEdit,
    BulkFailure,
    BulkResult,
    Frame,
    GroundTruth,
    GtIncorrect,
    ImportSkipReason,
    LabelAxle,
    LabelDoc,
    LabelEdit,
    PcdInfo,
    PrelabelAxle,
    PrelabelDoc,
    PrelabelRef,
    Review,
    ReviewStatus,
    SingleFrame,
    VehicleClassDoc,
    VehicleClassEdit,
    VehicleClassReview,
    VehicleSummary,
    sort_axles,
    utc_now,
)
from axel_labler.pcd import load_frame_points, load_points, parse_points, read_point_count

ID_RE = re.compile(r"^[A-Za-z0-9_-][A-Za-z0-9._-]*$")
DAY_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
KEY_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}/[A-Za-z0-9_-][A-Za-z0-9._-]*$")
FRAME_RE = re.compile(r"^frame_(0|[1-9][0-9]*)$")
PCD_SUFFIX = ".pcd"
RAW_PCD_SUFFIX = "_raw.pcd"
LABEL_SUFFIX = ".axles.json"
PRELABEL_SUFFIX = ".prelabel.json"
# a proposal for the vehicle class, next to the prelabels; read live, never imported
CLASS_SUFFIX = ".vehicle-class.json"
TRANSFORM_SUFFIX = ".transform.json"
FRAME_META_SUFFIX = ".json"
FRAMES_TRANSFORM = "transform.json"
VEHICLE_META = "vehicle.json"
# the selected frames in one cloud (per-point frame_index), and the prelabel computed on it
SELECTED_FRAMES = "selected_frames"
SELECTED_FRAMES_PCD = f"{SELECTED_FRAMES}{PCD_SUFFIX}"
EPS_M = 0.001  # geometry closer than 1 mm counts as unchanged
FALLBACK_DEPTH_M = 0.3
# small files on a CIFS share: latency-bound, parallel reads (and stats, listings) are ~15x faster
READ_THREADS = 16
PROGRESS_EVERY = 1000  # log progress while reading uncached files and importing prelabels
# the index cache is written at most this often, and at the end of every long task
CACHE_SAVE_S = 30
# the prelabel import reads a chunk in parallel, then writes it under the lock
IMPORT_CHUNK = 4 * READ_THREADS
ETA_MIN_S = 3  # a step's time left is told once it has run this long
IMPORT_STEP = "importing prelabels"
BULK_STEP = "editing vehicles"
# versions of the cached file infos: a cached info of another version is read again
LABEL_INFO_VERSION = 4
PRELABEL_INFO_VERSION = 3
TRANSFORM_INFO_VERSION = 1
CLASS_INFO_VERSION = 1
VEHICLES_STEP = "building the vehicle list"

Key = tuple[str, int | None]
"""(vehicle key `<day>/<id>`, frame index); frame None = the aggregate."""


class StoreError(Exception):
    status = 400


class NotFoundError(StoreError):
    status = 404


class ConflictError(StoreError):
    status = 409


class InvalidError(StoreError):
    status = 422


def folder_day(path: str | Path) -> str | None:
    """The day `YYYY-MM-DD` a folder is named after, None if it is not."""
    name = os.path.basename(str(path).rstrip("/"))
    return name if DAY_RE.match(name) else None


def split_key(key: str) -> tuple[str, str]:
    """`<day>/<id>` -> (day, id)."""
    day, _, vid = key.partition("/")
    return day, vid


def make_key(day: str, vid: str) -> str:
    """The key of vehicle `vid` of `day`; NotFoundError if either is malformed."""
    if not DAY_RE.match(day) or not ID_RE.match(vid):
        raise NotFoundError(f"invalid vehicle {day}/{vid}")
    return f"{day}/{vid}"


@dataclass
class _Import:
    """One item of `Store.import_all`: the doc to write, or why there is none."""

    key: Key
    doc: LabelDoc | None = None
    # ETag of the label file when it was read (None: there was none)
    seen: str | None = None
    stale: bool = False
    error: str | None = None
    written: bool = False
    # the doc replaces a label file whose prelabel file changed (`replaceable`)
    replaced: bool = False
    st: os.stat_result | None = None

    def failure(self) -> dict[str, Any]:
        return {"id": self.key[0], "frame_index": self.key[1], "error": self.error}


@dataclass
class OpenResult:
    doc: LabelDoc
    stale: bool
    prelabel_updated: bool
    warnings: list[str] = field(default_factory=list)
    # False: a single frame's doc that is not written yet (written on its first save)
    exists: bool = True
    # the axles are those of a label file (False: there is none, or `open(write=False)` imported
    # the prelabel in memory only)
    on_disk: bool = True


@dataclass
class Activity:
    """A long task (rescan, import, export) in progress, reported by `Store.health`."""

    task: str
    # all steps of the task, known when it starts; steps with nothing to do are passed over
    steps: list[str] = field(default_factory=list)
    step: str = ""
    done: int = 0
    total: int = 0
    started: float = field(default_factory=time.monotonic)
    step_started: float = field(default_factory=time.monotonic)

    def step_to(self, step: str, total: int = 0) -> None:
        self.step, self.done, self.total = step, 0, total
        self.step_started = time.monotonic()

    def eta_s(self) -> float | None:
        """Seconds left in the step at its average speed so far; None while the step has no count
        or has run less than `ETA_MIN_S`."""
        elapsed = time.monotonic() - self.step_started
        if self.total <= 0 or self.done <= 0 or elapsed < ETA_MIN_S:
            return None
        return round(elapsed * max(self.total - self.done, 0) / self.done, 1)

    def left(self) -> str:
        """`, ~40 s left`, `, ~12 min left` for the logs (empty while unknown)."""
        eta = self.eta_s()
        if eta is None:
            return ""
        return f", ~{eta:.0f} s left" if eta < 60 else f", ~{eta / 60:.0f} min left"

    def as_dict(self) -> dict[str, Any]:
        seconds = round(time.monotonic() - self.started, 1)
        return {
            "task": self.task,
            "step": self.step,
            "done": self.done,
            "total": self.total,
            "seconds": seconds,
            "steps": self.steps,
            "step_index": self.steps.index(self.step) if self.step in self.steps else None,
            "eta_s": self.eta_s(),
        }


# ETag of a single frame's doc that has no label file yet; saving with it creates the file
NEW_ETAG = "new"

log = logging.getLogger(__name__)


def etag(doc: LabelDoc) -> str:
    return doc.updated_at.isoformat()


def _normalize_etag(value: str) -> str:
    value = value.strip()
    if value.startswith("W/"):
        value = value[2:]
    return value.strip('"')


def _dump_axles(axles: list[LabelAxle]) -> list[dict[str, Any]]:
    return [a.model_dump(mode="json") for a in axles]


def _rel(key: Key, suffix: str) -> str:
    """Item file relative to its root directory: `<id><suffix>` or `<id>/frame_<n><suffix>`."""
    vid, frame = key
    return f"{vid}{suffix}" if frame is None else f"{vid}/frame_{frame}{suffix}"


def _describe(key: Key) -> str:
    vid, frame = key
    return f"vehicle {vid}" if frame is None else f"frame {frame} of vehicle {vid}"


def _sort_key(key: Key) -> tuple[str, bool, int]:
    return key[0], key[1] is not None, key[1] or 0


def unchanged_from_prelabel(doc: LabelDoc) -> bool:
    """True if the axles equal the imported prelabel axles (depth only if the prelabel had it) and
    none is marked uncertain."""
    if doc.prelabel is None or any(a.uncertain_axle or a.uncertain_lift for a in doc.axles):
        return False
    pre = doc.prelabel.document.get("axles", [])
    if len(pre) != len(doc.axles):
        return False
    used: set[int] = set()
    for a in doc.axles:
        i = a.prelabel_index
        if i is None or i in used or i >= len(pre):
            return False
        used.add(i)
        p = pre[i]
        if p.get("type") != a.type:
            return False
        pairs = [(a.y, p.get("y")), (a.z, p.get("z")), (a.radius, p.get("radius"))]
        pairs += [(a.x_min, p.get("x_min")), (a.x_max, p.get("x_max"))]
        for ours, theirs in pairs:
            if theirs is not None and abs(ours - theirs) > EPS_M:
                return False
    return True


def awaits_prelabel(doc: LabelDoc) -> bool:
    """Nothing in the doc yet: opening it imports its prelabel."""
    return doc.prelabel is None and not doc.axles and doc.review.status == "unreviewed"


def untouched(doc: LabelDoc) -> bool:
    """Nothing was done by hand: unreviewed, no comment, no GT mark of a person, no axles or the
    prelabel's unchanged."""
    review = doc.review
    if review.status != "unreviewed" or review.comment or user_marked(doc):
        return False
    return not doc.axles or unchanged_from_prelabel(doc)


def replaceable(doc: LabelDoc) -> bool:
    """Nothing was done by hand since the prelabel import (no review, comment, person's GT mark,
    edit, uncertain mark or check, no selected-frames prelabel chosen): a changed prelabel file
    may replace the label file."""
    return (
        untouched(doc)
        and unchanged_from_prelabel(doc)
        and doc.uncertain_checked_at is None
        and not from_selected_frames(doc)
    )


def user_marked(doc: LabelDoc) -> bool:
    """A person marked the ground truth incorrect."""
    mark = doc.ground_truth_incorrect
    return mark is not None and mark.by == "user"


def axle_space(gt: GroundTruth | None) -> str | None:
    return gt.axle_space if gt else None


def remove_text(comment: str, text: str) -> str:
    """`comment` without `text` (any case) and the `; ` next to it; unchanged if it is not in it."""
    pattern = re.compile(re.escape(text), re.IGNORECASE)
    if not text or not pattern.search(comment):
        return comment
    parts = (p.strip() for p in pattern.sub("", comment).split(";"))
    return "; ".join(p for p in parts if p)


class _FileCache:
    """Derived per-file info keyed by (size, mtime_ns), persisted on local disk.

    Avoids re-reading every file over SMB after a restart. Entries that were never written (a
    crash) only cost reading those files again.
    """

    def __init__(self, path: Path | None):
        self.path = path
        self.data: dict[str, dict[str, Any]] = {}
        self.dirty = False
        self.saved_at = float("-inf")
        if path and path.exists():
            try:
                self.data = json.loads(path.read_text())
            except (OSError, ValueError):
                self.data = {}

    def get(self, key: str, st: os.stat_result) -> dict[str, Any] | None:
        e = self.data.get(key)
        if e and e["size"] == st.st_size and e["mtime_ns"] == st.st_mtime_ns:
            return e["info"]
        return None

    def put(self, key: str, st: os.stat_result, info: dict[str, Any]) -> None:
        self.data[key] = {"size": st.st_size, "mtime_ns": st.st_mtime_ns, "info": info}
        self.dirty = True

    def prune(self, keep: set[str]) -> None:
        for key in set(self.data) - keep:
            del self.data[key]
            self.dirty = True

    def save(self, force: bool = False) -> None:
        """Write the cache if it changed; at most every `CACHE_SAVE_S` unless `force`.

        Compact JSON: the C encoder is several times faster than an indented dump, and a large
        share makes a cache of many MB.
        """
        if not self.path or not self.dirty:
            return
        if not force and time.monotonic() - self.saved_at < CACHE_SAVE_S:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write_bytes(self.path, json.dumps(self.data, separators=(",", ":")).encode())
        self.dirty = False
        self.saved_at = time.monotonic()


def _entries(directory: Path | None) -> list[os.DirEntry]:
    if directory is None:
        return []
    try:
        return list(os.scandir(directory))
    except OSError:
        return []


def _pick(entries: list[os.DirEntry], suffix: str) -> dict[str, os.DirEntry]:
    """id -> entry for regular files `<id><suffix>` of a directory listing (temp files and invalid
    ids skipped)."""
    out = {}
    for e in entries:
        name = e.name
        if not name.endswith(suffix) or is_tmp(name) or name.endswith(RAW_PCD_SUFFIX):
            continue
        vid = name[: -len(suffix)]
        if ID_RE.match(vid) and e.is_file():
            out[vid] = e
    return out


def _subdirs(directory: Path | None) -> list[os.DirEntry]:
    """Subdirectories named like a vehicle id."""
    return [e for e in _entries(directory) if ID_RE.match(e.name) and e.is_dir()]


def _day_dirs(root: Path | None) -> list[os.DirEntry]:
    """Subdirectories named like a day `YYYY-MM-DD`, in order."""
    dirs = [e for e in _entries(root) if DAY_RE.match(e.name) and e.is_dir()]
    return sorted(dirs, key=lambda e: e.name)


def _scan_frame_files(directory: Path | None, suffix: str) -> dict[int, os.DirEntry]:
    """n -> entry for regular files `frame_<n><suffix>` (n without leading zeros)."""
    out = {}
    for e in _entries(directory):
        if not e.name.endswith(suffix) or is_tmp(e.name):
            continue
        m = FRAME_RE.match(e.name[: -len(suffix)])
        if m and e.is_file():
            out[int(m.group(1))] = e
    return out


def _scan_frames(
    subdirs: list[os.DirEntry], suffix: str, act: Activity | None = None
) -> dict[Key, os.DirEntry]:
    """(id, n) -> entry for files `<id>/frame_<n><suffix>` in the vehicle folders `subdirs`.

    The subfolders are listed in parallel (one round trip to the share each); `act` counts them.
    """
    act = act or Activity("")
    act.total += len(subdirs)
    listed = []
    with ThreadPoolExecutor(max_workers=READ_THREADS) as pool:
        for files in pool.map(lambda d: _scan_frame_files(Path(d.path), suffix), subdirs):
            listed.append(files)
            act.done += 1
    out = {}
    for d, files in zip(subdirs, listed, strict=True):
        for n, e in files.items():
            out[(d.name, n)] = e
    return out


def _scan_items(
    directory: Path | None,
    suffix: str,
    act: Activity | None = None,
    also: dict[str, dict[str, os.DirEntry]] | None = None,
) -> dict[Key, os.DirEntry]:
    """Aggregate files `<id><suffix>` and frame files `<id>/frame_<n><suffix>`. `also`: suffix ->
    dict to fill with the aggregate files `<id><suffix>` of the same listing."""
    entries = _entries(directory)  # one listing for the files and the vehicle folders
    for extra, found in (also or {}).items():
        found |= _pick(entries, extra)
    out: dict[Key, os.DirEntry] = {(vid, None): e for vid, e in _pick(entries, suffix).items()}
    subdirs = [e for e in entries if ID_RE.match(e.name) and e.is_dir()]
    return out | _scan_frames(subdirs, suffix, act)


def _scan_days(
    root: Path | None,
    suffix: str,
    act: Activity | None = None,
    also: dict[str, dict[str, os.DirEntry]] | None = None,
) -> dict[Key, os.DirEntry]:
    """`_scan_items` of every day folder of `root`, keyed `<day>/<id>` (also those of `also`);
    `act` counts the vehicle folders listed."""
    out: dict[Key, os.DirEntry] = {}
    for d in _day_dirs(root):
        found: dict[str, dict[str, os.DirEntry]] = {extra: {} for extra in also or {}}
        for (vid, frame), e in _scan_items(Path(d.path), suffix, act, found).items():
            out[(f"{d.name}/{vid}", frame)] = e
        for extra, picked in found.items():
            assert also is not None
            also[extra] |= {f"{d.name}/{vid}": e for vid, e in picked.items()}
    return out


def _stat(entry: os.DirEntry) -> os.stat_result | None:
    try:
        return entry.stat()
    except OSError:
        return None


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        value = json.loads(path.read_bytes())
    except (OSError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def from_selected_frames(doc: LabelDoc) -> bool:
    """The aggregate's imported prelabel is the one of `<id>/selected_frames.pcd` (told by the
    stored document's `pcd.file`), not `<id>.prelabel.json`."""
    if doc.single_frame is not None or doc.prelabel is None:
        return False
    return (doc.prelabel.document.get("pcd") or {}).get("file") == SELECTED_FRAMES_PCD


def _label_info(doc: LabelDoc) -> dict[str, Any]:
    mark = doc.ground_truth_incorrect
    review = doc.review
    cls = doc.vehicle_class_review
    return {
        "v": LABEL_INFO_VERSION,
        "valid": True,
        "axles": [[a.type, a.y] for a in doc.axles],
        "uncertain": [
            sum(1 for a in doc.axles if a.uncertain_axle),
            sum(1 for a in doc.axles if a.uncertain_lift),
        ],
        "checked": doc.uncertain_checked_at is not None,
        "gt": doc.ground_truth.axle_space if doc.ground_truth else None,
        "gt_incorrect": [mark.by, mark.reason] if mark else None,
        # the class decision: class, by, reason, and the class of the proposal it was made on
        "class_review": (
            [cls.vehicle_class, cls.by, cls.reason, proposal_class(cls)] if cls else None
        ),
        "depends": prelabel_depends_on_gt(doc.prelabel.document if doc.prelabel else None),
        "unchanged": unchanged_from_prelabel(doc),
        "prelabel_sha": doc.prelabel.file_sha256 if doc.prelabel else None,
        "prelabel_selected": from_selected_frames(doc),
        "review": review.status,
        "comment": review.comment,
        "reviewed_at": review.reviewed_at.isoformat() if review.reviewed_at else None,
        "updated_at": doc.updated_at.isoformat(),
    }


def proposal_class(review: VehicleClassReview) -> str | None:
    """The class of the proposal a class decision was made on (None: there was none)."""
    value = (review.proposal or {}).get("vehicle_class")
    return value if isinstance(value, str) else None


def proposal_open(proposal: str | None, db_class: str | None, review: list[Any] | None) -> bool:
    """The proposal (its class) differs from the class in effect and nobody decided on it yet;
    `review`: the `class_review` of the label info."""
    if proposal is None:
        return False
    if review is None:
        return proposal != db_class
    return proposal != review[0] and proposal != review[3]


def _read_class_doc(raw: bytes, vid: str) -> VehicleClassDoc:
    try:
        cdoc = VehicleClassDoc.model_validate_json(raw)
    except ValidationError as exc:
        raise InvalidError(f"vehicle-class proposal invalid: {_short(exc)}") from exc
    if cdoc.vehicle_id != vid:
        raise InvalidError(
            f"vehicle-class proposal vehicle_id {cdoc.vehicle_id!r} does not match file name "
            f"{vid!r}"
        )
    return cdoc


def _read_prelabel(raw: bytes, key: Key) -> PrelabelDoc:
    vid, frame = split_key(key[0])[1], key[1]
    try:
        pdoc = PrelabelDoc.model_validate_json(raw)
    except ValidationError as exc:
        raise InvalidError(f"prelabel file invalid: {_short(exc)}") from exc
    if pdoc.vehicle_id != vid:
        raise InvalidError(
            f"prelabel vehicle_id {pdoc.vehicle_id!r} does not match file name {vid!r}"
        )
    if pdoc.frame_index != frame:
        raise InvalidError(
            f"prelabel frame_index {pdoc.frame_index!r} does not match file name ({frame!r})"
        )
    return pdoc


def _error_text(exc: Exception) -> str:
    """The message of a StoreError; other errors with their type."""
    return str(exc) if isinstance(exc, StoreError) else f"{type(exc).__name__}: {exc}"


def _short(exc: Exception, limit: int = 400) -> str:
    text = str(exc).replace("\n", " ")
    return text if len(text) <= limit else text[:limit] + "…"


class Store:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.lock = threading.RLock()
        cache_path = cfg.cache_dir / "index-cache.json" if cfg.cache_dir else None
        self._cache = _FileCache(cache_path)
        # point counts of frame PCDs (`frames()` reads PCD subfolders, which rescans never prune)
        points_path = cfg.cache_dir / "frame-points-cache.json" if cfg.cache_dir else None
        self._points_cache = _FileCache(points_path)
        self._pcd_ids: set[str] = set()
        self._labels: dict[Key, dict[str, Any]] = {}
        self._prelabels: dict[Key, dict[str, Any]] = {}
        self._transforms: dict[str, dict[str, Any]] = {}  # vid -> info of <id>.transform.json
        self._classes: dict[str, dict[str, Any]] = {}  # vid -> info of <id>.vehicle-class.json
        self._frame_labels: dict[str, set[int]] = {}  # vid -> frames with a label file
        self._stale: dict[Key, bool] = {}
        self._summaries: dict[str, VehicleSummary] = {}
        self._days: list[str] = []  # the day folders of pcd_dir
        # long tasks per thread, read by `health()` without the lock (it answers during a scan)
        self._tasks: dict[int, Activity] = {}
        self.last_rescan_s: float | None = None
        # set when the startup of `start_background` is done (also when it failed)
        self.ready = threading.Event()

    # --- long tasks -------------------------------------------------------------------------

    @contextlib.contextmanager
    def task(self, name: str, steps: Iterable[str] = ()) -> Iterator[Activity]:
        """Report a long task in `health()`; `steps`: all its steps, in order. Nested (the rescan
        of an import): the outer one. When it ends, the caches are written."""
        tid = threading.get_ident()
        outer = self._tasks.get(tid)
        if outer is not None:
            yield outer
            return
        act = self._tasks[tid] = Activity(name, list(steps))
        try:
            yield act
        finally:
            del self._tasks[tid]
            self.flush()

    def flush(self, timeout: float = -1) -> None:
        """Write the caches if they changed (between long tasks they are written at most every
        `CACHE_SAVE_S`). `timeout`: give up if the index is not free by then."""
        if not self.lock.acquire(timeout=timeout):
            log.warning("caches not written: the index is busy")
            return
        try:
            self._cache.save(force=True)
            self._points_cache.save(force=True)
        except OSError as exc:
            log.warning("caches not written: %s", exc)
        finally:
            self.lock.release()

    def _activity(self) -> Activity | None:
        """The task of the calling thread, if it runs one."""
        return self._tasks.get(threading.get_ident())

    def activity(self) -> Activity | None:
        """The longest-running task."""
        return min(list(self._tasks.values()), key=lambda a: a.started, default=None)

    # --- setup / paths ----------------------------------------------------------------------

    def startup(self) -> None:
        steps = ["cleaning temp files", *self.rescan_steps()]
        with self.lock, self.task("startup", steps) as act:
            log.info(
                "startup: %d cached file infos; cleaning temp files in %s",
                len(self._cache.data),
                self.cfg.labels_dir,
            )
            act.step_to("cleaning temp files")
            self.cfg.labels_dir.mkdir(parents=True, exist_ok=True)
            for day in _day_dirs(self.cfg.labels_dir):
                cleanup_tmp(Path(day.path))
                for d in _subdirs(Path(day.path)):
                    cleanup_tmp(Path(d.path))
            self.rescan()

    def start_background(self) -> None:
        """Run `startup` in a thread, so the API answers (and `health` reports the progress) while
        the index is built. Returns once the thread holds the lock: every request that needs the
        index waits for it."""
        holding = threading.Event()

        def run() -> None:
            t0 = time.monotonic()
            try:
                with self.lock:
                    holding.set()
                    self.startup()
                log.info(
                    "ready: %d vehicles in %.1f s", len(self._summaries), time.monotonic() - t0
                )
            except Exception:
                log.exception("startup failed; the API serves what it has (Rescan to retry)")
            finally:
                holding.set()
                self.ready.set()

        threading.Thread(target=run, name="startup", daemon=True).start()
        holding.wait()

    def check_key(self, vid: str, frame: int | None = None) -> str:
        """`vid` must be a vehicle key `<day>/<id>`."""
        if not KEY_RE.match(vid):
            raise NotFoundError(f"invalid vehicle {vid!r}")
        if frame is not None and frame < 0:
            raise NotFoundError(f"invalid frame index {frame!r}")
        return vid

    def pcd_path(self, vid: str, frame: int | None = None) -> Path:
        return self.cfg.pcd_dir / _rel((vid, frame), PCD_SUFFIX)

    def transform_path(self, vid: str, frame: int | None = None) -> Path:
        if frame is None:
            return self.cfg.pcd_dir / f"{vid}{TRANSFORM_SUFFIX}"
        return self.cfg.pcd_dir / vid / FRAMES_TRANSFORM

    def selected_frames_path(self, vid: str) -> Path:
        return self.cfg.pcd_dir / vid / SELECTED_FRAMES_PCD

    def selected_prelabel_path(self, vid: str) -> Path | None:
        if self.cfg.prelabel_dir is None:
            return None
        return self.cfg.prelabel_dir / vid / f"{SELECTED_FRAMES}{PRELABEL_SUFFIX}"

    def frame_meta_path(self, vid: str, frame: int) -> Path:
        return self.cfg.pcd_dir / _rel((vid, frame), FRAME_META_SUFFIX)

    def label_path(self, vid: str, frame: int | None = None) -> Path:
        return self.cfg.labels_dir / _rel((vid, frame), LABEL_SUFFIX)

    def prelabel_path(self, vid: str, frame: int | None = None) -> Path | None:
        if self.cfg.prelabel_dir is None:
            return None
        return self.cfg.prelabel_dir / _rel((vid, frame), PRELABEL_SUFFIX)

    def class_path(self, vid: str) -> Path | None:
        if self.cfg.prelabel_dir is None:
            return None
        return self.cfg.prelabel_dir / f"{vid}{CLASS_SUFFIX}"

    def health(self) -> dict[str, Any]:
        cfg = self.cfg

        def writable(d: Path | None) -> bool | None:
            return None if d is None else d.is_dir() and os.access(d, os.W_OK)

        pcd_ok = cfg.pcd_dir.is_dir()
        labels_ok = writable(cfg.labels_dir)
        prelabel_ok = None if cfg.prelabel_dir is None else cfg.prelabel_dir.is_dir()
        export_ok = writable(cfg.export_dir)
        ok = pcd_ok and bool(labels_ok) and prelabel_ok is not False and export_ok is not False
        act = self.activity()
        return {
            "ok": ok,
            "version": __version__,
            "pcd_dir": pcd_ok,
            "day_folders": len(self._days),
            "pcd_count": len(self._pcd_ids),
            "labels_dir_writable": labels_ok,
            "prelabel_dir": prelabel_ok,
            "export_dir_writable": export_ok,
            "activity": act.as_dict() if act else None,
            "last_rescan_s": self.last_rescan_s,
        }

    # --- index --------------------------------------------------------------------------------

    def rescan_steps(self) -> list[str]:
        """The steps of `rescan`, in order (also the first ones of the tasks that start with it).
        The "reading" steps are passed over when every file is cached."""
        files = ["transform", "label"] + (["prelabel"] if self.cfg.prelabel_dir else [])
        steps = ["listing PCD folders"]
        for what in files:
            if what != "transform":
                steps.append(f"listing {what} folders")
            steps += [f"checking {what} files", f"reading {what} files"]
        if self.cfg.prelabel_dir:
            # the class proposals are picked from the listings of the prelabel day folders
            steps += ["checking class files", "reading class files"]
        return [*steps, VEHICLES_STEP]

    def rescan(self) -> None:
        cfg = self.cfg
        with self.lock, self.task("rescan", self.rescan_steps()) as act:
            t0 = time.monotonic()
            log.info("rescan: listing PCDs in the day folders of %s", cfg.pcd_dir)
            days = _day_dirs(cfg.pcd_dir)
            act.step_to("listing PCD folders", len(days))
            pcds: dict[str, os.DirEntry] = {}
            transform_files: dict[str, os.DirEntry] = {}
            for d in days:
                entries = _entries(Path(d.path))  # one listing for the PCDs and their transforms
                pcds |= {f"{d.name}/{v}": e for v, e in _pick(entries, PCD_SUFFIX).items()}
                found = _pick(entries, TRANSFORM_SUFFIX).items()
                transform_files |= {f"{d.name}/{v}": e for v, e in found}
                act.done += 1
            seen: set[str] = set()
            log.info(
                "rescan: %d day folders, %d PCDs, %d transform files",
                len(days),
                len(pcds),
                len(transform_files),
            )
            transforms = self._index(
                {(vid, None): e for vid, e in transform_files.items()},
                "T",
                TRANSFORM_SUFFIX,
                self._read_transform_info,
                seen,
                "transform files",
                TRANSFORM_INFO_VERSION,
            )
            log.info("rescan: indexing label files in %s", cfg.labels_dir)
            act.step_to("listing label folders")
            label_files = _scan_days(cfg.labels_dir, LABEL_SUFFIX, act)
            labels = self._index(
                label_files,
                "L",
                LABEL_SUFFIX,
                self._read_label_info,
                seen,
                "label files",
                LABEL_INFO_VERSION,
            )
            prelabels: dict[Key, dict[str, Any]] = {}
            classes: dict[Key, dict[str, Any]] = {}
            if cfg.prelabel_dir is not None:
                log.info("rescan: indexing prelabel files in %s", cfg.prelabel_dir)
                act.step_to("listing prelabel folders")
                class_files: dict[str, os.DirEntry] = {}
                prelabel_files = _scan_days(
                    cfg.prelabel_dir, PRELABEL_SUFFIX, act, {CLASS_SUFFIX: class_files}
                )
                prelabels = self._index(
                    prelabel_files,
                    "P",
                    PRELABEL_SUFFIX,
                    self._read_prelabel_info,
                    seen,
                    "prelabel files",
                    PRELABEL_INFO_VERSION,
                )
                classes = self._index(
                    {(vid, None): e for vid, e in class_files.items()},
                    "C",
                    CLASS_SUFFIX,
                    self._read_class_info,
                    seen,
                    "class files",
                    CLASS_INFO_VERSION,
                )
            act.step_to(VEHICLES_STEP)
            self._cache.prune(seen)
            self._cache.save(force=True)
            self._days = [d.name for d in days]
            self._pcd_ids = set(pcds)
            self._transforms = {vid: info for (vid, _), info in transforms.items()}
            self._classes = {vid: info for (vid, _), info in classes.items()}
            self._labels = labels
            self._prelabels = prelabels
            self._frame_labels = {}
            for vid, frame in labels:
                if frame is not None:
                    self._frame_labels.setdefault(vid, set()).add(frame)
            ids = self._pcd_ids | {vid for vid, _ in labels}
            self._summaries = {vid: self._summary((vid, None)) for vid in ids}
            self.last_rescan_s = round(time.monotonic() - t0, 1)
        log.info(
            "rescan: %d vehicles, %d label / %d prelabel files in %.1f s",
            len(ids),
            len(labels),
            len(prelabels),
            self.last_rescan_s,
        )

    def _index(
        self,
        items: dict[Key, os.DirEntry],
        prefix: str,
        suffix: str,
        reader: Callable[[Path, Key], dict[str, Any]],
        seen: set[str],
        what: str,
        version: int | None = None,
    ) -> dict[Key, dict[str, Any]]:
        """Info per item file: from the cache, files not in it are read in parallel.

        The files are stat-ed in parallel as well: the cache needs size and mtime of each.
        `what` names the files in the progress of the running task. `version`: a cached info
        without this `v` is read again.
        """
        out: dict[Key, dict[str, Any]] = {}
        todo: list[tuple[Key, str, os.stat_result, Path]] = []
        act = self._activity() or Activity("")
        act.step_to(f"checking {what}", len(items))
        stats: list[os.stat_result | None] = []
        with ThreadPoolExecutor(max_workers=READ_THREADS) as pool:
            for st in pool.map(_stat, items.values()):
                stats.append(st)
                act.done += 1
        for (key, entry), st in zip(items.items(), stats, strict=True):
            cache_key = f"{prefix}:{_rel(key, suffix)}"
            seen.add(cache_key)
            if st is None:
                out[key] = {"valid": False, "error": "unreadable"}
                continue
            info = self._cache.get(cache_key, st)
            if info is None or (version is not None and info.get("v") != version):
                todo.append((key, cache_key, st, Path(entry.path)))
            else:
                out[key] = info
        if not todo:
            return out
        log.info("index: reading %d of %d %s files (not cached)", len(todo), len(items), suffix)
        act.step_to(f"reading {what}", len(todo))
        t0 = time.monotonic()
        with ThreadPoolExecutor(max_workers=READ_THREADS) as pool:
            infos = pool.map(lambda t: reader(t[3], t[0]), todo)
            for i, ((key, cache_key, st, _), info) in enumerate(zip(todo, infos, strict=True), 1):
                self._cache.put(cache_key, st, info)
                out[key] = info
                act.done = i
                if i % PROGRESS_EVERY == 0:
                    log.info("index: read %d / %d %s files%s", i, len(todo), suffix, act.left())
        log.info("index: done in %.1f s", time.monotonic() - t0)
        return out

    def _read_transform_info(self, path: Path, _key: Key | None = None) -> dict[str, Any]:
        """`vehicle_class`, `total_weight`, `speed` and `data_source_identifier` of
        `<id>.transform.json` (verbatim; None if missing, unreadable or of another type)."""
        value = _read_json(path) or {}

        def text(name: str) -> str | None:
            v = value.get(name)
            return v if isinstance(v, str) else None

        def number(name: str) -> float | None:
            v = value.get(name)
            return float(v) if isinstance(v, int | float) and not isinstance(v, bool) else None

        return {
            "v": TRANSFORM_INFO_VERSION,
            "vehicle_class": text("vehicle_class"),
            "total_weight": number("total_weight"),
            "speed": number("speed"),
            "data_source_identifier": text("data_source_identifier"),
        }

    def _read_label_info(self, path: Path, _key: Key | None = None) -> dict[str, Any]:
        try:
            return _label_info(LabelDoc.model_validate_json(path.read_bytes()))
        except (OSError, ValidationError) as exc:
            error = f"label file invalid: {_short(exc, 200)}"
            return {"v": LABEL_INFO_VERSION, "valid": False, "error": error}

    def _read_class_info(self, path: Path, key: Key) -> dict[str, Any]:
        """The class and reason of a class proposal file."""
        v = CLASS_INFO_VERSION
        try:
            raw = path.read_bytes()
        except OSError as exc:
            return {"v": v, "valid": False, "error": f"vehicle-class proposal unreadable: {exc}"}
        try:
            cdoc = _read_class_doc(raw, split_key(key[0])[1])
        except InvalidError as exc:
            return {"v": v, "valid": False, "error": str(exc)}
        return {"v": v, "valid": True, "class": cdoc.vehicle_class, "reason": cdoc.reason}

    def _read_prelabel_info(self, path: Path, key: Key) -> dict[str, Any]:
        v = PRELABEL_INFO_VERSION
        try:
            raw = path.read_bytes()
        except OSError as exc:
            return {"v": v, "valid": False, "error": f"prelabel unreadable: {exc}"}
        sha = sha256_bytes(raw)
        try:
            pdoc = _read_prelabel(raw, key)
        except InvalidError as exc:
            return {"v": v, "valid": False, "sha": sha, "error": str(exc)}
        claim = pdoc.ground_truth_incorrect
        return {
            "v": v,
            "valid": True,
            "sha": sha,
            "axles": [[a.type, a.y] for a in pdoc.axles],
            "gt": pdoc.ground_truth.axle_space if pdoc.ground_truth else None,
            "gt_incorrect": claim.reason if claim else None,
            "depends": depends_on_gt(pdoc.depends_on_ground_truth),
        }

    def _summary(
        self, key: Key, has_pcd: bool | None = None, selected: bool | None = None
    ) -> VehicleSummary:
        vid, frame = key
        li = self._labels.get(key)
        pi = self._prelabels.get(key)
        has_prelabel = bool(pi and pi["valid"])
        if has_pcd is None:
            has_pcd = vid in self._pcd_ids if frame is None else self.pcd_path(vid, frame).exists()
        ti = self._transforms.get(vid, {})
        s = VehicleSummary(
            id=vid,
            day=split_key(vid)[0],
            frame_index=frame,
            selected=selected,
            has_pcd=has_pcd,
            has_prelabel=has_prelabel,
            stale=self._stale.get(key),
            vehicle_class=ti.get("vehicle_class"),
            total_weight=ti.get("total_weight"),
            speed=ti.get("speed"),
            data_source_identifier=ti.get("data_source_identifier"),
        )
        ci = self._classes.get(vid)
        errors = [i["error"] for i in (li, pi, ci) if i and not i["valid"]]
        if errors:
            s.error = "; ".join(errors)
        self._class_state(s, vid, ci)
        valid_label = li is not None and li["valid"]
        axles: list[list[Any]] = []
        gt: str | None = None
        if valid_label:
            s.review_status = li["review"]
            s.review_comment = li["comment"]
            s.uncertain_axle_count, s.uncertain_lift_count = li["uncertain"]
            s.uncertain_checked = li["checked"]
            if li["reviewed_at"]:
                s.reviewed_at = datetime.fromisoformat(li["reviewed_at"])
            s.updated_at = datetime.fromisoformat(li["updated_at"])
            gt = li["gt"]
            imported = li["prelabel_sha"] is not None
            s.prelabel_depends_on_gt = li["depends"]
            if li["axles"] or imported:
                s.label_state = "prelabeled" if imported and li["unchanged"] else "edited"
                axles = li["axles"]
            # a selected-frames prelabel in use is not indexed: opening the vehicle checks it
            own = imported and has_prelabel and not li.get("prelabel_selected")
            s.prelabel_updated = own and pi["sha"] != li["prelabel_sha"]
        if s.label_state == "none" and has_prelabel:
            s.label_state = "prelabel_available"
            axles, gt = pi["axles"], pi["gt"]
            s.prelabel_depends_on_gt = pi["depends"]
        s.gt_axle_space = gt
        s.axle_count = sum(1 for t, _ in axles if t == "axle")
        s.lift_axle_count = sum(1 for t, _ in axles if t == "lift_axle")
        ground_truth = GroundTruth(axle_space=gt) if gt is not None else None
        regular = [y for t, y in axles if t == "axle"]
        s.gt_state = compare(ground_truth, regular, self.cfg.gt_tolerance_m)[0]
        mark = self._gt_mark(vid)
        if mark is not None:
            s.gt_incorrect, s.gt_incorrect_reason = mark
            s.gt_state = "incorrect"
        if frame is None:
            for n in self._frame_labels.get(vid, ()):
                s.frames_labeled += 1
                if self._labels[(vid, n)].get("review", "unreviewed") != "unreviewed":
                    s.frames_reviewed += 1
        return s

    def _class_state(self, s: VehicleSummary, vid: str, ci: dict[str, Any] | None) -> None:
        """The vehicle's class decision (from the aggregate's label file) and proposal."""
        agg = self._labels.get((vid, None))
        review = agg.get("class_review") if agg and agg["valid"] else None
        if review is not None:
            s.vehicle_class_set, s.vehicle_class_by, s.vehicle_class_reason = review[:3]
        if ci is not None and ci["valid"]:
            s.vehicle_class_proposal = ci["class"]
            s.vehicle_class_proposal_reason = ci["reason"]
        s.vehicle_class_proposal_open = proposal_open(
            s.vehicle_class_proposal, s.vehicle_class, review
        )

    def _gt_mark(self, vid: str) -> tuple[Any, str] | None:
        """The vehicle's GT mark (by, reason), from the index: the aggregate's label file, or the
        claim of its prelabel file while that is still to be imported."""
        li = self._labels.get((vid, None))
        pi = self._prelabels.get((vid, None))
        if li is not None and li["valid"]:
            if li["gt_incorrect"] is not None:
                return li["gt_incorrect"][0], li["gt_incorrect"][1]
            if li["axles"] or li["prelabel_sha"] is not None:
                return None
        if pi is not None and pi["valid"] and pi["gt_incorrect"] is not None:
            return "prelabeler", pi["gt_incorrect"]
        return None

    def summaries(self) -> list[VehicleSummary]:
        with self.lock:
            return [self._summaries[k] for k in sorted(self._summaries)]

    def summary(self, vid: str, frame: int | None = None) -> VehicleSummary | None:
        if frame is None:
            return self._summaries.get(vid)
        points = self._point_counts(vid, [frame]).get(frame)
        selected = frame in self._selected_frames(vid)
        with self.lock:
            s = self._summary((vid, frame), selected=selected)
            s.point_count = points
            return s

    def frames(self, vid: str) -> list[VehicleSummary]:
        """The single frames of a vehicle: frame PCDs on disk plus frames with a label file."""
        self.check_key(vid)
        pcds = _scan_frame_files(self.cfg.pcd_dir / vid, PCD_SUFFIX)
        points = self._point_counts(vid, pcds)
        selected = self._selected_frames(vid)
        with self.lock:
            out = []
            for n in sorted(pcds.keys() | self._frame_labels.get(vid, set())):
                s = self._summary((vid, n), has_pcd=n in pcds, selected=n in selected)
                s.point_count = points.get(n)
                out.append(s)
            return out

    def _point_counts(self, vid: str, frames: Iterable[int]) -> dict[int, int | None]:
        """Points per frame PCD, from the headers (missing files are left out).

        Cached by (size, mtime); the misses are read in parallel, since every file open costs a
        round trip to the share.
        """
        stats = {}
        for n in frames:
            with contextlib.suppress(OSError):
                stats[n] = self.pcd_path(vid, n).stat()
        out: dict[int, int | None] = {}
        with self.lock:
            for n, st in stats.items():
                hit = self._points_cache.get(_rel((vid, n), PCD_SUFFIX), st)
                if hit is not None:
                    out[n] = hit["points"]
        missing = [n for n in stats if n not in out]
        if missing:
            with ThreadPoolExecutor(max_workers=READ_THREADS) as pool:
                counts = list(pool.map(read_point_count, [self.pcd_path(vid, n) for n in missing]))
            with self.lock:
                for n, count in zip(missing, counts, strict=True):
                    out[n] = count
                    if count is not None:
                        key = _rel((vid, n), PCD_SUFFIX)
                        self._points_cache.put(key, stats[n], {"points": count})
                self._points_cache.save()
        return out

    def _selected_frames(self, vid: str) -> set[int]:
        """`selected_frame_ids` of `<pcd_dir>/<id>/vehicle.json` (empty if missing)."""
        meta = _read_json(self.cfg.pcd_dir / vid / VEHICLE_META) or {}
        ids = meta.get("selected_frame_ids")
        if not isinstance(ids, list):
            return set()
        return {i for i in ids if isinstance(i, int) and not isinstance(i, bool)}

    def label_keys(self, review_statuses: set[ReviewStatus]) -> list[Key]:
        """Items with a label file of one of these review statuses (invalid files count as
        unreviewed)."""
        with self.lock:
            labels = self._labels.items()
            keys = [k for k, i in labels if i.get("review", "unreviewed") in review_statuses]
            return sorted(keys, key=_sort_key)

    def _refresh(
        self, key: Key, doc: LabelDoc | None = None, st: os.stat_result | None = None
    ) -> None:
        """Index the item again; `doc`: its label file as just written, `st` that file's stat."""
        vid, frame = key
        if doc is not None:
            info = _label_info(doc)
            self._labels[key] = info
            if frame is not None:
                self._frame_labels.setdefault(vid, set()).add(frame)
            if st is not None:
                self._cache.put(f"L:{_rel(key, LABEL_SUFFIX)}", st, info)
        if vid not in self._pcd_ids and self.pcd_path(vid).exists():
            self._pcd_ids.add(vid)
        # the aggregate's summary also counts the labeled frames
        self._summaries[vid] = self._summary((vid, None))

    # --- documents ----------------------------------------------------------------------------

    def read_doc(self, vid: str, frame: int | None = None) -> LabelDoc | None:
        path = self.label_path(vid, frame)
        try:
            raw = path.read_bytes()
        except FileNotFoundError:
            return None
        try:
            return LabelDoc.model_validate_json(raw)
        except ValidationError as exc:
            raise InvalidError(f"label file invalid: {_short(exc)}") from exc

    def _write_doc(self, key: Key, doc: LabelDoc) -> None:
        self._refresh(key, doc, self._write_file(key, doc))
        self._cache.save()

    def _write_file(self, key: Key, doc: LabelDoc) -> os.stat_result | None:
        """Write the label file; returns its stat (for the cache). File I/O only, no index."""
        path = self.label_path(*key)
        path.parent.mkdir(parents=True, exist_ok=True)
        # the PCD path relative to pcd_dir (files from before the day folders lack the day)
        doc.pcd.file = _rel(key, PCD_SUFFIX)
        data = (doc.model_dump_json(indent=2) + "\n").encode()
        atomic_write_bytes(path, data)
        try:
            return path.stat()
        except OSError:
            return None

    def _read_pcd(self, key: Key) -> bytes:
        """The item's PCD file, read once (hash and points come from these bytes)."""
        try:
            return self.pcd_path(*key).read_bytes()
        except FileNotFoundError as exc:
            raise NotFoundError(f"no PCD for {_describe(key)}") from exc

    def _pcd_info(self, key: Key, sha: str, points: np.ndarray) -> PcdInfo:
        return PcdInfo(file=_rel(key, PCD_SUFFIX), sha256=sha, point_count=len(points))

    def _single_frame(self, key: Key) -> SingleFrame | None:
        vid, frame = key
        if frame is None:
            return None
        return SingleFrame(
            frame_index=frame,
            selected=frame in self._selected_frames(vid),
            metadata=_read_json(self.frame_meta_path(vid, frame)),
        )

    def _new_doc(self, key: Key, pcd_sha: str, points: np.ndarray) -> LabelDoc:
        """A doc without axles for the item's PCD (its hash and points)."""
        now = utc_now()
        return LabelDoc(
            vehicle_id=split_key(key[0])[1],
            single_frame=self._single_frame(key),
            pcd=self._pcd_info(key, pcd_sha, points),
            frame=Frame(transform=_read_json(self.transform_path(*key))),
            created_at=now,
            updated_at=now,
            labeler_version=__version__,
        )

    def _load_prelabel(self, key: Key) -> tuple[bytes, PrelabelDoc] | None:
        path = self.prelabel_path(*key)
        if path is None:
            return None
        try:
            raw = path.read_bytes()
        except FileNotFoundError:
            return None
        return raw, _read_prelabel(raw, key)

    def _follow_aggregate_gt(self, vid: str, doc: LabelDoc) -> bool:
        """A frame without a prelabel of its own takes the aggregate's GT; True if it changed."""
        if doc.single_frame is None or doc.prelabel is not None:
            return False
        gt = self._aggregate_gt(vid)
        if gt == doc.ground_truth:
            return False
        doc.ground_truth = gt
        return True

    def _aggregate_gt(self, vid: str) -> GroundTruth | None:
        """Ground truth of the aggregate: from its label file, else from its prelabel file."""
        try:
            doc = self.read_doc(vid)
            if doc is not None:
                return doc.ground_truth
            pre = self._load_prelabel((vid, None))
        except InvalidError:
            return None
        return pre[1].ground_truth if pre else None

    def _axle_from_prelabel(self, index: int, p: PrelabelAxle, points: np.ndarray) -> LabelAxle:
        x_min, x_max = p.x_min, p.x_max
        if x_min is None or x_max is None:
            fit = fit_depth(points, p.y, p.z, p.radius, self.cfg.max_depth_m)
            if fit is not None:
                x_min, x_max = fit.x_min, fit.x_max
            else:
                x_max = float(points[:, 0].max()) if len(points) else FALLBACK_DEPTH_M
                x_min = x_max - FALLBACK_DEPTH_M
        return LabelAxle(
            type=p.type,
            y=p.y,
            z=p.z,
            radius=p.radius,
            x_min=x_min,
            x_max=x_max,
            prelabel_index=index,
        )

    def _apply_prelabel(
        self,
        key: Key,
        doc: LabelDoc,
        raw: bytes,
        pdoc: PrelabelDoc,
        keep_axles: bool = False,
        points: np.ndarray | None = None,
    ) -> None:
        """`points`: for the depth fit of axles without depth (default: the item's PCD)."""
        doc.prelabel = PrelabelRef(
            imported_at=utc_now(), file_sha256=sha256_bytes(raw), document=json.loads(raw)
        )
        old_gt = doc.ground_truth
        doc.ground_truth = pdoc.ground_truth.model_copy() if pdoc.ground_truth else None
        if key[1] is None:
            # a person's mark stays while the spacing it refers to stays
            same_gt = axle_space(old_gt) == axle_space(doc.ground_truth)
            if not (user_marked(doc) and same_gt):
                claim = pdoc.ground_truth_incorrect
                doc.ground_truth_incorrect = (
                    GtIncorrect(by="prelabeler", reason=claim.reason, at=pdoc.created_at)
                    if claim
                    else None
                )
        if keep_axles:
            doc.axles = [a.model_copy(update={"prelabel_index": None}) for a in doc.axles]
        else:
            if points is None:
                points = load_points(self.pcd_path(*key))
            doc.axles = sort_axles(
                [self._axle_from_prelabel(i, p, points) for i, p in enumerate(pdoc.axles)]
            )

    def _prelabel_updated(self, key: Key, doc: LabelDoc) -> bool:
        """The prelabel file the doc's prelabel was imported from has changed since."""
        sf = from_selected_frames(doc)
        path = self.selected_prelabel_path(key[0]) if sf else self.prelabel_path(*key)
        if doc.prelabel is None or path is None or not path.exists():
            return False
        return sha256_file(path) != doc.prelabel.file_sha256

    def open(self, vid: str, frame: int | None = None, write: bool = True) -> OpenResult:
        """Read (or create) the label doc; auto-import the prelabel into untouched docs.

        A single frame without a prelabel of its own follows the aggregate's ground truth. A new
        frame doc is not written (`exists` False, ETag `NEW_ETAG`) until its first save.
        `write` False (the viewer): nothing is written; a prelabel is imported in memory only
        (`on_disk` False).
        """
        self.check_key(vid, frame)
        key = (vid, frame)
        with self.lock:
            raw = self._read_pcd(key)
            pcd_sha = sha256_bytes(raw)
            points: np.ndarray | None = None  # parsed only when needed
            warnings: list[str] = []
            doc = self.read_doc(vid, frame)
            exists = doc is not None
            changed = imported = False
            if doc is None:
                points = parse_points(raw)
                doc = self._new_doc(key, pcd_sha, points)
                # an aggregate's label file is created on open; a frame's only on its first save
                changed = frame is None
            if awaits_prelabel(doc):
                try:
                    pre = self._load_prelabel(key)
                except InvalidError as exc:
                    warnings.append(str(exc))
                    pre = None
                if pre is not None:
                    points = parse_points(raw) if points is None else points
                    self._apply_prelabel(key, doc, *pre, points=points)
                    changed = imported = True
            if self._follow_aggregate_gt(vid, doc) and exists:
                changed = True
            if changed and write:
                doc.updated_at = utc_now()
                self._write_doc(key, doc)
                exists = True
            pre_doc = doc.prelabel.document if doc.prelabel else {}
            pre_sha = (pre_doc.get("pcd") or {}).get("sha256")
            if from_selected_frames(doc):
                with contextlib.suppress(OSError):
                    if pre_sha and pre_sha != sha256_file(self.selected_frames_path(vid)):
                        warnings.append(
                            "the prelabel was computed on a different version of "
                            f"{SELECTED_FRAMES_PCD}"
                        )
            elif pre_sha and pre_sha != pcd_sha:
                warnings.append("the prelabel was computed on a different version of this PCD")
            stale = doc.pcd.sha256 != pcd_sha
            self._stale[key] = stale
            # a prelabel just imported is the current one
            updated = not imported and self._prelabel_updated(key, doc)
            on_disk = exists and (write or not imported)
            result = OpenResult(doc, stale, updated, warnings, exists, on_disk)
            self._refresh(key)
            return result

    def save(
        self, vid: str, edit: LabelEdit, if_match: str | None, frame: int | None = None
    ) -> LabelDoc:
        """Write the axles and the review (and set or remove the GT mark, aggregates only, and
        the stamp of the check for uncertain axles).

        Marking the GT applies the Not-OK rule of `apply_gt_mark` unless the edit also changes
        the review status (an explicit status wins)."""
        self.check_key(vid, frame)
        if edit.ground_truth_incorrect is not None and frame is not None:
            raise InvalidError("the ground truth is marked on the vehicle, not on a single frame")
        with self.lock:
            doc = self.read_doc(vid, frame)
            new = if_match is not None and _normalize_etag(if_match) == NEW_ETAG
            if doc is None:
                if frame is None or not new:
                    raise NotFoundError(f"no label file for {_describe((vid, frame))}")
                # a frame's first save: start from the doc that `open` showed
                raw = self._read_pcd((vid, frame))
                doc = self._new_doc((vid, frame), sha256_bytes(raw), parse_points(raw))
                self._follow_aggregate_gt(vid, doc)
            elif new or if_match is None or _normalize_etag(if_match) != etag(doc):
                raise ConflictError("the label file was changed elsewhere; reload it first")
            n_pre = len(doc.prelabel.document.get("axles", [])) if doc.prelabel else 0
            for a in edit.axles:
                if a.prelabel_index is not None and a.prelabel_index >= n_pre:
                    raise InvalidError(f"prelabel_index {a.prelabel_index} out of range")
            axles = sort_axles(edit.axles)
            axles_changed = _dump_axles(axles) != _dump_axles(doc.axles)
            now = utc_now()
            old_review, old_mark = doc.review, doc.ground_truth_incorrect
            status, comment = edit.review.status, edit.review.comment
            # an OK / not OK must always refer to the current axles; bad data is about the input
            if axles_changed and status == doc.review.status and status != "bad_data":
                status = "unreviewed"
            if status == doc.review.status:
                reviewed_at = doc.review.reviewed_at
            else:
                reviewed_at = None if status == "unreviewed" else now
            doc.review = Review(status=status, comment=comment, reviewed_at=reviewed_at)
            if edit.ground_truth_incorrect is not None:
                rule = edit.review.status == old_review.status
                try:
                    apply_gt_mark(doc, edit.ground_truth_incorrect, now, not_ok_rule=rule)
                except ValueError as exc:
                    raise InvalidError(str(exc)) from exc
            old_checked = doc.uncertain_checked_at
            if edit.uncertain_checked is False:
                doc.uncertain_checked_at = None
            elif edit.uncertain_checked and old_checked is None:
                doc.uncertain_checked_at = now
            unchanged = (
                doc.review == old_review
                and doc.ground_truth_incorrect == old_mark
                and doc.uncertain_checked_at == old_checked
            )
            if not axles_changed and unchanged and not new:
                return doc
            doc.axles = axles
            doc.updated_at = now
            self._write_doc((vid, frame), doc)
            return doc

    def reimport_prelabel(
        self,
        vid: str,
        keep_axles: bool,
        frame: int | None = None,
        selected_frames: bool = False,
        if_match: str | None = None,
    ) -> OpenResult:
        """Import the item's prelabel file again; `selected_frames` (aggregate only): import the
        prelabel of `selected_frames.pcd` instead, with the depths fitted on its points.
        `if_match` (optional): the label file's ETag as the caller read it."""
        self.check_key(vid, frame)
        key = (vid, frame)
        if selected_frames and frame is not None:
            raise InvalidError("the selected-frames prelabel is only for the aggregate")
        with self.lock:
            doc = self.read_doc(vid, frame)
            if doc is None:
                raise NotFoundError(f"no label file for {_describe(key)}")
            if if_match is not None and _normalize_etag(if_match) != etag(doc):
                raise ConflictError("the label file was changed elsewhere; reload it first")
            points = None
            if selected_frames:
                pre = self._load_selected_prelabel(vid)
                if pre is None:
                    raise NotFoundError(f"no selected-frames prelabel for vehicle {vid}")
                with contextlib.suppress(StoreError):
                    points = self.selected_points(vid)[0]
            else:
                pre = self._load_prelabel(key)
                if pre is None:
                    raise NotFoundError(f"no prelabel file for {_describe(key)}")
            before = _dump_axles(doc.axles)
            self._apply_prelabel(key, doc, *pre, keep_axles=keep_axles, points=points)
            if _dump_axles(doc.axles) != before:
                # new axles: neither reviewed nor checked for uncertain axles
                doc.review = Review(comment=doc.review.comment)
                doc.uncertain_checked_at = None
            doc.updated_at = utc_now()
            self._write_doc(key, doc)
            return self.open(vid, frame)

    def accept_pcd(self, vid: str, frame: int | None = None) -> OpenResult:
        """Accept a regenerated PCD: refresh the PCD info and reset the review (also bad data) and
        the uncertainty check."""
        self.check_key(vid, frame)
        key = (vid, frame)
        with self.lock:
            doc = self.read_doc(vid, frame)
            if doc is None:
                raise NotFoundError(f"no label file for {_describe(key)}")
            raw = self._read_pcd(key)
            doc.pcd = self._pcd_info(key, sha256_bytes(raw), parse_points(raw))
            doc.frame = Frame(transform=_read_json(self.transform_path(vid, frame)))
            doc.single_frame = self._single_frame(key)
            doc.review = Review(comment=doc.review.comment)
            doc.uncertain_checked_at = None
            doc.updated_at = utc_now()
            self._write_doc(key, doc)
            return self.open(vid, frame)

    def _load_class(self, vid: str) -> tuple[bytes, VehicleClassDoc] | None:
        """The validated `<id>.vehicle-class.json`, None if there is none.

        Raises InvalidError for an invalid file, OSError if it cannot be read.
        """
        path = self.class_path(vid)
        if path is None:
            return None
        try:
            raw = path.read_bytes()
        except FileNotFoundError:
            return None
        return raw, _read_class_doc(raw, split_key(vid)[1])

    def class_proposal(self, vid: str) -> tuple[VehicleClassDoc | None, list[str]]:
        """The vehicle's class proposal (its current file), and warnings."""
        self.check_key(vid)
        try:
            pre = self._load_class(vid)
        except OSError as exc:
            return None, [f"vehicle-class proposal unreadable: {exc}"]
        except InvalidError as exc:
            return None, [str(exc)]
        return (pre[1] if pre else None), []

    def db_class(self, vid: str) -> str | None:
        """`vehicle_class` of the vehicle's transform.json, read now (None if unknown)."""
        return self._read_transform_info(self.transform_path(vid))["vehicle_class"]

    def set_vehicle_class(
        self, vid: str, edit: VehicleClassEdit, if_match: str | None = None
    ) -> LabelDoc:
        """A person decides on the vehicle class (aggregates only), or removes the decision.

        Only `vehicle_class_review` changes; a vehicle without a label file gets one, as on
        opening it. `if_match` (optional): the label file's ETag as the caller read it."""
        self.check_key(vid)
        with self.lock:
            doc = self.read_doc(vid)
            if if_match is not None and (doc is None or _normalize_etag(if_match) != etag(doc)):
                raise ConflictError("the label file was changed elsewhere; reload it first")
            if doc is None:
                doc = self.open(vid).doc
            review = self._class_review(vid, edit)
            if review == doc.vehicle_class_review:
                return doc
            doc.vehicle_class_review = review
            doc.updated_at = utc_now()
            self._write_doc((vid, None), doc)
            return doc

    def _class_review(self, vid: str, edit: VehicleClassEdit) -> VehicleClassReview | None:
        """The decision `edit` asks for, from the current transform.json and proposal file."""
        if edit.restore is not None:
            return edit.restore
        if edit.vehicle_class is None:
            return None
        original = self.db_class(vid)
        try:
            pre = self._load_class(vid)
        except OSError as exc:
            raise StoreError(f"vehicle-class proposal unreadable: {exc}") from exc
        except InvalidError:
            if edit.accept_proposal:
                raise
            pre = None
        proposal = json.loads(pre[0]) if pre else None
        if edit.accept_proposal:
            if pre is None or pre[1].vehicle_class != edit.vehicle_class:
                raise ConflictError("the vehicle-class proposal changed; reload it first")
            reason, by = pre[1].reason, "prelabeler"
        else:
            if edit.vehicle_class not in VEHICLE_CLASSES and edit.vehicle_class != original:
                raise InvalidError(
                    f"vehicle class {edit.vehicle_class!r} is neither one of "
                    f"{', '.join(VEHICLE_CLASSES)} nor the weighing station's"
                )
            reason, by = edit.reason, "user"
        return VehicleClassReview(
            vehicle_class=edit.vehicle_class,
            original=original,
            by=by,
            reason=reason,
            proposal=proposal,
            at=utc_now(),
        )

    def take_over(self, key: Key, src: LabelDoc) -> Literal["labels", "review"] | ImportSkipReason:
        """Take over an exported label file into this labels folder as item `key`
        (`export.run_import`, which matched it by day, vehicle id and frame).

        The PCD is identical (same SHA-256): the whole label file, if the current one is untouched
        (a class decision of the current one stays). The PCD changed: only a bad-data review, if
        the current label file is unreviewed, a person's GT mark, if the current one has none and
        the ground truth is the same, and the class decision, if the current one has none. Nothing
        is overwritten. Returns "labels", "review" or the reason the item was skipped.
        """
        vid, frame = key
        self.check_key(vid, frame)
        with self.lock:
            pcd = self.pcd_path(vid, frame)
            if not pcd.is_file():
                return "missing_pcd"
            same_pcd = sha256_file(pcd) == src.pcd.sha256
            src_class = src.vehicle_class_review
            if (
                not same_pcd
                and src.review.status != "bad_data"
                and not user_marked(src)
                and src_class is None
            ):
                return "pcd_changed"
            try:
                current = self.read_doc(vid, frame)
            except InvalidError:
                return "invalid"
            if same_pcd:
                if current is not None and not untouched(current):
                    return "already_labeled"
                doc = src.model_copy(deep=True)
                doc.frame = Frame(transform=_read_json(self.transform_path(vid, frame)))
                doc.single_frame = self._single_frame(key)
                if current is not None and current.vehicle_class_review is not None:
                    doc.vehicle_class_review = current.vehicle_class_review
                outcome: Literal["labels", "review"] = "labels"
            else:
                take_review = src.review.status == "bad_data" and (
                    current is None or current.review.status == "unreviewed"
                )
                take_mark = user_marked(src) and (current is None or not user_marked(current))
                take_class = src_class is not None and (
                    current is None or current.vehicle_class_review is None
                )
                if not take_review and not take_mark and not take_class:
                    return "already_labeled"
                # a new label file is made as on opening the item (with its prelabel)
                doc = self.open(vid, frame).doc
                if take_mark and axle_space(doc.ground_truth) != axle_space(src.ground_truth):
                    take_mark = False  # the mark was for another spacing
                if not take_review and not take_mark and not take_class:
                    return "pcd_changed"
                if take_review:
                    doc.review = src.review.model_copy()
                if take_mark:
                    doc.ground_truth_incorrect = src.ground_truth_incorrect
                if take_class:
                    doc.vehicle_class_review = src_class
                outcome = "review"
            doc.updated_at = utc_now()
            self._write_doc(key, doc)
            return outcome

    def points(self, vid: str, frame: int | None = None) -> np.ndarray:
        self.check_key(vid, frame)
        pcd = self.pcd_path(vid, frame)
        if not pcd.exists():
            raise NotFoundError(f"no PCD for {_describe((vid, frame))}")
        return load_points(pcd)

    def selected_points(self, vid: str) -> tuple[np.ndarray, np.ndarray]:
        """Points of `<id>/selected_frames.pcd` and the frame index of each point."""
        self.check_key(vid)
        try:
            return load_frame_points(self.selected_frames_path(vid))
        except FileNotFoundError as exc:
            raise NotFoundError(f"no {SELECTED_FRAMES}{PCD_SUFFIX} for vehicle {vid}") from exc
        except ValueError as exc:
            raise InvalidError(str(exc)) from exc

    def selected_prelabel(self, vid: str) -> tuple[PrelabelDoc | None, list[str]]:
        """The prelabel of `<id>/selected_frames.pcd`, for comparison only (it is never imported).

        Returns (document or None, warnings).
        """
        self.check_key(vid)
        try:
            pre = self._load_selected_prelabel(vid)
        except OSError as exc:
            return None, [f"selected-frames prelabel unreadable: {exc}"]
        except InvalidError as exc:
            return None, [f"selected-frames {exc}"]
        if pre is None:
            return None, []
        pdoc = pre[1]
        if pdoc.pcd.sha256:
            try:
                current = sha256_file(self.selected_frames_path(vid))
            except OSError:
                current = None
            if current is not None and current != pdoc.pcd.sha256:
                return pdoc, [
                    "the selected-frames prelabel was computed on another version of "
                    f"{SELECTED_FRAMES}{PCD_SUFFIX}"
                ]
        return pdoc, []

    def _load_selected_prelabel(self, vid: str) -> tuple[bytes, PrelabelDoc] | None:
        """The validated `<id>/selected_frames.prelabel.json`, None if there is none.

        Raises InvalidError for an invalid file, OSError if it cannot be read.
        """
        path = self.selected_prelabel_path(vid)
        if path is None:
            return None
        try:
            raw = path.read_bytes()
        except FileNotFoundError:
            return None
        return raw, _read_prelabel(raw, (vid, None))

    def selected_frames_aligned(self, vid: str) -> bool:
        """True if `<id>/transform.json` has the same `matrix` as `<id>.transform.json`, i.e. the
        selected frames share the aggregate's coordinates (the values are not interpreted)."""
        agg = _read_json(self.transform_path(vid)) or {}
        frames = _read_json(self.cfg.pcd_dir / vid / FRAMES_TRANSFORM) or {}
        return agg.get("matrix") is not None and agg.get("matrix") == frames.get("matrix")

    def autodepth(
        self,
        vid: str,
        y: float,
        z: float,
        radius: float,
        frame: int | None = None,
        selected_frames: bool = False,
    ) -> DepthFit:
        """Fit the depth on the item's points; `selected_frames`: on those of the aggregate's
        `selected_frames.pcd` (the aggregate only)."""
        if selected_frames and frame is not None:
            raise InvalidError("selected_frames is only for the aggregate")
        points = self.selected_points(vid)[0] if selected_frames else self.points(vid, frame)
        fit = fit_depth(points, y, z, radius, self.cfg.max_depth_m)
        if fit is None:
            raise InvalidError("too few points inside the circle to fit the depth")
        return fit

    def import_all(self, replace_updated: bool = False) -> dict[str, Any]:
        """Import every prelabel that has not been imported into an untouched label doc yet;
        `replace_updated`: also replace the label files whose prelabel file changed since it was
        imported, if nothing was done to them by hand (`replaceable`).

        The share is latency-bound, so the items are handled in parallel, a chunk at a time: read
        and imported without the lock (`_build_import`), then, under the lock, their label files
        are checked again and written (`_write_import`) and the index is updated. Between the
        chunks the API serves other requests, as it did between the items of a sequential import.
        """
        with self.task("import_prelabels", [*self.rescan_steps(), IMPORT_STEP]) as act:
            self.rescan()
            with self.lock:
                keys: list[Key] = [(k, None) for k in sorted(self._summaries)]
                keys += sorted((k for k in self._prelabels if k[1] is not None), key=_sort_key)
                todo = [
                    k
                    for k in keys
                    if self._importable(k) or (replace_updated and self._replaceable(k))
                ]
            log.info("import: %d of %d items have a prelabel to import", len(todo), len(keys))
            act.step_to(IMPORT_STEP, len(todo))
            imported = replaced = 0
            failed = []
            build = partial(self._build_import, replace_updated=replace_updated)
            with ThreadPoolExecutor(max_workers=READ_THREADS) as pool:
                for start in range(0, len(todo), IMPORT_CHUNK):
                    chunk = todo[start : start + IMPORT_CHUNK]
                    built = list(pool.map(build, chunk))
                    with self.lock:
                        # the workers only touch files: they must not wait for this lock
                        for item in pool.map(self._write_import, built):
                            if item.error is not None:
                                failed.append(item.failure())
                            elif item.written:
                                if item.replaced:
                                    replaced += 1
                                else:
                                    imported += 1
                                self._stale[item.key] = item.stale
                                self._refresh(item.key, item.doc, item.st)
                    act.done += len(chunk)
                    if act.done // PROGRESS_EVERY > (act.done - len(chunk)) // PROGRESS_EVERY:
                        log.info("import: %d / %d items%s", act.done, act.total, act.left())
            with self.lock:
                updated_left = sum(1 for s in self._summaries.values() if s.prelabel_updated)
            log.info(
                "import: %d imported, %d replaced, %d failed; %d vehicles keep an older prelabel",
                imported,
                replaced,
                len(failed),
                updated_left,
            )
        return {
            "imported": imported,
            "replaced": replaced,
            "updated_left": updated_left,
            "failed": failed,
        }

    def _item_summary(self, key: Key) -> VehicleSummary:
        """The item's summary from the index (a frame's PCD is not checked here: a missing one
        shows when it is read)."""
        vid, frame = key
        return self._summaries[vid] if frame is None else self._summary(key, has_pcd=True)

    def _importable(self, key: Key) -> bool:
        """The item's prelabel is not imported yet (from the index)."""
        s = self._item_summary(key)
        return s.label_state == "prelabel_available" and s.has_pcd

    def _replaceable(self, key: Key) -> bool:
        """The item's prelabel file changed since it was imported and nothing was done to its
        label file by hand (`replaceable`, from the index)."""
        s = self._item_summary(key)
        return (
            s.prelabel_updated
            and s.label_state == "prelabeled"
            and s.review_status == "unreviewed"
            and not s.review_comment
            and s.gt_incorrect != "user"
            and not s.uncertain_checked
            and s.has_pcd
        )

    def _build_import(self, key: Key, replace_updated: bool = False) -> _Import:
        """Read the item and import its prelabel into its doc, as `open` does; nothing is
        written. `replace_updated`: a label file that is `replaceable` and whose prelabel file
        changed is made anew, as if it had not been there. A worker of `import_all`: file I/O and
        computing only, no index, no lock."""
        item = _Import(key)
        try:
            try:
                raw = self.pcd_path(*key).read_bytes()
            except FileNotFoundError:
                return item  # no PCD: left out, as in the list
            doc = self.read_doc(*key)
            pre = self._load_prelabel(key)
            if pre is None:
                return item  # changed since the rescan
            if doc is not None and not awaits_prelabel(doc):
                item.replaced = (
                    replace_updated
                    and replaceable(doc)
                    and doc.prelabel is not None
                    and sha256_bytes(pre[0]) != doc.prelabel.file_sha256
                )
                if not item.replaced:
                    return item  # changed since the rescan
            pcd_sha = sha256_bytes(raw)
            points = parse_points(raw)
            if doc is not None:
                item.seen = etag(doc)
            if doc is None or item.replaced:
                # a class decision is about the vehicle, not the prelabel: it stays
                kept = doc.vehicle_class_review if doc is not None else None
                doc = self._new_doc(key, pcd_sha, points)
                doc.vehicle_class_review = kept
            self._apply_prelabel(key, doc, *pre, points=points)
            doc.updated_at = utc_now()
            item.doc, item.stale = doc, doc.pcd.sha256 != pcd_sha
        except Exception as exc:  # one bad item must not end the import
            item.error = _error_text(exc)
        return item

    def _write_import(self, item: _Import) -> _Import:
        """Write the doc of `_build_import`, unless the label file changed since it was read
        (e.g. the item was opened meanwhile). A worker of `import_all`, which holds the lock:
        file I/O only."""
        if item.doc is None:
            return item
        try:
            current = self.read_doc(*item.key)
            if (etag(current) if current else None) != item.seen:
                return item
            item.st = self._write_file(item.key, item.doc)
            item.written = True
        except Exception as exc:  # one bad item must not end the import
            item.error = _error_text(exc)
        return item

    # --- bulk edit ------------------------------------------------------------------------------

    def bulk_edit(self, edit: BulkEdit) -> BulkResult:
        """Apply `edit` to several vehicles (aggregates), as `import_all` does it: a chunk at a
        time, read and changed without the lock, written under it unless the label file changed
        meanwhile. A vehicle without a label file gets one, as on opening it."""
        keys = list(dict.fromkeys(edit.ids))
        result = BulkResult()
        with self.task("bulk_edit", [BULK_STEP]) as act:
            act.step_to(BULK_STEP, len(keys))
            with ThreadPoolExecutor(max_workers=READ_THREADS) as pool:
                for start in range(0, len(keys), IMPORT_CHUNK):
                    chunk = keys[start : start + IMPORT_CHUNK]
                    built = list(pool.map(lambda k: self._build_bulk(k, edit), chunk))
                    with self.lock:
                        for item in pool.map(self._write_import, built):
                            vid = item.key[0]
                            if item.error is not None:
                                result.failed.append(BulkFailure(id=vid, error=item.error))
                            elif item.doc is None:
                                result.unchanged += 1
                            elif not item.written:
                                error = "the label file was changed meanwhile; try again"
                                result.failed.append(BulkFailure(id=vid, error=error))
                            else:
                                result.changed += 1
                                if item.seen is None:
                                    self._stale[item.key] = item.stale
                                self._refresh(item.key, item.doc, item.st)
                                result.summaries.append(self._summaries[vid])
                    act.done += len(chunk)
            log.info(
                "bulk edit: %d changed, %d unchanged, %d failed",
                result.changed,
                result.unchanged,
                len(result.failed),
            )
        return result

    def _build_bulk(self, vid: str, edit: BulkEdit) -> _Import:
        """Read the vehicle's doc (or make it as `open` does) and apply `edit`; `doc` None if
        nothing changed. A worker of `bulk_edit`: file I/O and computing only, no index, no lock."""
        key: Key = (vid, None)
        item = _Import(key)
        try:
            self.check_key(vid)
            doc = self.read_doc(vid)
            if doc is not None:
                item.seen = etag(doc)
            pre = self._load_prelabel(key) if doc is None or awaits_prelabel(doc) else None
            changed = doc is None or pre is not None
            if changed:
                raw = self._read_pcd(key)
                pcd_sha = sha256_bytes(raw)
                points = parse_points(raw)
                if doc is None:
                    doc = self._new_doc(key, pcd_sha, points)
                if pre is not None:
                    self._apply_prelabel(key, doc, *pre, points=points)
                item.stale = doc.pcd.sha256 != pcd_sha
            assert doc is not None
            if apply_bulk(doc, edit, utc_now()) or changed:
                doc.updated_at = utc_now()
                item.doc = doc
        except Exception as exc:  # one bad item must not end the edit
            item.error = _error_text(exc)
        return item


def apply_bulk(doc: LabelDoc, edit: BulkEdit, now: datetime) -> bool:
    """Apply `edit` to the doc (comment, review status, GT mark); True if it changed."""
    review = doc.review
    comment = review.comment
    if edit.comment_remove is not None:
        comment = remove_text(comment, edit.comment_remove)
    elif edit.comment_set is not None:
        comment = edit.comment_set
    status = edit.review_status if edit.review_status is not None else review.status
    if status == review.status:
        reviewed_at = review.reviewed_at
    else:
        reviewed_at = None if status == "unreviewed" else now
    new = Review(status=status, comment=comment, reviewed_at=reviewed_at)
    changed = new != review
    doc.review = new
    if edit.ground_truth_incorrect is not None:
        try:
            changed = apply_gt_mark(doc, edit.ground_truth_incorrect, now) or changed
        except ValueError as exc:
            raise InvalidError(str(exc)) from exc
    return changed
