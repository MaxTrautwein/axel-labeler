"""Runtime configuration from AXEL_* environment variables (Docker) with CLI overrides."""

import logging
import os
import posixpath
import re
from dataclasses import dataclass, fields, replace
from pathlib import Path

ENV_PREFIX = "AXEL_"
DAY_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")


def folder_day(path: str | Path) -> str | None:
    """The day `YYYY-MM-DD` a folder is named after (the recording day), None if it is not."""
    name = posixpath.basename(str(path).rstrip("/"))
    return name if DAY_RE.match(name) else None


def setup_logging() -> None:
    """Log INFO and up to stderr. uvicorn configures only its own loggers, not the root."""
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )


@dataclass(frozen=True)
class Config:
    pcd_dir: Path
    labels_dir: Path
    prelabel_dir: Path | None = None
    export_dir: Path | None = None
    cache_dir: Path | None = None
    # Paths as seen by consumers outside the container (written into export manifests).
    pcd_dir_host: str | None = None
    export_dir_host: str | None = None
    gt_tolerance_m: float = 0.10
    max_depth_m: float = 0.8

    @classmethod
    def from_env(cls, **overrides: object) -> "Config":
        values: dict[str, object] = {}
        for f in fields(cls):
            raw = os.environ.get(ENV_PREFIX + f.name.upper())
            if raw:
                values[f.name] = raw
        values.update({k: v for k, v in overrides.items() if v is not None})
        missing = [n for n in ("pcd_dir", "labels_dir") if n not in values]
        if missing:
            names = ", ".join(ENV_PREFIX + n.upper() for n in missing)
            raise SystemExit(f"Missing configuration: {names} (or the matching --option)")
        return cls._coerce(values)

    @classmethod
    def _coerce(cls, values: dict[str, object]) -> "Config":
        out: dict[str, object] = {}
        for f in fields(cls):
            if f.name not in values:
                continue
            v = values[f.name]
            if f.name.endswith("_dir"):
                out[f.name] = Path(str(v))
            elif f.name.endswith("_m"):
                out[f.name] = float(str(v))
            else:
                out[f.name] = str(v)
        return cls(**out)  # type: ignore[arg-type]

    @property
    def pcd_day(self) -> str | None:
        """The day of the PCD folder; only the host path has it when running in Docker."""
        return folder_day(self.pcd_dir_host or self.pcd_dir.resolve())

    def with_overrides(self, **overrides: object) -> "Config":
        return replace(self, **{k: v for k, v in overrides.items() if v is not None})
