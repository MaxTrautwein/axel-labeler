import dataclasses
import json
import logging
import threading

import numpy as np
import pytest
from conftest import (
    DAY,
    KEY,
    OTHER_SELECTED,
    SELECTED,
    UNSELECTED,
    VID,
    job_result,
    make_points,
    prelabel_doc,
    run_job,
    selected_prelabel_doc,
    write_pcd,
)
from fastapi.testclient import TestClient

from axel_labler import server as server_module
from axel_labler import store as store_module
from axel_labler.server import create_app
from axel_labler.store import StoreError


def started(cfg):
    """The app once its startup (in the background) is done."""
    app = create_app(cfg)
    assert app.state.store.ready.wait(10)
    return app


@pytest.fixture
def client(cfg, prelabel):
    return TestClient(started(cfg))


def export(client, body) -> dict:
    """Run an export: its result (`folder`, `manifest`)."""
    result = job_result(client, "/api/export", body)
    assert result["folder"] == result["manifest"]["roots"]["export"]
    return result


def test_startup_logs(cfg, vehicle, caplog):
    caplog.set_level(logging.INFO)
    started(cfg)
    assert "starting" in caplog.text
    assert "rescan: 1 day folders, 1 PCDs" in caplog.text
    assert "ready: 1 vehicles" in caplog.text


def test_health_reports_the_startup(cfg, vehicle, monkeypatch):
    gate = threading.Event()
    real = store_module._day_dirs

    def held(root):
        assert gate.wait(10)
        return real(root)

    monkeypatch.setattr(store_module, "_day_dirs", held)
    app = create_app(cfg)  # returns while the index is built
    client = TestClient(app)
    health = client.get("/api/health").json()
    assert health["activity"]["task"] == "startup" and health["last_rescan_s"] is None
    gate.set()
    assert app.state.store.ready.wait(10)
    assert client.get("/api/health").json()["activity"] is None
    assert [v["id"] for v in client.get("/api/vehicles").json()] == [KEY]


def test_health_and_config(client):
    health = client.get("/api/health").json()
    assert health["ok"] and health["activity"] is None and health["last_rescan_s"] >= 0
    assert client.get("/api/config").json()["gt_tolerance_m"] == 0.1


def test_vehicle_roundtrip(client):
    assert [v["id"] for v in client.get("/api/vehicles").json()] == [KEY]
    r = client.get(f"/api/vehicles/{KEY}")
    assert r.status_code == 200
    body = r.json()
    etag = r.headers["etag"]
    assert body["doc"]["ground_truth"]["axle_space"] == "0;411;133"
    assert body["summary"]["label_state"] == "prelabeled"

    edit = {"axles": body["doc"]["axles"], "review": {"status": "ok", "comment": ""}}
    edit["axles"][0]["radius"] = 0.52
    assert client.put(f"/api/vehicles/{KEY}", json=edit).status_code == 409  # no If-Match
    r = client.put(f"/api/vehicles/{KEY}", json=edit, headers={"If-Match": etag})
    assert r.status_code == 200
    assert r.json()["doc"]["review"]["status"] == "ok"
    assert r.headers["etag"] != etag
    assert (
        client.put(f"/api/vehicles/{KEY}", json=edit, headers={"If-Match": etag}).status_code == 409
    )

    bad = {"axles": [{**edit["axles"][0], "x_min": 3, "x_max": 1}], "review": edit["review"]}
    r = client.put(f"/api/vehicles/{KEY}", json=bad, headers={"If-Match": r.headers["etag"]})
    assert r.status_code == 422


def test_vehicle_read_only(client, dirs):
    r = client.get(f"/api/vehicles/{KEY}", params={"readonly": "true"})
    body = r.json()
    assert r.status_code == 200 and not body["labels_on_disk"]
    assert body["doc"]["prelabel"] is not None
    assert body["summary"]["label_state"] == "prelabel_available"
    assert not list(dirs["labels"].rglob("*.axles.json"))
    assert client.get(f"/api/vehicles/{KEY}").json()["labels_on_disk"]


def test_points(client):
    r = client.get(f"/api/vehicles/{KEY}/points")
    n = len(make_points())
    assert int(r.headers["x-point-count"]) == n
    assert len(r.content) == n * 16


def test_autodepth(client):
    r = client.post(f"/api/vehicles/{KEY}/autodepth", json={"y": 9.137, "z": 0.512, "radius": 0.5})
    assert r.status_code == 200 and abs(r.json()["x_max"] - 2.01) < 0.02
    r = client.post(f"/api/vehicles/{KEY}/autodepth", json={"y": 50, "z": 0.5, "radius": 0.5})
    assert r.status_code == 422


