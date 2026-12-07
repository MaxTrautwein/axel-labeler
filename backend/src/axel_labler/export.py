"""Export folders: an export writes a new folder with copies of the selected label files and a
manifest.json; an import takes an export folder over into the current labels folder."""

import json
import os
import posixpath
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from axel_labler import __version__
from axel_labler.config import folder_day
from axel_labler.fsio import atomic_write_bytes, sha256_file
from axel_labler.model import (
    EXPORT_FORMAT,
    ExportFilter,
    ExportInfo,
    ExportItem,
    ExportManifest,
    ExportRoots,
    ExportSkipped,
    ImportReport,
    ImportSkipped,
    ImportSkipReason,
    LabelDoc,
    ReviewStatus,
    utc_now,
)
from axel_labler.store import ID_RE, InvalidError, NotFoundError, Store, StoreError, key_of

MANIFEST = "manifest.json"


def _host(configured: str | None, actual: Path) -> str:
    return (configured or str(actual.resolve())).rstrip("/") or "/"


def run_export(
    store: Store, review_statuses: list[ReviewStatus] | None = None
) -> tuple[ExportManifest, Path]:
    """Export the label files with one of `review_statuses` (default: ok)."""
    cfg = store.cfg
    if cfg.export_dir is None:
        raise StoreError("no export directory configured (AXEL_EXPORT_DIR)")
    statuses: list[ReviewStatus] = list(dict.fromkeys(review_statuses or ["ok"]))
    with store.lock:
        store.rescan()
        created = utc_now()
        stamp = created.strftime("%Y%m%d-%H%M%S")
        folder, n = cfg.export_dir / stamp, 1
        while folder.exists():
            n += 1
            folder = cfg.export_dir / f"{stamp}-{n}"
        (folder / "labels").mkdir(parents=True)
        pcd_root = _host(cfg.pcd_dir_host, cfg.pcd_dir)
        day = cfg.pcd_day
        export_root = posixpath.join(_host(cfg.export_dir_host, cfg.export_dir), folder.name)

        items: list[ExportItem] = []
        skipped: list[ExportSkipped] = []
        # aggregates and single frames alike; each item has its own review
        for vid, frame in store.label_keys(set(statuses)):
            path = store.label_path(vid, frame)
            try:
                raw = path.read_bytes()
                doc = LabelDoc.model_validate_json(raw)
            except (OSError, ValidationError):
                skipped.append(ExportSkipped(vehicle_id=vid, frame_index=frame, reason="invalid"))
                continue
            if doc.review.status not in statuses:
                continue
            pcd = store.pcd_path(vid, frame)
            if not pcd.exists():
                skipped.append(
                    ExportSkipped(vehicle_id=vid, frame_index=frame, reason="missing_pcd")
                )
                continue
            if sha256_file(pcd) != doc.pcd.sha256:
                skipped.append(ExportSkipped(vehicle_id=vid, frame_index=frame, reason="stale_pcd"))
                continue
            rel_label = path.relative_to(cfg.labels_dir).as_posix()
            target = folder / "labels" / rel_label
            target.parent.mkdir(exist_ok=True)
            atomic_write_bytes(target, raw)
            sf = doc.single_frame
            items.append(
                ExportItem(
                    vehicle_id=vid,
                    frame_index=sf.frame_index if sf else None,
                    selected=sf.selected if sf else None,
                    day=day,
                    pcd=posixpath.join(pcd_root, pcd.relative_to(cfg.pcd_dir).as_posix()),
                    labels=posixpath.join(export_root, "labels", rel_label),
                    review_status=doc.review.status,
                    axle_count=sum(1 for a in doc.axles if a.type == "axle"),
                    lift_axle_count=sum(1 for a in doc.axles if a.type == "lift_axle"),
                    reviewed_at=doc.review.reviewed_at,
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
    """The export folder `name` in the export directory."""
    if store.cfg.export_dir is None:
        raise StoreError("no export directory configured (AXEL_EXPORT_DIR)")
    folder = store.cfg.export_dir / name
    if not ID_RE.match(name) or not (folder / MANIFEST).is_file():
        raise NotFoundError(f"no export {name!r}")
    return folder


def list_exports(store: Store) -> list[ExportInfo]:
    """The export folders in the export directory, newest first (unreadable ones left out)."""
    export_dir = store.cfg.export_dir
    if export_dir is None:
        return []
    try:
        names = sorted((e.name for e in os.scandir(export_dir) if e.is_dir()), reverse=True)
    except OSError:
        return []
    out = []
    for name in names:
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


def run_import(store: Store, folder: Path) -> ImportReport:
    """Take the label files of an export folder over into the current labels folder.

    Items are matched by day + vehicle id + frame; `Store.take_over` decides per item.
    """
    data = read_manifest(folder)
    here = store.cfg.pcd_day
    report = ImportReport()
    with store.lock:
        store.rescan()
        for item, day in zip(data["items"], _item_days(data), strict=True):
            item = item if isinstance(item, dict) else {}
            vid, frame = item.get("vehicle_id"), item.get("frame_index")
            frame_ok = frame is None or (type(frame) is int and frame >= 0)
            reason: ImportSkipReason | None = None
            if not isinstance(vid, str) or not ID_RE.match(vid) or not frame_ok:
                reason = "invalid"
            elif day and here and day != here:
                reason = "other_day"
            else:
                rel = store.label_path(vid, frame).relative_to(store.cfg.labels_dir)
                try:
                    src = LabelDoc.model_validate_json((folder / "labels" / rel).read_bytes())
                except (OSError, ValidationError):
                    src = None
                if src is None or key_of(src) != (vid, frame):
                    reason = "invalid"
                else:
                    outcome = store.take_over(src, days_known=bool(day and here))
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
                        frame_index=frame if frame_ok else None,
                        reason=reason,
                    )
                )
    return report
