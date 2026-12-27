"""Export folders: an export writes a new folder with copies of the selected label files and a
manifest.json; an import takes an export folder over into the current labels folder."""

import json
import os
import posixpath
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from axel_labler import __version__
from axel_labler.fsio import atomic_write_bytes, sha256_file
from axel_labler.model import (
    EXPORT_FORMAT,
    ExportFilter,
    ExportInfo,
    ExportItem,
    ExportManifest,
    ExportRoots,
    ExportSkipped,
    ExportSkipReason,
    ImportReport,
    ImportSkipped,
    ImportSkipReason,
    LabelDoc,
    ReviewStatus,
    VehicleClassReview,
    utc_now,
)
from axel_labler.store import (
    DAY_RE,
    ID_RE,
    READ_THREADS,
    InvalidError,
    Key,
    NotFoundError,
    Store,
    StoreError,
    folder_day,
    make_key,
    split_key,
)

MANIFEST = "manifest.json"
EXPORT_STEP = "copying label files"
TAKE_OVER_STEP = "taking over labels"


def _host(configured: str | None, actual: Path) -> str:
    return (configured or str(actual.resolve())).rstrip("/") or "/"


@dataclass
class _Copied:
    """What the export did with one label file (worker result)."""

    doc: LabelDoc | None  # None: the label file is missing or invalid
    pcd: Path | None = None  # set when the label file was copied
    skip: ExportSkipReason | None = None


def run_export(
    store: Store, review_statuses: list[ReviewStatus] | None = None
) -> tuple[ExportManifest, Path]:
    """Export the label files with one of `review_statuses` (default: ok).

    The file work of the items (read the label file, hash its PCD, write the copy) runs in
    parallel: on the share each step is a round trip. The workers only touch files, never the
    store's lock, which this thread holds for the whole export.
    """
    cfg = store.cfg
    if cfg.export_dir is None:
        raise StoreError("no export directory configured (AXEL_EXPORT_DIR)")
    statuses: list[ReviewStatus] = list(dict.fromkeys(review_statuses or ["ok"]))
    with store.lock, store.task("export", [*store.rescan_steps(), EXPORT_STEP]) as act:
        store.rescan()
        created = utc_now()
        stamp = created.strftime("%Y%m%d-%H%M%S")
        folder, n = cfg.export_dir / stamp, 1
        while folder.exists():
            n += 1
            folder = cfg.export_dir / f"{stamp}-{n}"
        (folder / "labels").mkdir(parents=True)
        pcd_root = _host(cfg.pcd_dir_host, cfg.pcd_dir)
        export_root = posixpath.join(_host(cfg.export_dir_host, cfg.export_dir), folder.name)

        def copy(item: Key) -> _Copied:
            key, frame = item
            path = store.label_path(key, frame)
            try:
                raw = path.read_bytes()
                doc = LabelDoc.model_validate_json(raw)
            except (OSError, ValidationError):
                return _Copied(None, skip="invalid")
            if doc.review.status not in statuses:
                return _Copied(doc)
            pcd = store.pcd_path(key, frame)
            if not pcd.exists():
                return _Copied(doc, skip="missing_pcd")
            if sha256_file(pcd) != doc.pcd.sha256:
                return _Copied(doc, skip="stale_pcd")
            target = folder / "labels" / path.relative_to(cfg.labels_dir)
            target.parent.mkdir(parents=True, exist_ok=True)
            atomic_write_bytes(target, raw)
            return _Copied(doc, pcd=pcd)

        def read_class_review(key: str) -> VehicleClassReview | None:
            try:
                agg = store.read_doc(key)
            except (OSError, StoreError):
                return None
            return agg.vehicle_class_review if agg else None

        # aggregates and single frames alike; each item has its own review
        keys = store.label_keys(set(statuses))
        act.step_to(EXPORT_STEP, len(keys))
        copied: list[_Copied] = []
        with ThreadPoolExecutor(max_workers=READ_THREADS) as pool:
            for result in pool.map(copy, keys):  # in the order of `keys`
                copied.append(result)
                act.done += 1
            # the class decision of each vehicle (its aggregate's label file), for its frames too
            class_reviews = {
                key: c.doc.vehicle_class_review if c.doc else None
                for (key, frame), c in zip(keys, copied, strict=True)
                if frame is None
            }
            missing = sorted(
                {key for (key, frame), c in zip(keys, copied, strict=True) if c.pcd}
                - class_reviews.keys()
            )
            class_reviews |= dict(zip(missing, pool.map(read_class_review, missing), strict=True))

        items: list[ExportItem] = []
        skipped: list[ExportSkipped] = []
        for (key, frame), c in zip(keys, copied, strict=True):
            day, vid = split_key(key)
            if c.skip is not None:
                skipped.append(
                    ExportSkipped(vehicle_id=vid, day=day, frame_index=frame, reason=c.skip)
                )
            if c.doc is None or c.pcd is None:
                continue
            doc = c.doc
            rel_label = store.label_path(key, frame).relative_to(cfg.labels_dir).as_posix()
            sf = doc.single_frame
            vehicle = store.summary(key)
            items.append(
                ExportItem(
                    vehicle_id=vid,
                    frame_index=sf.frame_index if sf else None,
                    selected=sf.selected if sf else None,
                    day=day,
                    pcd=posixpath.join(pcd_root, c.pcd.relative_to(cfg.pcd_dir).as_posix()),
                    labels=posixpath.join(export_root, "labels", rel_label),
                    review_status=doc.review.status,
                    axle_count=sum(1 for a in doc.axles if a.type == "axle"),
                    lift_axle_count=sum(1 for a in doc.axles if a.type == "lift_axle"),
                    reviewed_at=doc.review.reviewed_at,
                    vehicle_class=vehicle.vehicle_class if vehicle else None,
                    vehicle_class_review=class_reviews.get(key),
                )
            )
        manifest = ExportManifest(
            created_at=created,
            labeler_version=__version__,
            filter=ExportFilter(review_status=statuses),
            roots=ExportRoots(pcd=pcd_root, export=export_root),
            count=len(items),
            items=items,
            skipped=skipped,
        )
        data = (manifest.model_dump_json(indent=2) + "\n").encode()
        atomic_write_bytes(folder / "manifest.json", data)
        return manifest, folder


