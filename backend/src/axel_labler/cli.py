"""Command line: serve | import-prelabels | export | import-labels | schema."""

import argparse
import json
import logging
from pathlib import Path
from typing import get_args

from axel_labler.config import Config, setup_logging
from axel_labler.model import ReviewStatus, json_schemas

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
DEFAULT_SCHEMA_DIR = Path(__file__).resolve().parents[3] / "docs" / "schema"

log = logging.getLogger(__name__)


def _add_dirs(p: argparse.ArgumentParser) -> None:
    for name in ("pcd", "labels", "prelabel", "export", "cache"):
        p.add_argument(f"--{name}-dir", type=Path, help=f"overrides AXEL_{name.upper()}_DIR")


def _config(args: argparse.Namespace) -> Config:
    return Config.from_env(
        pcd_dir=args.pcd_dir,
        labels_dir=args.labels_dir,
        prelabel_dir=args.prelabel_dir,
        export_dir=args.export_dir,
        cache_dir=args.cache_dir,
    )


def write_schemas(out: Path) -> list[Path]:
    out.mkdir(parents=True, exist_ok=True)
    written = []
    for name, schema in json_schemas().items():
        path = out / name
        path.write_text(json.dumps(schema, indent=2, ensure_ascii=False) + "\n")
        written.append(path)
    return written


def main(argv: list[str] | None = None) -> None:
    setup_logging()
    parser = argparse.ArgumentParser(prog="axel-labler", description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    serve = sub.add_parser("serve", help="run the API server")
    _add_dirs(serve)
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8000)

    imp = sub.add_parser("import-prelabels", help="import all not yet imported prelabel files")
    _add_dirs(imp)
    imp.add_argument(
        "--replace-updated",
        action="store_true",
        help="also replace changed prelabel files in label files nothing was done to by hand "
        "(unreviewed, not edited, no comment)",
    )

    exp = sub.add_parser("export", help="export labels with the given review statuses")
    _add_dirs(exp)
    exp.add_argument(
        "--status",
        nargs="+",
        choices=get_args(ReviewStatus),
        default=["ok"],
        metavar="STATUS",
        help=f"one or more of {', '.join(get_args(ReviewStatus))} (default: ok)",
    )

    imp_labels = sub.add_parser(
        "import-labels", help="take the label files of an export folder over (see the README)"
    )
    _add_dirs(imp_labels)
    imp_labels.add_argument(
        "folder",
        type=Path,
        help="an export folder; a bare name (<timestamp> or <day>/<timestamp>) is one in the "
        "export directory",
    )

    schema = sub.add_parser("schema", help="regenerate the JSON Schema files")
    schema.add_argument("--out", type=Path, default=DEFAULT_SCHEMA_DIR)

    args = parser.parse_args(argv)

    if args.cmd == "schema":
        for path in write_schemas(args.out):
            log.info("wrote %s", path)
        return

    cfg = _config(args)
    if args.cmd == "serve":
        import uvicorn

        from axel_labler.server import create_app

        if args.host not in LOCAL_HOSTS:
            log.warning("listening on %s without authentication", args.host)
        uvicorn.run(create_app(cfg), host=args.host, port=args.port, workers=1)
        return

    from axel_labler.store import Store

    store = Store(cfg)
    store.startup()
    if args.cmd == "import-prelabels":
        result = store.import_all(args.replace_updated)
        log.info("imported %d, replaced %d prelabel(s)", result["imported"], result["replaced"])
        if result["updated_left"]:
            log.info(
                "%d vehicle(s) keep an older prelabel (reviewed or edited)", result["updated_left"]
            )
        for f in result["failed"]:
            frame = "" if f["frame_index"] is None else f" frame {f['frame_index']}"
            log.warning("failed %s%s: %s", f["id"], frame, f["error"])
    elif args.cmd == "export":
        from axel_labler.export import run_export

        manifest, _folder = run_export(store, args.status)
        log.info("exported %d label file(s) to %s", manifest.count, manifest.roots.export)
        for s in manifest.skipped:
            frame = "" if s.frame_index is None else f" frame {s.frame_index}"
            log.warning("skipped %s/%s%s: %s", s.day, s.vehicle_id, frame, s.reason)
    elif args.cmd == "import-labels":
        from axel_labler.export import export_folder, run_import
        from axel_labler.store import StoreError

        folder: Path = args.folder
        try:
            # a bare name `<timestamp>` or `<day>/<timestamp>` is an export in the export directory
            bare = not folder.is_absolute() and len(folder.parts) <= 2
            if bare and cfg.export_dir and (cfg.export_dir / folder).is_dir():
                folder = export_folder(store, folder.as_posix())
            report = run_import(store, folder)
        except StoreError as exc:
            raise SystemExit(f"import failed: {exc}") from exc
        log.info(
            "took over %d label file(s) and %d bad-data review(s) from %s, skipped %d",
            report.labels,
            report.reviews,
            folder,
            len(report.skipped),
        )
        for s in report.skipped:
            frame = "" if s.frame_index is None else f" frame {s.frame_index}"
            log.info("skipped %s/%s%s: %s", s.day, s.vehicle_id, frame, s.reason)
