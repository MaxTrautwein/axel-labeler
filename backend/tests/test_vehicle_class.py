"""The vehicle class: proposal files, a person's decision, and that nothing else depends on it."""

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest
from conftest import DAY, KEY, SELECTED, VID, make_points, prelabel_doc, write_pcd
from fastapi.testclient import TestClient
from pydantic import ValidationError

from axel_labler.export import run_export, run_import
from axel_labler.model import (
    LabelDoc,
    LabelEdit,
    ReviewEdit,
    VehicleClassEdit,
    VehicleClassReview,
)
from axel_labler.server import create_app
from axel_labler.store import NEW_ETAG, ConflictError, InvalidError, Store, etag, replaceable

OTHER = "veh-0002"
OTHER_KEY = f"{DAY}/{OTHER}"


def class_doc(vid: str = VID, vehicle_class: str = "LkwAnh", **extra) -> dict:
    doc = {
        "format": "axel-vehicle-class",
        "format_version": 1,
        "vehicle_id": vid,
        "tool": {"name": "my-prelabeler", "version": "abc1234"},
        "created_at": "2000-01-01T10:00:00Z",
        "vehicle_class": vehicle_class,
        "reason": "trailer behind the cab",
        "score": 0.93,
        "tool_meta": {},
    }
    doc.update(extra)
    return doc


def write_class(dirs, vid: str = VID, **kwargs) -> Path:
    path = dirs["prelabels"] / f"{vid}.vehicle-class.json"
    path.write_text(json.dumps(class_doc(vid, **kwargs)))
    return path


def write_db_class(dirs, vehicle_class: str | None, vid: str = VID) -> None:
    transform = {"params": {"yaw_deg": 180.0}, "config": {}, "vehicle_class": vehicle_class}
    (dirs["pcd"] / f"{vid}.transform.json").write_text(json.dumps(transform))


@pytest.fixture
def lkw(dirs, vehicle):
    """The vehicle, of class Lkw in the weighing-station data."""
    write_db_class(dirs, "Lkw")
    return vehicle


def set_class(store, vehicle_class, **kwargs):
    return store.set_vehicle_class(KEY, VehicleClassEdit(vehicle_class=vehicle_class, **kwargs))


# --- proposals -----------------------------------------------------------------------------------


def test_proposal_files_are_indexed(cfg, dirs, lkw):
    write_class(dirs)
    for vid, doc in [
        (OTHER, class_doc(OTHER, vehicle_class="Moped")),  # not a class that can be set
        ("veh-0003", class_doc("veh-0099")),  # for another vehicle
    ]:
        write_pcd(dirs["pcd"] / f"{vid}.pcd", make_points())
        (dirs["prelabels"] / f"{vid}.vehicle-class.json").write_text(json.dumps(doc))
    (dirs["prelabels"] / f".{VID}.vehicle-class.json.tmp-1").write_text("garbage")
    store = Store(cfg)
    store.startup()
    s = store.summary(KEY)
    assert (s.vehicle_class, s.vehicle_class_proposal) == ("Lkw", "LkwAnh")
    assert s.vehicle_class_set is None
    assert s.vehicle_class_proposal_reason == "trailer behind the cab"
    assert s.vehicle_class_proposal_open and s.error is None
    assert s.label_state == "none"  # a proposal is no prelabel
    for vid, error in [(OTHER, "vehicle-class proposal invalid"), ("veh-0003", "does not match")]:
        other = store.summary(f"{DAY}/{vid}")
        assert other.vehicle_class_proposal is None and not other.vehicle_class_proposal_open
        assert error in other.error
    # read live: a changed proposal shows after the next rescan, nothing is imported
    write_class(dirs, vehicle_class="Lkw")
    store.rescan()
    s = store.summary(KEY)
    assert s.vehicle_class_proposal == "Lkw" and not s.vehicle_class_proposal_open  # as the DB's
    assert store.read_doc(KEY) is None
    proposal, warnings = store.class_proposal(KEY)
    assert proposal.vehicle_class == "Lkw" and warnings == []