def test_unknown_vehicle(client):
    assert client.get("/api/vehicles/nope").status_code == 404
    assert client.get("/api/vehicles/..%2Fx").status_code == 404


def test_export(client, dirs):
    write_pcd(dirs["pcd"] / "veh-0002.pcd", make_points(seed=2))
    for vid in (VID, "veh-0002"):
        r = client.get(f"/api/vehicles/{DAY}/{vid}")
        doc = r.json()["doc"]
        marks = int(vid == VID)  # veh-0002 has no prelabel, so no axles
        if marks:
            doc["axles"][0]["uncertain_lift"] = True
        edit = {
            "axles": doc["axles"],
            "review": {"status": "ok", "comment": ""},
            "uncertain_checked": True,
        }
        r = client.put(
            f"/api/vehicles/{DAY}/{vid}", json=edit, headers={"If-Match": r.headers["etag"]}
        )
        assert r.status_code == 200 and r.json()["summary"]["uncertain_lift_count"] == marks
        assert r.json()["summary"]["uncertain_checked"] is True
    write_pcd(dirs["pcd"] / "veh-0002.pcd", make_points(seed=3))  # now stale

    manifest = export(client, {"review_status": ["ok"]})["manifest"]
    assert manifest["format_version"] == 2 and manifest["filter"] == {"review_status": ["ok"]}
    assert manifest["count"] == 1
    item = manifest["items"][0]
    assert item["pcd"] == f"/mnt/share/pcd/{KEY}.pcd"
    assert item["labels"].startswith("/mnt/share/export/") and item["axle_count"] == 3
    assert (item["vehicle_id"], item["day"], item["review_status"]) == (VID, DAY, "ok")
    assert manifest["skipped"] == [
        {"vehicle_id": "veh-0002", "day": DAY, "frame_index": None, "reason": "stale_pcd"}
    ]

    folder = next(dirs["export"].iterdir())
    on_disk = json.loads((folder / "manifest.json").read_text())
    assert on_disk == manifest
    copied = folder / "labels" / DAY / f"{VID}.axles.json"
    assert copied.read_bytes() == (dirs["labels"] / f"{VID}.axles.json").read_bytes()
    # the uncertainty marks travel inside the label file
    exported = json.loads(copied.read_bytes())
    assert exported["axles"][0]["uncertain_lift"] is True
    assert exported["uncertain_checked_at"] is not None


def test_frames_roundtrip(client, frames):
    listed = client.get(f"/api/vehicles/{KEY}/frames").json()
    assert [(f["frame_index"], f["selected"]) for f in listed] == [
        (SELECTED, True),
        (UNSELECTED, False),
    ]
    url = f"/api/vehicles/{KEY}"
    r = client.get(url, params={"frame": SELECTED})
    body = r.json()
    assert body["doc"]["single_frame"]["frame_index"] == SELECTED
    assert body["summary"]["frame_index"] == SELECTED and body["vehicle"]["frame_index"] is None
    assert body["doc"]["ground_truth"]["axle_space"] == "0;411;133"
    # not written yet: the "new" ETag lets the first save create the label file
    assert r.headers["etag"] == '"new"' and body["summary"]["label_state"] == "none"
    assert body["summary"]["point_count"] == len(make_points())

    # copy the aggregate's axles into the frame, mark it bad data
    agg = client.get(url).json()["doc"]
    axles = [{**a, "prelabel_index": None} for a in agg["axles"]]
    edit = {"axles": agg["axles"], "review": {"status": "bad_data", "comment": "noisy"}}
    headers = {"If-Match": r.headers["etag"]}
    # prelabel_index refers to the aggregate's prelabel: invalid in the frame
    assert (
        client.put(url, params={"frame": SELECTED}, json=edit, headers=headers).status_code == 422
    )
    edit["axles"] = axles
    r = client.put(
        url, params={"frame": SELECTED}, json=edit, headers={"If-Match": r.headers["etag"]}
    )
    assert r.status_code == 200
    saved = r.json()
    assert saved["doc"]["review"]["status"] == "bad_data" and len(saved["doc"]["axles"]) == 3
    assert saved["summary"]["review_status"] == "bad_data"
    assert saved["vehicle"]["frames_labeled"] == 1 and saved["vehicle"]["frames_reviewed"] == 1
    assert saved["summary"]["point_count"] == len(make_points())  # kept after a save
    assert r.headers["etag"] != '"new"'
    assert client.get(url).json()["doc"]["review"]["status"] == "unreviewed"  # aggregate untouched

    r = client.get(f"{url}/points", params={"frame": UNSELECTED})
    assert r.status_code == 200 and int(r.headers["x-point-count"]) == len(make_points())
    r = client.post(
        f"{url}/autodepth", params={"frame": SELECTED}, json={"y": 9.137, "z": 0.512, "radius": 0.5}
    )
    assert r.status_code == 200
    assert client.get(url, params={"frame": 4242}).status_code == 404
    assert client.get(url, params={"frame": -1}).status_code == 404
    assert client.get(url, params={"frame": "x"}).status_code == 422