# --- import -------------------------------------------------------------------------------------


def read_manifest(folder: Path) -> dict[str, Any]:
    """`manifest.json` of an export folder, format version 1 or 2 (read as plain JSON)."""
    try:
        data = json.loads((folder / MANIFEST).read_bytes())
    except FileNotFoundError as exc:
        raise NotFoundError(f"no {MANIFEST} in {folder.name}") from exc
    except (OSError, ValueError) as exc:
        raise InvalidError(f"{folder.name}/{MANIFEST} unreadable: {exc}") from exc
    ok = isinstance(data, dict) and data.get("format") == EXPORT_FORMAT
    ok = ok and data.get("format_version") in (1, 2) and isinstance(data.get("items"), list)
    if not ok:
        raise InvalidError(f"{folder.name}/{MANIFEST} is not an export manifest of version 1 or 2")
    return data


def _day(value: Any) -> str | None:
    return folder_day(value) if isinstance(value, str) else None


def _item_days(data: dict[str, Any]) -> list[str | None]:
    """The day of each item: its own in version 2, the PCD root's in version 1."""
    items = data["items"]
    if data["format_version"] >= 2:
        return [_day(i.get("day")) if isinstance(i, dict) else None for i in items]
    roots = data.get("roots")
    day = _day(roots.get("pcd")) if isinstance(roots, dict) else None
    return [day] * len(items)


