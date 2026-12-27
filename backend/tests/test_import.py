"""Taking an export folder over into fresh folders (`export.run_import`)."""

import json
import logging

import pytest
from conftest import DAY, KEY, SELECTED, UNSELECTED, VID, make_points, run_job, write_pcd
from fastapi.testclient import TestClient

from axel_labler.cli import main
from axel_labler.export import list_exports, run_export, run_import
from axel_labler.fsio import sha256_file
from axel_labler.model import LabelDoc, LabelEdit, ReviewEdit
from axel_labler.server import create_app
from axel_labler.store import NEW_ETAG, Store, etag, unchanged_from_prelabel

OTHER = "veh-0002"
OTHER_KEY = f"{DAY}/{OTHER}"


def review(store, key, status, frame=None, comment="", move=0.0):
    """Save a review; `move` shifts the axles along the vehicle first (an edit)."""
    r = store.open(key, frame)
    tag = etag(r.doc) if r.exists else NEW_ETAG
    axles = [a.model_copy(update={"y": a.y + move}) for a in r.doc.axles]
    edit = LabelEdit(axles=axles, review=ReviewEdit(status=status, comment=comment))
    return store.save(key, edit, tag, frame)


@pytest.fixture
def new_store(cfg, tmp_path):
    """A store on a fresh labels folder (same PCDs and prelabels)."""
    made = []

    def make() -> Store:
        labels = tmp_path / f"labels-{len(made)}"
        labels.mkdir()
        store = Store(cfg.with_overrides(labels_dir=labels))
        store.startup()
        made.append(store)
        return store

    return make


@pytest.fixture
def old(cfg, prelabel, dirs):
    """The old folders: VID bad data (axles moved), OTHER ok (no prelabel); both exported."""
    write_pcd(dirs["pcd"] / f"{OTHER}.pcd", make_points(seed=2))
    store = Store(cfg)
    store.startup()
    review(store, KEY, "bad_data", comment="smeared", move=0.1)
    review(store, OTHER_KEY, "ok", move=0.05)
    _manifest, folder = run_export(store, ["ok", "bad_data"])
    return folder


def old_doc(dirs, vid) -> LabelDoc:
    return LabelDoc.model_validate_json((dirs["labels"] / f"{vid}.axles.json").read_bytes())


def test_identical_pcd_takes_over_the_label_file(old, new_store, dirs):
    transform = {"params": {"yaw_deg": 180.0}, "config": {}, "vehicle_class": "Bus"}
    (dirs["pcd"] / f"{VID}.transform.json").write_text(json.dumps(transform))
    store = new_store()
    report = run_import(store, old)
    assert (report.labels, report.reviews, report.skipped) == (2, 0, [])
    for vid, key in ((VID, KEY), (OTHER, OTHER_KEY)):
        before, after = old_doc(dirs, vid), store.read_doc(key)
        assert after.axles == before.axles and after.review == before.review
        assert after.prelabel == before.prelabel and after.pcd == before.pcd
        assert after.updated_at > before.updated_at
    # the side files are those of the current PCD folder
    assert store.read_doc(KEY).frame.transform == transform
    assert store.summary(OTHER_KEY).review_status == "ok"
    assert store.summary(KEY).review_status == "bad_data"

    # nothing is overwritten: a second run skips everything
    again = run_import(store, old)
    assert (again.labels, again.reviews) == (0, 0)
    assert [(s.vehicle_id, s.day, s.reason) for s in again.skipped] == [
        (VID, DAY, "already_labeled"),
        (OTHER, DAY, "already_labeled"),
    ]


def test_changed_pcd_takes_over_bad_data_reviews_only(old, new_store, dirs):
    write_pcd(dirs["pcd"] / f"{VID}.pcd", make_points(seed=11))
    write_pcd(dirs["pcd"] / f"{OTHER}.pcd", make_points(seed=12))
    store = new_store()
    report = run_import(store, old)
    assert (report.labels, report.reviews) == (0, 1)
    assert [(s.vehicle_id, s.reason) for s in report.skipped] == [(OTHER, "pcd_changed")]
    doc = store.read_doc(KEY)
    assert doc.review == old_doc(dirs, VID).review and doc.review.comment == "smeared"
    # a new label file on the new PCD, with the axles of its prelabel (not the old, moved ones)
    assert doc.pcd.sha256 == sha256_file(dirs["pcd"] / f"{VID}.pcd")
    assert doc.prelabel is not None and unchanged_from_prelabel(doc)
    assert store.summary(KEY).review_status == "bad_data"
    assert store.read_doc(OTHER_KEY) is None


def test_current_work_is_kept(old, new_store, dirs):
    store = new_store()
    review(store, KEY, "unreviewed", move=0.2)  # edited, not reviewed
    review(store, OTHER_KEY, "not_ok")
    report = run_import(store, old)
    assert (report.labels, report.reviews) == (0, 0)
    assert {(s.vehicle_id, s.reason) for s in report.skipped} == {
        (VID, "already_labeled"),
        (OTHER, "already_labeled"),
    }
    # with a changed PCD, the bad-data review still goes onto the unreviewed, edited labels
    write_pcd(dirs["pcd"] / f"{VID}.pcd", make_points(seed=11))
    edited = store.read_doc(KEY).axles
    assert run_import(store, old).reviews == 1
    doc = store.read_doc(KEY)
    assert doc.review.status == "bad_data" and doc.axles == edited