def test_export_with_frames(client, frames, dirs):
    url = f"/api/vehicles/{KEY}"
    for frame, status in ((None, "bad_data"), (SELECTED, "ok"), (UNSELECTED, "ok")):
        params = {} if frame is None else {"frame": frame}
        r = client.get(url, params=params)
        edit = {"axles": r.json()["doc"]["axles"], "review": {"status": status, "comment": ""}}
        r = client.put(url, params=params, json=edit, headers={"If-Match": r.headers["etag"]})
        assert r.status_code == 200
    write_pcd(frames / f"frame_{UNSELECTED}.pcd", make_points(seed=9))  # now stale

    manifest = export(client, {"review_status": ["ok"]})["manifest"]
    assert manifest["count"] == 1  # the frame of a bad-data aggregate is exported on its own
    item = manifest["items"][0]
    assert (item["vehicle_id"], item["frame_index"], item["selected"]) == (VID, SELECTED, True)
    assert item["pcd"] == f"/mnt/share/pcd/{KEY}/frame_{SELECTED}.pcd"
    assert item["labels"].endswith(f"/labels/{KEY}/frame_{SELECTED}.axles.json")
    assert manifest["skipped"] == [
        {"vehicle_id": VID, "day": DAY, "frame_index": UNSELECTED, "reason": "stale_pcd"}
    ]
    folder = next(dirs["export"].iterdir())
    copied = folder / "labels" / KEY / f"frame_{SELECTED}.axles.json"
    assert (
        copied.read_bytes() == (dirs["labels"] / VID / f"frame_{SELECTED}.axles.json").read_bytes()
    )

    bad = export(client, {"review_status": ["bad_data"]})["manifest"]
    assert [(i["vehicle_id"], i["frame_index"]) for i in bad["items"]] == [(VID, None)]

    both = {"review_status": ["bad_data", "ok"]}
    mixed = export(client, both)["manifest"]
    assert mixed["filter"] == both
    items = [(i["vehicle_id"], i["frame_index"], i["review_status"]) for i in mixed["items"]]
    assert items == [(VID, None, "bad_data"), (VID, SELECTED, "ok")]


def test_export_needs_a_status(client):
    assert client.post("/api/export", json={"review_status": []}).status_code == 422
    assert client.post("/api/export", json={"review_status": "ok"}).status_code == 422


def test_job_unknown(client):
    r = client.get("/api/jobs/nope")
    assert r.status_code == 404 and "unknown job" in r.json()["detail"]


def test_export_without_export_dir(cfg, prelabel):
    client = TestClient(started(dataclasses.replace(cfg, export_dir=None)))
    r = client.post("/api/export", json={})
    assert r.status_code == 400 and "AXEL_EXPORT_DIR" in r.json()["detail"]


def test_export_job_failed(client, monkeypatch, caplog):
    def fails(_store, _statuses):
        raise StoreError("the share is gone")

    monkeypatch.setattr(server_module, "run_export", fails)
    job = run_job(client, "/api/export")
    assert (job["kind"], job["state"], job["result"]) == ("export", "failed", None)
    assert job["error"] == "the share is gone"

    def crashes(_store, _statuses):
        raise RuntimeError("bug")

    monkeypatch.setattr(server_module, "run_export", crashes)
    job = run_job(client, "/api/export")
    assert (job["state"], job["error"]) == ("failed", "RuntimeError: bug")
    assert "failed" in caplog.text


def test_import_prelabels_job_failed(client, monkeypatch):
    def fails(_replace_updated=False):
        raise StoreError("the prelabel folder is gone")

    monkeypatch.setattr(client.app.state.store, "import_all", fails)
    job = run_job(client, "/api/prelabels/import")
    assert (job["kind"], job["state"]) == ("import_prelabels", "failed")
    assert job["error"] == "the prelabel folder is gone"