def export_folder(store: Store, name: str) -> Path:
    """The export folder `name` in the export directory: `<timestamp>`, or `<day>/<timestamp>`
    for one in a day folder."""
    if store.cfg.export_dir is None:
        raise StoreError("no export directory configured (AXEL_EXPORT_DIR)")
    parts = name.split("/")
    valid = len(parts) == 1 or (len(parts) == 2 and DAY_RE.match(parts[0]))
    if not valid or not ID_RE.match(parts[-1]):
        raise NotFoundError(f"no export {name!r}")
    folder = store.cfg.export_dir.joinpath(*parts)
    if not (folder / MANIFEST).is_file():
        raise NotFoundError(f"no export {name!r}")
    return folder


def _subfolders(directory: Path) -> list[str]:
    try:
        return [e.name for e in os.scandir(directory) if e.is_dir()]
    except OSError:
        return []


def list_exports(store: Store) -> list[ExportInfo]:
    """The export folders in the export directory and in its day folders (`<day>/<timestamp>`),
    newest first (unreadable ones left out)."""
    export_dir = store.cfg.export_dir
    if export_dir is None:
        return []
    names = []
    for name in _subfolders(export_dir):
        names.append(name)
        if DAY_RE.match(name):
            names += [f"{name}/{sub}" for sub in _subfolders(export_dir / name)]
    out = []
    for name in sorted(names, key=lambda n: n.split("/")[-1], reverse=True):
        try:
            data = read_manifest(export_dir / name)
        except StoreError:
            continue
        statuses = (data.get("filter") or {}).get("review_status")
        out.append(
            ExportInfo(
                name=name,
                created_at=data.get("created_at"),
                format_version=data["format_version"],
                review_status=statuses if isinstance(statuses, list) else [str(statuses)],
                count=len(data["items"]),
                days=sorted({d for d in _item_days(data) if d}),
            )
        )
    return out


def _source(folder: Path, data: dict[str, Any], item: dict[str, Any]) -> LabelDoc | None:
    """The exported label file of `item`: `items[].labels` relative to `roots.export`, which must
    lie under `labels/` of the folder. None if it is missing or invalid."""
    roots = data.get("roots")
    root = roots.get("export") if isinstance(roots, dict) else None
    labels = item.get("labels")
    if not isinstance(root, str) or not isinstance(labels, str):
        return None
    root = root.rstrip("/") + "/"
    parts = labels[len(root) :].split("/") if labels.startswith(root) else []
    if len(parts) < 2 or parts[0] != "labels" or any(p in ("", ".", "..") for p in parts):
        return None
    try:
        return LabelDoc.model_validate_json(folder.joinpath(*parts).read_bytes())
    except (OSError, ValidationError):
        return None


def run_import(store: Store, folder: Path) -> ImportReport:
    """Take the label files of an export folder over into the current labels folder.

    Items are matched by day + vehicle id + frame (the item goes to its day folder);
    `Store.take_over` decides per item.
    """
    data = read_manifest(folder)
    report = ImportReport()
    with store.lock, store.task("import", [*store.rescan_steps(), TAKE_OVER_STEP]) as act:
        store.rescan()
        act.step_to(TAKE_OVER_STEP, len(data["items"]))
        for item, day in zip(data["items"], _item_days(data), strict=True):
            act.done += 1
            item = item if isinstance(item, dict) else {}
            vid, frame = item.get("vehicle_id"), item.get("frame_index")
            frame_ok = frame is None or (type(frame) is int and frame >= 0)
            reason: ImportSkipReason | None = None
            if not isinstance(vid, str) or not ID_RE.match(vid) or not frame_ok:
                reason = "invalid"
            elif day is None:
                reason = "day_unknown"
            else:
                src = _source(folder, data, item)
                src_frame = src.single_frame.frame_index if src and src.single_frame else None
                if src is None or src.vehicle_id != vid or src_frame != frame:
                    reason = "invalid"
                else:
                    outcome = store.take_over((make_key(day, vid), frame), src)
                    if outcome == "labels":
                        report.labels += 1
                    elif outcome == "review":
                        report.reviews += 1
                    else:
                        reason = outcome
            if reason is not None:
                report.skipped.append(
                    ImportSkipped(
                        vehicle_id=str(vid),
                        day=day,
                        frame_index=frame if frame_ok else None,
                        reason=reason,
                    )
                )
    return report
