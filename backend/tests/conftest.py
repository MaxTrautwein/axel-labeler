import json
import time
from pathlib import Path

import numpy as np
import pytest
from pypcd4 import PointCloud

from axel_labler.config import Config
from axel_labler.store import Store

VID = "veh-0001"
DAY = "2000-01-01"  # the day folder every test vehicle is in
KEY = f"{DAY}/{VID}"  # how the store and the API address it
# Wheels (y, z, radius); y deliberately NOT on a 5 cm grid (no grid snapping assumed).
WHEELS = [(9.137, 0.512, 0.5), (5.0213, 0.498, 0.5), (3.6871, 0.505, 0.5)]
TIRE_X = (1.62, 2.01)  # visible sensor-side wheel set
AXLE_SPACE = "0;411;133"  # verbatim DB string, cm: gaps 4.11 m and 1.33 m


def make_points(seed: int = 0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    parts = []
    for wy, wz, r in WHEELS:
        n = 1500
        ang = rng.uniform(0, 2 * np.pi, n)
        rad = r * np.sqrt(rng.uniform(0, 1, n))
        y = wy + rad * np.cos(ang)
        z = wz + rad * np.sin(ang)
        x = rng.uniform(*TIRE_X, n)
        parts.append(np.column_stack([x, y, z]))
        # far-side wheel seen under the vehicle
        m = 200
        parts.append(
            np.column_stack(
                [rng.uniform(0.0, 0.3, m), wy + rng.uniform(-0.3, 0.3, m), rng.uniform(0.3, 0.7, m)]
            )
        )
    # body above the wheels
    k = 3000
    parts.append(
        np.column_stack([rng.uniform(0, 2.1, k), rng.uniform(0, 10, k), rng.uniform(1.1, 3.5, k)])
    )
    # stray outlier on the sensor side inside the first wheel circle
    parts.append(np.array([[2.6, WHEELS[0][0], WHEELS[0][1]]]))
    xyz = np.concatenate(parts).astype(np.float32)
    refl = rng.uniform(0, 100, len(xyz)).astype(np.float32)
    return np.column_stack([xyz, refl])


def write_pcd(path: Path, points: np.ndarray, frame_index: np.ndarray | None = None) -> None:
    """Write label-frame points in the PCD axes: pcd x = y, pcd y = -x, pcd z = z.

    `frame_index` adds that uint32 field per point, as in `selected_frames.pcd`.
    """
    x, y, z, refl = points.T
    columns, fields, types = [y, -x, z, refl], ["x", "y", "z", "reflectivity"], [np.float32] * 4
    if frame_index is not None:
        columns.append(frame_index)
        fields.append("frame_index")
        types.append(np.uint32)
    arrays = [np.asarray(c, dtype=t) for c, t in zip(columns, types, strict=True)]
    PointCloud.from_points(arrays, fields, types).save(str(path))


def prelabel_doc(vid: str = VID, axle_space: str | None = AXLE_SPACE, **extra) -> dict:
    doc = {
        "format": "axel-prelabel",
        "format_version": 1,
        "vehicle_id": vid,
        "pcd": {"file": f"{vid}.pcd", "sha256": None},
        "tool": {"name": "my-prelabeler", "version": "abc1234"},
        "created_at": "2000-01-01T10:00:00Z",
        "ground_truth": {
            "axle_space": axle_space,
            "source": "DB.Table",
            "weighing_data_id": 4711,
        },
        # deliberately unsorted, slightly off, without depth
        "axles": [
            {"type": "axle", "y": 5.03, "z": 0.49, "radius": 0.49, "score": 12.5},
            {"type": "axle", "y": 9.12, "z": 0.49, "radius": 0.49, "score": 15.25},
            {"type": "axle", "y": 3.70, "z": 0.49, "radius": 0.49, "score": 9.0},
        ],
        "tool_meta": {"cy": 0.49, "offset": -1.44},
    }
    doc.update(extra)
    return doc


@pytest.fixture
def roots(tmp_path: Path) -> dict[str, Path]:
    """The configured directories."""
    d = {n: tmp_path / n for n in ("pcd", "prelabels", "labels", "export", "cache")}
    for p in d.values():
        p.mkdir()
    return d


@pytest.fixture
def dirs(roots) -> dict[str, Path]:
    """The day folder `DAY` of pcd, prelabels and labels; export and cache as configured."""
    d = dict(roots)
    for name in ("pcd", "prelabels", "labels"):
        d[name] = roots[name] / DAY
        d[name].mkdir()
    return d


@pytest.fixture
def cfg(roots) -> Config:
    return Config(
        pcd_dir=roots["pcd"],
        labels_dir=roots["labels"],
        prelabel_dir=roots["prelabels"],
        export_dir=roots["export"],
        cache_dir=roots["cache"],
        pcd_dir_host="/mnt/share/pcd",
        export_dir_host="/mnt/share/export",
    )


@pytest.fixture
def vehicle(dirs) -> str:
    write_pcd(dirs["pcd"] / f"{VID}.pcd", make_points())
    (dirs["pcd"] / f"{VID}.transform.json").write_text(
        json.dumps({"params": {"yaw_deg": 180.0, "origin": [-2.5, -10.25]}, "config": {}})
    )
    return VID


@pytest.fixture
def prelabel(dirs, vehicle) -> Path:
    path = dirs["prelabels"] / f"{vehicle}.prelabel.json"
    # odd formatting on purpose: the stored copy must keep values, not bytes of formatting
    path.write_text(json.dumps(prelabel_doc(), indent=4))
    return path


@pytest.fixture
def store(cfg) -> Store:
    s = Store(cfg)
    s.startup()
    return s


SELECTED, UNSELECTED = 1001, 1002
SHIFT_Y = 3.0  # the vehicle in the unselected frame is further along


@pytest.fixture
def frames(dirs, vehicle) -> Path:
    """Single frames of `vehicle`: 1001 selected (registered), 1002 unselected (shifted)."""
    d = dirs["pcd"] / vehicle
    d.mkdir()
    write_pcd(d / f"frame_{SELECTED}.pcd", make_points(seed=5))
    shifted = make_points(seed=6)
    shifted[:, 1] += SHIFT_Y
    write_pcd(d / f"frame_{UNSELECTED}.pcd", shifted)
    write_pcd(d / "frame_01.pcd", make_points(seed=7))  # leading zero: ignored
    (d / f"frame_{SELECTED}.json").write_text(json.dumps({"matrix": None, "point_count": 1}))
    (d / "transform.json").write_text(json.dumps({"params": {"yaw_deg": 90.0}, "config": {}}))
    (d / "vehicle.json").write_text(json.dumps({"selected_frame_ids": [SELECTED, 999]}))
    return d


OTHER_SELECTED = 1000  # a second selected frame, only part of selected_frames.pcd


@pytest.fixture
def selected_frames(frames) -> Path:
    """`<vid>/selected_frames.pcd`: frame 1001 followed by frame 1000, with `frame_index`."""
    a, b = make_points(seed=5), make_points(seed=8)
    index = np.concatenate([np.full(len(a), SELECTED), np.full(len(b), OTHER_SELECTED)])
    path = frames / "selected_frames.pcd"
    write_pcd(path, np.concatenate([a, b]), index)
    return path


def selected_prelabel_doc(sha256: str | None = None, **extra) -> dict:
    """The prelabel of `selected_frames.pcd` (two axles, frame_index absent)."""
    axles = [
        {"type": "axle", "y": 9.15, "z": 0.5, "radius": 0.5, "score": 0.4},
        {"type": "axle", "y": 5.0, "z": 0.48, "radius": 0.51, "score": 0.2},
    ]
    pcd = {"file": "selected_frames.pcd", "sha256": sha256}
    return prelabel_doc(pcd=pcd, axles=axles, **extra)


def run_job(client, url: str, body: dict | None = None) -> dict:
    """POST `url`, which starts a job (202), and wait for it to end: the job."""
    r = client.post(url, json=body if body is not None else {})
    assert r.status_code == 202 and r.json()["state"] == "running", r.text
    job_url = f"/api/jobs/{r.json()['id']}"
    deadline = time.monotonic() + 10
    while (job := client.get(job_url).json())["state"] == "running":
        assert time.monotonic() < deadline, f"the job of {url} still runs"
        time.sleep(0.02)
    return job


def job_result(client, url: str, body: dict | None = None):
    """Run the job that `url` starts: its result (it must succeed)."""
    job = run_job(client, url, body)
    assert job["state"] == "done" and job["error"] is None, job
    return job["result"]