def test_jobs_are_kept_up_to_a_limit(client, monkeypatch):
    monkeypatch.setattr(server_module, "JOBS_KEPT", 2)
    ids = [run_job(client, "/api/prelabels/import")["id"] for _ in range(3)]
    assert client.get(f"/api/jobs/{ids[0]}").status_code == 404
    assert all(client.get(f"/api/jobs/{i}").status_code == 200 for i in ids[1:])


def test_export_keeps_the_order_in_parallel(client, dirs):
    """More items than worker threads: the manifest lists them sorted, skips included."""
    vids = [f"veh-{n:04d}" for n in range(2, 2 + 2 * store_module.READ_THREADS)]
    for n, vid in enumerate(vids):
        write_pcd(dirs["pcd"] / f"{vid}.pcd", make_points(seed=n + 10))
    client.get("/api/vehicles", params={"rescan": True})
    for vid in vids:
        r = client.get(f"/api/vehicles/{DAY}/{vid}")
        edit = {"axles": r.json()["doc"]["axles"], "review": {"status": "ok", "comment": ""}}
        r = client.put(
            f"/api/vehicles/{DAY}/{vid}", json=edit, headers={"If-Match": r.headers["etag"]}
        )
        assert r.status_code == 200
    stale, missing = vids[3], vids[7]
    write_pcd(dirs["pcd"] / f"{stale}.pcd", make_points(seed=99))
    (dirs["pcd"] / f"{missing}.pcd").unlink()

    manifest = export(client, {"review_status": ["ok"]})["manifest"]
    assert [i["vehicle_id"] for i in manifest["items"]] == [
        v for v in vids if v not in (stale, missing)
    ]
    assert [(s["vehicle_id"], s["reason"]) for s in manifest["skipped"]] == [
        (stale, "stale_pcd"),
        (missing, "missing_pcd"),
    ]
    folder = next(dirs["export"].iterdir())
    assert len(list((folder / "labels" / DAY).iterdir())) == len(vids) - 2


def test_export_spans_the_days(client, roots, dirs):
    """Same id on two days: two vehicles, exported to `labels/<day>/`."""
    other = roots["pcd"] / "2000-01-02"
    other.mkdir()
    write_pcd(other / f"{VID}.pcd", make_points(seed=4))
    client.get("/api/vehicles", params={"rescan": True})
    for key in (KEY, f"2000-01-02/{VID}"):
        r = client.get(f"/api/vehicles/{key}")
        edit = {"axles": r.json()["doc"]["axles"], "review": {"status": "ok", "comment": ""}}
        r = client.put(f"/api/vehicles/{key}", json=edit, headers={"If-Match": r.headers["etag"]})
        assert r.status_code == 200
    manifest = export(client, {})["manifest"]
    assert [(i["day"], i["vehicle_id"]) for i in manifest["items"]] == [
        (DAY, VID),
        ("2000-01-02", VID),
    ]
    folder = next(roots["export"].iterdir())
    for day in (DAY, "2000-01-02"):
        assert (folder / "labels" / day / f"{VID}.axles.json").is_file()


def test_invalid_vehicle_paths(client):
    for path in ("veh-0001", "2000-1-01/veh-0001", f"{DAY}/.hidden", f"{DAY}/{VID}/x/frames"):
        assert client.get(f"/api/vehicles/{path}").status_code == 404, path
    assert client.get("/api/health").json()["day_folders"] == 1


def test_selected_frames_points(client, selected_frames):
    r = client.get(f"/api/vehicles/{KEY}/selected-frames/points")
    assert r.status_code == 200
    n = 2 * len(make_points())
    assert int(r.headers["x-point-count"]) == n
    assert r.headers["x-frames"] == f"{OTHER_SELECTED},{SELECTED}"  # sorted
    assert len(r.content) == n * 16 + n * 2
    position = np.frombuffer(r.content, dtype="<u2", offset=n * 16)
    half = n // 2  # frame 1001 first, then frame 1000 (positions 1 and 0 in X-Frames)
    assert set(position[:half]) == {1} and set(position[half:]) == {0}


def test_selected_frames_same_transform(client, selected_frames, dirs):
    url = f"/api/vehicles/{KEY}/selected-frames/points"
    assert client.get(url).headers["x-same-transform"] == "0"  # no matrix in either file
    matrix = [[-1.0, 0.0, 0.0, 1.5], [0.0, -1.0, 0.0, -2.1], [0.0, 0.0, 1.0, 2.0], [0, 0, 0, 1]]
    (dirs["pcd"] / f"{VID}.transform.json").write_text(json.dumps({"matrix": matrix}))
    assert client.get(url).headers["x-same-transform"] == "0"  # frames: other transform
    (selected_frames.parent / "transform.json").write_text(json.dumps({"matrix": matrix}))
    assert client.get(url).headers["x-same-transform"] == "1"


