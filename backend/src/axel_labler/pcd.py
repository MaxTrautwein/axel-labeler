"""Point loading. Only x, y, z (+ reflectivity if present) are used, and `frame_index` where it
identifies the single frame of each point (`selected_frames.pcd`).

The PCDs come with x along the vehicle (front +), y across it (sensor side at the smaller y) and
z up. The points are returned in the label frame `side_view` (docs/label-format.md §1):
label x = -pcd y, label y = pcd x, label z = pcd z.
"""

import io
from functools import lru_cache
from pathlib import Path

import numpy as np
from pypcd4 import PointCloud

FIELDS = ("x", "y", "z", "reflectivity")
FRAME_FIELD = "frame_index"


def load_points(path: Path) -> np.ndarray:
    """(n, 4) float32 array [x, y, z, reflectivity] in the label frame.

    Rows with non-finite xyz are dropped.
    """
    return _cached(path)[0]


def parse_points(raw: bytes) -> np.ndarray:
    """`load_points` of a PCD file already read (not cached): one read gives hash and points."""
    return _convert(PointCloud.from_fileobj(io.BytesIO(raw)).pc_data)[0]  # type: ignore[arg-type]


def load_frame_points(path: Path) -> tuple[np.ndarray, np.ndarray]:
    """`load_points` plus the `frame_index` field of each point (uint32).

    Raises ValueError if the PCD has no such field.
    """
    points, frames = _cached(path)
    if frames is None:
        raise ValueError(f"{path.name} has no {FRAME_FIELD} field")
    return points, frames


def read_point_count(path: Path) -> int | None:
    """Number of points from the PCD header (`POINTS`, else `WIDTH*HEIGHT`); no data is read.

    None if the file cannot be read or has no such header.
    """
    try:
        with path.open("rb") as f:
            head = f.read(4096)
    except OSError:
        return None
    fields: dict[bytes, list[bytes]] = {}
    for line in head.split(b"\n"):
        parts = line.split()
        if not parts or parts[0].startswith(b"#"):
            continue
        fields[parts[0].upper()] = parts[1:]
        if parts[0].upper() == b"DATA":
            break
    try:
        if b"POINTS" in fields:
            return int(fields[b"POINTS"][0])
        return int(fields[b"WIDTH"][0]) * int(fields[b"HEIGHT"][0])
    except (KeyError, IndexError, ValueError):
        return None


def _cached(path: Path) -> tuple[np.ndarray, np.ndarray | None]:
    st = path.stat()
    return _load(str(path), st.st_size, st.st_mtime_ns)


@lru_cache(maxsize=16)
def _load(path: str, _size: int, _mtime_ns: int) -> tuple[np.ndarray, np.ndarray | None]:
    return _convert(PointCloud.from_path(path).pc_data)


def _convert(data: np.ndarray) -> tuple[np.ndarray, np.ndarray | None]:
    """Points in the label frame (and the frame index of each, if the PCD has one)."""
    n = len(data)
    raw = np.zeros((n, 4), dtype=np.float32)
    for i, name in enumerate(FIELDS):
        if name in data.dtype.names:
            raw[:, i] = data[name]
    keep = np.isfinite(raw[:, :3]).all(axis=1)
    raw = raw[keep]
    raw[~np.isfinite(raw[:, 3]), 3] = 0
    out = np.column_stack([-raw[:, 1], raw[:, 0], raw[:, 2], raw[:, 3]]).astype(np.float32)
    out.flags.writeable = False
    frames = None
    if FRAME_FIELD in data.dtype.names:
        frames = np.asarray(data[FRAME_FIELD][keep], dtype=np.uint32)
        frames.flags.writeable = False
    return out, frames