def test_proposal_files_are_cached(cfg, dirs, lkw, monkeypatch):
    write_class(dirs)
    Store(cfg).startup()
    store = Store(cfg)
    monkeypatch.setattr(store, "_read_class_info", lambda *_: pytest.fail("read again"))
    store.startup()
    assert store.summary(KEY).vehicle_class_proposal == "LkwAnh"


def test_open_proposal_rule(store, dirs, lkw):
    write_class(dirs)
    store.rescan()
    assert store.summary(KEY).vehicle_class_proposal_open

    doc = set_class(store, "LkwAnh", accept_proposal=True)  # accepted
    review = doc.vehicle_class_review
    assert (review.vehicle_class, review.original, review.by) == ("LkwAnh", "Lkw", "prelabeler")
    assert review.reason == "trailer behind the cab"
    assert review.proposal == class_doc()  # verbatim, with the tool
    s = store.summary(KEY)
    assert (s.vehicle_class_set, s.vehicle_class_by) == ("LkwAnh", "prelabeler")
    assert not s.vehicle_class_proposal_open

    write_class(dirs, vehicle_class="Bus")  # a newer proposal: open again
    store.rescan()
    assert store.summary(KEY).vehicle_class_proposal_open
    set_class(store, "Lkw")  # the DB class kept, on this proposal
    s = store.summary(KEY)
    assert (s.vehicle_class_set, s.vehicle_class_by) == ("Lkw", "user")
    assert not s.vehicle_class_proposal_open
    assert store.read_doc(KEY).vehicle_class_review.proposal["vehicle_class"] == "Bus"


def test_frames_have_the_vehicles_class(store, dirs, lkw, frames):
    write_class(dirs)
    store.rescan()
    set_class(store, "Bus", reason="it is a bus")
    s = store.summary(KEY, SELECTED)
    assert (s.vehicle_class, s.vehicle_class_set) == ("Lkw", "Bus")
    assert s.vehicle_class_reason == "it is a bus"
    assert s.vehicle_class_proposal == "LkwAnh"
    assert {f.vehicle_class_set for f in store.frames(KEY)} == {"Bus"}
    with pytest.raises(ValidationError, match="not a single frame"):
        doc = store.open(KEY, SELECTED).doc
        LabelDoc.model_validate(doc.model_dump() | {"vehicle_class_review": review_of("Bus")})


# --- a person's decision -------------------------------------------------------------------------


def review_of(vehicle_class: str, original: str | None = "Lkw", **extra) -> dict:
    return {
        "vehicle_class": vehicle_class,
        "original": original,
        "by": "user",
        "reason": "",
        "proposal": None,
        "at": datetime(2000, 1, 1, 12, tzinfo=UTC),
    } | extra


def test_decision_changes_nothing_else(store, prelabel, lkw):
    store.import_all()
    before = store.read_doc(KEY)
    doc = set_class(store, "Phantom", reason="nothing there")
    assert doc.vehicle_class_review.vehicle_class == "Phantom"
    assert doc.vehicle_class_review.reason == "nothing there"
    assert doc.vehicle_class_review.proposal is None
    assert doc.axles == before.axles and doc.review == before.review
    assert doc.uncertain_checked_at is None and doc.updated_at > before.updated_at
    assert store.read_doc(KEY) == doc
    s = store.summary(KEY)
    assert s.review_status == "unreviewed" and s.label_state == "prelabeled"
    assert replaceable(doc)  # still untouched for a better prelabel
    same = set_class(store, None)
    assert same.vehicle_class_review is None and store.summary(KEY).vehicle_class_set is None
    assert set_class(store, None) == same  # nothing to remove: not written