def test_autodepth_on_selected_frames(client, selected_frames):
    url = f"/api/vehicles/{KEY}/autodepth"
    wheel = {"y": 9.137, "z": 0.512, "radius": 0.5}
    agg = client.post(url, json=wheel).json()
    dense = client.post(url, params={"selected_frames": True}, json=wheel).json()
    assert dense["n_points"] > agg["n_points"]  # two frames' worth of wheel points
    r = client.post(url, params={"selected_frames": True, "frame": SELECTED}, json=wheel)
    assert r.status_code == 422


def test_selected_frames_points_missing(client, frames):
    assert client.get(f"/api/vehicles/{KEY}/selected-frames/points").status_code == 404


def test_selected_prelabel_in_aggregate_response(client, selected_frames, dirs):
    url = f"/api/vehicles/{KEY}"
    assert client.get(url).json()["selected_prelabel"] is None
    path = dirs["prelabels"] / VID / "selected_frames.prelabel.json"
    path.parent.mkdir()
    path.write_text(json.dumps(selected_prelabel_doc("0" * 64)))
    body = client.get(url).json()
    assert [a["y"] for a in body["selected_prelabel"]["axles"]] == [9.15, 5.0]
    assert any("another version of selected_frames.pcd" in w for w in body["warnings"])
    assert body["doc"]["prelabel"]["document"]["pcd"]["file"] == f"{VID}.pcd"  # not imported
    frame = client.get(url, params={"frame": SELECTED}).json()
    assert frame["selected_prelabel"] is None and frame["warnings"] == []

    path.write_text("not json")
    body = client.get(url).json()
    assert body["selected_prelabel"] is None
    assert any(w.startswith("selected-frames prelabel file invalid") for w in body["warnings"])


def test_reimport_selected_prelabel(client, selected_frames, dirs):
    url = f"/api/vehicles/{KEY}"
    client.get(url)
    path = dirs["prelabels"] / VID / "selected_frames.prelabel.json"
    path.parent.mkdir()
    path.write_text(json.dumps(selected_prelabel_doc()))
    r = client.post(f"{url}/reimport-prelabel", json={"selected_frames": True})
    assert r.status_code == 200
    assert r.json()["doc"]["prelabel"]["document"]["pcd"]["file"] == "selected_frames.pcd"
    assert [a["y"] for a in r.json()["doc"]["axles"]] == [9.15, 5.0]
    r = client.post(
        f"{url}/reimport-prelabel", params={"frame": SELECTED}, json={"selected_frames": True}
    )
    assert r.status_code == 422


def test_reimport_checks_if_match(client, selected_frames, dirs):
    url = f"/api/vehicles/{KEY}"
    stale = client.get(url).headers["etag"]
    path = dirs["prelabels"] / VID / "selected_frames.prelabel.json"
    path.parent.mkdir()
    path.write_text(json.dumps(selected_prelabel_doc()))
    body = {"selected_frames": True}
    r = client.post(f"{url}/reimport-prelabel", json=body, headers={"If-Match": stale})
    assert r.status_code == 200
    # the label file changed since `stale` was read: refused, nothing written
    current = r.headers["etag"]
    r = client.post(f"{url}/reimport-prelabel", json={}, headers={"If-Match": stale})
    assert r.status_code == 409
    assert client.get(url).headers["etag"] == current
    # back to the own prelabel with the current ETag
    r = client.post(f"{url}/reimport-prelabel", json={}, headers={"If-Match": current})
    assert r.status_code == 200
    assert r.json()["doc"]["prelabel"]["document"]["pcd"]["file"] != "selected_frames.pcd"


def test_import_prelabels(client, prelabel):
    url = "/api/prelabels/import"
    r = job_result(client, url)
    assert r == {"imported": 1, "replaced": 0, "updated_left": 0, "failed": []}
    newer = prelabel_doc(axle_space="0;410")
    newer["axles"] = newer["axles"][:2]
    prelabel.write_text(json.dumps(newer))
    assert job_result(client, url)["updated_left"] == 1
    r = job_result(client, url, {"replace_updated": True})
    assert r == {"imported": 0, "replaced": 1, "updated_left": 0, "failed": []}
    assert len(client.get(f"/api/vehicles/{KEY}").json()["doc"]["axles"]) == 2