def test_items_go_to_their_day(old, new_store, roots):
    """The same vehicle id on another day is another vehicle: nothing goes there."""
    other_day = roots["pcd"] / "2000-01-02"
    other_day.mkdir()
    write_pcd(other_day / f"{VID}.pcd", make_points(seed=0))
    store = new_store()
    run_import(store, old)
    assert store.read_doc(KEY).review.status == "bad_data"
    assert store.read_doc(f"2000-01-02/{VID}") is None
    # without its day folder an item has no PCD here
    manifest = json.loads((old / "manifest.json").read_text())
    for item in manifest["items"]:
        item["day"] = "2000-01-03"
    (old / "manifest.json").write_text(json.dumps(manifest))
    report = run_import(new_store(), old)
    assert [s.reason for s in report.skipped] == ["missing_pcd", "missing_pcd"]


def test_frames(cfg, prelabel, frames, new_store):
    store = Store(cfg)
    store.startup()
    review(store, KEY, "bad_data", frame=SELECTED, comment="blurred")
    review(store, KEY, "bad_data", frame=UNSELECTED)
    _manifest, folder = run_export(store, ["bad_data"])
    assert (folder / "labels" / DAY / VID / f"frame_{SELECTED}.axles.json").is_file()
    write_pcd(frames / f"frame_{SELECTED}.pcd", make_points(seed=13))
    (frames / f"frame_{UNSELECTED}.pcd").unlink()

    fresh = new_store()
    report = run_import(fresh, folder)
    assert (report.labels, report.reviews) == (0, 1)
    assert [(s.frame_index, s.reason) for s in report.skipped] == [(UNSELECTED, "missing_pcd")]
    doc = fresh.read_doc(KEY, SELECTED)
    assert doc.review.status == "bad_data" and doc.review.comment == "blurred"
    assert doc.single_frame.selected and doc.ground_truth is not None
    assert fresh.read_doc(KEY) is None  # the aggregate is not touched
    assert fresh.summary(KEY).frames_reviewed == 1


def v1_export(folder, pcd_root):
    """Turn an export into a version 1 one from before the day folders (flat `labels/`)."""
    path = folder / "manifest.json"
    data = json.loads(path.read_text())
    data["format_version"] = 1
    data["filter"] = {"review_status": "bad_data"}
    data["roots"]["pcd"] = pcd_root
    for item in data["items"]:
        item["labels"] = item["labels"].replace(f"/labels/{DAY}/", "/labels/")
        name = f"{item['vehicle_id']}.axles.json"
        (folder / "labels" / name).write_bytes((folder / "labels" / DAY / name).read_bytes())
        del item["day"], item["review_status"]
    for s in data["skipped"]:
        del s["day"]
    path.write_text(json.dumps(data))


def test_v1_manifest_takes_the_day_from_the_pcd_root(old, new_store, dirs):
    v1_export(old, f"/mnt/share/pcd/{DAY}")
    (old / "labels" / f"{OTHER}.axles.json").unlink()
    write_pcd(dirs["pcd"] / f"{VID}.pcd", make_points(seed=11))

    store = new_store()
    [info] = list_exports(store)
    assert (info.format_version, info.review_status, info.days) == (1, ["bad_data"], [DAY])
    report = run_import(store, old)
    assert report.reviews == 1
    assert [(s.vehicle_id, s.reason) for s in report.skipped] == [(OTHER, "invalid")]


def test_v1_manifest_without_a_day(old, new_store):
    v1_export(old, "/mnt/share/pcd")
    report = run_import(new_store(), old)
    assert [(s.day, s.reason) for s in report.skipped] == [(None, "day_unknown")] * 2


def test_api(old, cfg, roots, tmp_path):
    labels = tmp_path / "labels-api"
    labels.mkdir()
    # an older export kept in a day folder of the export directory
    (roots["export"] / DAY).mkdir()
    old.rename(roots["export"] / DAY / old.name)
    name = f"{DAY}/{old.name}"
    client = TestClient(create_app(cfg.with_overrides(labels_dir=labels)))
    (roots["export"] / "junk").mkdir()  # no manifest: not an export
    [info] = client.get("/api/exports").json()
    assert info["name"] == name and info["format_version"] == 2
    assert (info["review_status"], info["count"], info["days"]) == (["ok", "bad_data"], 2, [DAY])

    job = run_job(client, f"/api/exports/{name}/import")
    assert (job["kind"], job["state"]) == ("import", "done"), job
    assert job["result"] == {"labels": 2, "reviews": 0, "skipped": []}
    assert client.get(f"/api/vehicles/{OTHER_KEY}").json()["doc"]["review"]["status"] == "ok"
    for bad in ("junk", ".junk", f"junk/{old.name}", f"{DAY}/{DAY}/{old.name}"):
        assert client.post(f"/api/exports/{bad}/import").status_code == 404


def test_cli(old, roots, tmp_path, caplog):
    labels = tmp_path / "labels-cli"
    labels.mkdir()
    args = ["--pcd-dir", str(roots["pcd"]), "--labels-dir", str(labels)]
    args += ["--export-dir", str(roots["export"])]
    with caplog.at_level(logging.INFO):
        main(["import-labels", old.name, *args])
    assert "took over 2 label file(s) and 0 bad-data review(s)" in caplog.text
    with pytest.raises(SystemExit, match="import failed"):
        main(["import-labels", str(tmp_path / "nowhere"), *args])
