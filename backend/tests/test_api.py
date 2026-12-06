import json
import logging

import pytest
from conftest import SELECTED, UNSELECTED, VID, make_points, write_pcd
from fastapi.testclient import TestClient

from axel_labler.server import create_app


@pytest.fixture
def client(cfg, prelabel):
    return TestClient(create_app(cfg))


def test_startup_logs(cfg, vehicle, caplog):
    caplog.set_level(logging.INFO)
    create_app(cfg)
    assert "starting" in caplog.text
    assert "rescan: 1 PCDs" in caplog.text
    assert "ready: 1 vehicles" in caplog.text


def test_health_and_config(client):
    assert client.get("/api/health").json()["ok"]
    assert client.get("/api/config").json()["gt_tolerance_m"] == 0.1


def test_vehicle_roundtrip(client):
    assert [v["id"] for v in client.get("/api/vehicles").json()] == [VID]
    r = client.get(f"/api/vehicles/{VID}")
    assert r.status_code == 200
    body = r.json()
    etag = r.headers["etag"]
    assert body["doc"]["ground_truth"]["axle_space"] == "0;411;133"
    assert body["summary"]["label_state"] == "prelabeled"

    edit = {"axles": body["doc"]["axles"], "review": {"status": "ok", "comment": ""}}
    edit["axles"][0]["radius"] = 0.52
    assert client.put(f"/api/vehicles/{VID}", json=edit).status_code == 409  # no If-Match
    r = client.put(f"/api/vehicles/{VID}", json=edit, headers={"If-Match": etag})
    assert r.status_code == 200
    assert r.json()["doc"]["review"]["status"] == "ok"
    assert r.headers["etag"] != etag
    assert (
        client.put(f"/api/vehicles/{VID}", json=edit, headers={"If-Match": etag}).status_code == 409
    )

    bad = {"axles": [{**edit["axles"][0], "x_min": 3, "x_max": 1}], "review": edit["review"]}
    r = client.put(f"/api/vehicles/{VID}", json=bad, headers={"If-Match": r.headers["etag"]})
    assert r.status_code == 422


def test_points(client):
    r = client.get(f"/api/vehicles/{VID}/points")
    n = len(make_points())
    assert int(r.headers["x-point-count"]) == n
    assert len(r.content) == n * 16


def test_autodepth(client):
    r = client.post(f"/api/vehicles/{VID}/autodepth", json={"y": 9.137, "z": 0.512, "radius": 0.5})
    assert r.status_code == 200 and abs(r.json()["x_max"] - 2.01) < 0.02
    r = client.post(f"/api/vehicles/{VID}/autodepth", json={"y": 50, "z": 0.5, "radius": 0.5})
    assert r.status_code == 422


def test_unknown_vehicle(client):
    assert client.get("/api/vehicles/nope").status_code == 404
    assert client.get("/api/vehicles/..%2Fx").status_code == 404


def test_export(client, dirs):
    write_pcd(dirs["pcd"] / "veh-0002.pcd", make_points(seed=2))
    for vid in (VID, "veh-0002"):
        r = client.get(f"/api/vehicles/{vid}")
        doc = r.json()["doc"]
        edit = {"axles": doc["axles"], "review": {"status": "ok", "comment": ""}}
        assert client.put(
            f"/api/vehicles/{vid}", json=edit, headers={"If-Match": r.headers["etag"]}
        )
    write_pcd(dirs["pcd"] / "veh-0002.pcd", make_points(seed=3))  # now stale

    r = client.post("/api/export", json={"review_status": "ok"})
    assert r.status_code == 200
    manifest = r.json()["manifest"]
    assert manifest["count"] == 1
    item = manifest["items"][0]
    assert item["pcd"] == f"/mnt/share/pcd/{VID}.pcd"
    assert item["labels"].startswith("/mnt/share/export/") and item["axle_count"] == 3
    assert manifest["skipped"] == [
        {"vehicle_id": "veh-0002", "frame_index": None, "reason": "stale_pcd"}
    ]

    folder = next(dirs["export"].iterdir())
    on_disk = json.loads((folder / "manifest.json").read_text())
    assert on_disk == manifest
    copied = folder / "labels" / f"{VID}.axles.json"
    assert copied.read_bytes() == (dirs["labels"] / f"{VID}.axles.json").read_bytes()


def test_frames_roundtrip(client, frames):
    listed = client.get(f"/api/vehicles/{VID}/frames").json()
    assert [(f["frame_index"], f["selected"]) for f in listed] == [
        (SELECTED, True),
        (UNSELECTED, False),
    ]
    url = f"/api/vehicles/{VID}"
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
    url = f"/api/vehicles/{VID}"
    for frame, status in ((None, "bad_data"), (SELECTED, "ok"), (UNSELECTED, "ok")):
        params = {} if frame is None else {"frame": frame}
        r = client.get(url, params=params)
        edit = {"axles": r.json()["doc"]["axles"], "review": {"status": status, "comment": ""}}
        r = client.put(url, params=params, json=edit, headers={"If-Match": r.headers["etag"]})
        assert r.status_code == 200
    write_pcd(frames / f"frame_{UNSELECTED}.pcd", make_points(seed=9))  # now stale

    manifest = client.post("/api/export", json={"review_status": "ok"}).json()["manifest"]
    assert manifest["count"] == 1  # the frame of a bad-data aggregate is exported on its own
    item = manifest["items"][0]
    assert (item["vehicle_id"], item["frame_index"], item["selected"]) == (VID, SELECTED, True)
    assert item["pcd"] == f"/mnt/share/pcd/{VID}/frame_{SELECTED}.pcd"
    assert item["labels"].endswith(f"/labels/{VID}/frame_{SELECTED}.axles.json")
    assert manifest["skipped"] == [
        {"vehicle_id": VID, "frame_index": UNSELECTED, "reason": "stale_pcd"}
    ]
    folder = next(dirs["export"].iterdir())
    copied = folder / "labels" / VID / f"frame_{SELECTED}.axles.json"
    assert (
        copied.read_bytes() == (dirs["labels"] / VID / f"frame_{SELECTED}.axles.json").read_bytes()
    )

    bad = client.post("/api/export", json={"review_status": "bad_data"}).json()["manifest"]
    assert [(i["vehicle_id"], i["frame_index"]) for i in bad["items"]] == [(VID, None)]