def test_decision_values(store, dirs, lkw):
    with pytest.raises(InvalidError, match="neither one of"):
        set_class(store, "Moped")
    with pytest.raises(InvalidError, match="neither one of"):
        set_class(store, "Sonstige")  # not settable, and not the DB's
    write_db_class(dirs, "Sonstige")
    doc = set_class(store, "Sonstige")  # the DB class kept, verbatim
    assert doc.vehicle_class_review.original == "Sonstige"
    with pytest.raises(ConflictError, match="proposal changed"):
        set_class(store, "LkwAnh", accept_proposal=True)  # there is none
    write_class(dirs, vehicle_class="Bus")
    with pytest.raises(ConflictError, match="proposal changed"):
        set_class(store, "LkwAnh", accept_proposal=True)  # it is another one now
    with pytest.raises(ValidationError, match="needs a proposal"):
        VehicleClassReview.model_validate(review_of("Bus", by="prelabeler"))


def test_restore_and_if_match(store, dirs, lkw):
    write_class(dirs)
    first = set_class(store, "LkwAnh", accept_proposal=True).vehicle_class_review
    doc = set_class(store, "Bus")
    with pytest.raises(ConflictError):
        store.set_vehicle_class(KEY, VehicleClassEdit(vehicle_class="Pkw"), if_match="nope")
    restored = store.set_vehicle_class(KEY, VehicleClassEdit(restore=first), if_match=etag(doc))
    assert restored.vehicle_class_review == first  # as it was, time included


# --- nothing depends on it -----------------------------------------------------------------------


def newer_prelabel(path: Path) -> None:
    doc = prelabel_doc(axle_space="0;410")
    doc["axles"] = doc["axles"][:2]
    path.write_text(json.dumps(doc))


def test_a_decision_never_blocks_a_better_prelabel(store, prelabel, dirs, lkw):
    store.import_all()
    write_class(dirs)
    store.rescan()
    decided = set_class(store, "LkwAnh", accept_proposal=True).vehicle_class_review
    newer_prelabel(prelabel)

    assert store.import_all(replace_updated=True)["replaced"] == 1

    doc = store.read_doc(KEY)
    assert [a.y for a in doc.axles] == [9.12, 5.03]  # the better prelabel
    assert doc.vehicle_class_review == decided  # and the decision kept
    assert store.summary(KEY).vehicle_class_set == "LkwAnh"


def test_reimport_and_accept_pcd_keep_it(store, prelabel, dirs, lkw):
    store.open(KEY)
    decided = set_class(store, "Bus").vehicle_class_review
    newer_prelabel(prelabel)
    assert store.reimport_prelabel(KEY, keep_axles=False).doc.vehicle_class_review == decided
    write_pcd(dirs["pcd"] / f"{VID}.pcd", make_points(seed=3))
    write_db_class(dirs, "LkwAnh")  # the DB data came again, with another class
    doc = store.accept_pcd(KEY).doc
    assert doc.vehicle_class_review == decided and decided.original == "Lkw"
    assert doc.frame.transform["vehicle_class"] == "LkwAnh"


def review(store, key, status, frame=None):
    r = store.open(key, frame)
    tag = etag(r.doc) if r.exists else NEW_ETAG
    edit = LabelEdit(axles=r.doc.axles, review=ReviewEdit(status=status))
    return store.save(key, edit, tag, frame)


def test_export_names_the_class_and_the_decision(store, prelabel, dirs, lkw, frames):
    review(store, KEY, "ok")
    review(store, KEY, "ok", SELECTED)
    decided = set_class(store, "Bus", reason="a bus").vehicle_class_review
    manifest, folder = run_export(store, ["ok"])
    assert [(i.frame_index, i.vehicle_class, i.vehicle_class_review) for i in manifest.items] == [
        (None, "Lkw", decided),
        (SELECTED, "Lkw", decided),  # a frame has its vehicle's
    ]
    copy = LabelDoc.model_validate_json((folder / "labels" / f"{KEY}.axles.json").read_bytes())
    assert copy.vehicle_class_review == decided and copy.frame.transform["vehicle_class"] == "Lkw"


