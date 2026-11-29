"""Point loading. Only x, y, z (+ reflectivity if present) are used.

The PCDs come with x along the vehicle (front +), y across it (sensor side at the smaller y) and
z up. The points are returned in the label frame `side_view` (docs/label-format.md §1):
label x = -pcd y, label y = pcd x, label z = pcd z.
"""

from functools import lru_cache
from pathlib import Path

import numpy as np
from pypcd4 import PointCloud

FIELDS = ("x", "y", "z", "reflectivity")


def load_points(path: Path) -> np.ndarray:
    """(n, 4) float32 array [x, y, z, reflectivity] in the label frame.

    Rows with non-finite xyz are dropped.
    """
    st = path.stat()
    return _load(str(path), st.st_size, st.st_mtime_ns)


@lru_cache(maxsize=16)
def _load(path: str, _size: int, _mtime_ns: int) -> np.ndarray:
    data = PointCloud.from_path(path).pc_data
    n = len(data)
    raw = np.zeros((n, 4), dtype=np.float32)
    for i, name in enumerate(FIELDS):
        if name in data.dtype.names:
            raw[:, i] = data[name]
    raw = raw[np.isfinite(raw[:, :3]).all(axis=1)]
    raw[~np.isfinite(raw[:, 3]), 3] = 0
    out = np.column_stack([-raw[:, 1], raw[:, 0], raw[:, 2], raw[:, 3]]).astype(np.float32)
    out.flags.writeable = False
    return out