def test_export_gives_a_frame_the_decision_of_its_vehicle(store, prelabel, dirs, lkw, frames):
    """The aggregate itself is not exported: its decision is read for the frame."""
    review(store, KEY, "ok", SELECTED)
    decided = set_class(store, "Bus").vehicle_class_review
    manifest, _folder = run_export(store, ["ok"])
    assert [(i.frame_index, i.vehicle_class_review) for i in manifest.items] == [
        (SELECTED, decided)
    ]


def test_take_over_carries_the_decision(cfg, store, prelabel, dirs, lkw, tmp_path):
    write_pcd(dirs["pcd"] / f"{OTHER}.pcd", make_points(seed=2))
    store.rescan()
    review(store, KEY, "ok")
    decided = set_class(store, "Bus").vehicle_class_review
    store.set_vehicle_class(OTHER_KEY, VehicleClassEdit(vehicle_class="Pkw"))
    _manifest, folder = run_export(store, ["ok", "unreviewed"])

    def fresh(name: str) -> Store:
        labels = tmp_path / name
        labels.mkdir()
        s = Store(cfg.with_overrides(labels_dir=labels))
        s.startup()
        return s

    # same PCD: the whole file; a decision of the current file stays
    same = fresh("same")
    same.set_vehicle_class(OTHER_KEY, VehicleClassEdit(vehicle_class="Lieferwagen"))
    assert run_import(same, folder).labels == 2
    assert same.read_doc(KEY).vehicle_class_review == decided
    assert same.read_doc(OTHER_KEY).vehicle_class_review.vehicle_class == "Lieferwagen"

    # changed PCD: the decision comes over on its own (it is about the vehicle)
    write_pcd(dirs["pcd"] / f"{VID}.pcd", make_points(seed=11))
    write_pcd(dirs["pcd"] / f"{OTHER}.pcd", make_points(seed=12))
    changed = fresh("changed")
    report = run_import(changed, folder)
    assert (report.labels, report.reviews, report.skipped) == (0, 2, [])
    doc = changed.read_doc(KEY)
    assert doc.vehicle_class_review == decided and doc.review.status == "unreviewed"
    assert changed.summary(OTHER_KEY).vehicle_class_set == "Pkw"
    assert run_import(changed, folder).reviews == 0  # nothing overwritten


# --- API ------------------------------------------------------------------------------------------


def test_api(cfg, prelabel, dirs, lkw):
    write_class(dirs)
    app = create_app(cfg)
    assert app.state.store.ready.wait(10)
    client = TestClient(app)
    r = client.get(f"/api/vehicles/{KEY}")
    assert r.json()["vehicle_class_proposal"]["vehicle_class"] == "LkwAnh"
    url = f"/api/vehicles/{KEY}/vehicle-class"
    body = {"vehicle_class": "LkwAnh", "accept_proposal": True}
    assert client.put(url, json=body, headers={"If-Match": '"old"'}).status_code == 409
    r = client.put(url, json=body, headers={"If-Match": r.headers["etag"]})
    assert r.status_code == 200
    review = r.json()["doc"]["vehicle_class_review"]
    assert (review["vehicle_class"], review["by"]) == ("LkwAnh", "prelabeler")
    assert review["original"] == "Lkw"
    assert r.json()["vehicle"]["vehicle_class_set"] == "LkwAnh"
    tag = r.headers["etag"]
    assert client.get(f"/api/vehicles/{KEY}").headers["etag"] == tag
    assert client.put(url, json={"vehicle_class": "Moped"}).status_code == 422
    r = client.put(url, json={"vehicle_class": None}, headers={"If-Match": tag})
    assert r.json()["doc"]["vehicle_class_review"] is None
