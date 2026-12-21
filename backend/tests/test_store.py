import dataclasses
import json
import logging
from pathlib import Path

import numpy as np
import pytest
from conftest import (
    AXLE_SPACE,
    DAY,
    KEY,
    OTHER_SELECTED,
    SELECTED,
    SHIFT_Y,
    TIRE_X,
    UNSELECTED,
    VID,
    WHEELS,
    make_points,
    prelabel_doc,
    selected_prelabel_doc,
    write_pcd,
)

from axel_labler import store as store_module
from axel_labler.cli import main
from axel_labler.fsio import sha256_file
from axel_labler.model import LabelDoc, LabelEdit, ReviewEdit
from axel_labler.store import (
    NEW_ETAG,
    ConflictError,
    InvalidError,
    NotFoundError,
    Store,
    etag,
)


def edit(doc, status=None, comment="", **changes):
    axles = [a.model_copy(update=changes) for a in doc.axles]
    return LabelEdit(
        axles=axles, review=ReviewEdit(status=status or doc.review.status, comment=comment)
    )


def test_open_without_prelabel_creates_manual_doc(store, vehicle, dirs):
    r = store.open(KEY)
    assert r.doc.axles == [] and r.doc.prelabel is None and r.doc.ground_truth is None
    assert r.doc.frame.transform["params"]["yaw_deg"] == 180.0  # copied verbatim
    assert r.doc.pcd.point_count == len(make_points())
    assert not r.stale
    on_disk = LabelDoc.model_validate_json((dirs["labels"] / f"{VID}.axles.json").read_bytes())
    assert on_disk == r.doc
    assert store.summary(KEY).label_state == "none"


def test_open_read_only_writes_nothing(store, prelabel, frames, dirs):
    """The viewer: the prelabel is imported in memory only, no label file appears."""
    store.rescan()  # the prelabel came after the startup
    path = dirs["labels"] / f"{VID}.axles.json"
    r = store.open(KEY, write=False)
    assert not path.exists() and not r.exists and not r.on_disk
    assert r.doc.prelabel is not None and len(r.doc.axles) == 3
    assert store.summary(KEY).label_state == "prelabel_available"
    # a frame with a prelabel of its own: in memory as well
    d = dirs["prelabels"] / VID
    d.mkdir()
    pre = prelabel_doc(frame_index=SELECTED)
    (d / f"frame_{SELECTED}.prelabel.json").write_text(json.dumps(pre))
    frame = store.open(KEY, SELECTED, write=False)
    assert frame.doc.prelabel is not None and not frame.on_disk
    assert not (dirs["labels"] / VID).exists()
    # opened for labeling: the file is there and read-only opens show its axles
    assert store.open(KEY).on_disk and path.exists()
    before = path.read_bytes()
    r = store.open(KEY, write=False)
    assert r.on_disk and len(r.doc.axles) == 3 and path.read_bytes() == before


def test_open_read_only_frame_keeps_its_ground_truth(store, prelabel, frames, dirs):
    """A frame following the aggregate's GT is not rewritten by a read-only open."""
    store.open(KEY)
    doc = store.open(KEY, UNSELECTED).doc
    store.save(KEY, edit(doc, status="bad_data"), NEW_ETAG, frame=UNSELECTED)
    path = dirs["labels"] / VID / f"frame_{UNSELECTED}.axles.json"
    prelabel.write_text(json.dumps(prelabel_doc(axle_space="0;400;140")))
    store.reimport_prelabel(KEY, keep_axles=True)
    before = path.read_bytes()
    r = store.open(KEY, UNSELECTED, write=False)
    assert r.on_disk and r.doc.ground_truth.axle_space == "0;400;140"
    assert path.read_bytes() == before


def test_prelabel_import_keeps_reference_verbatim(store, prelabel):
    r = store.open(KEY)
    doc = r.doc
    assert doc.prelabel.document == json.loads(prelabel.read_bytes())
    assert doc.ground_truth.axle_space == AXLE_SPACE
    assert doc.ground_truth.weighing_data_id == 4711
    # sorted front to back, linked to their prelabel axle, depth filled by autodepth
    assert [a.y for a in doc.axles] == [9.12, 5.03, 3.7]
    assert [a.prelabel_index for a in doc.axles] == [1, 0, 2]
    assert all(abs(a.x_max - 2.01) < 0.03 for a in doc.axles)
    s = store.summary(KEY)
    assert s.label_state == "prelabeled" and s.gt_state == "match" and s.axle_count == 3


def test_summary_before_import(store, prelabel):
    store.rescan()
    s = store.summary(KEY)
    assert s.label_state == "prelabel_available" and s.has_prelabel and s.gt_state == "match"


def test_save_requires_current_etag(store, prelabel):
    doc = store.open(KEY).doc
    with pytest.raises(ConflictError):
        store.save(KEY, edit(doc), None)
    with pytest.raises(ConflictError):
        store.save(KEY, edit(doc), '"2000-01-01T00:00:00+00:00"')
    saved = store.save(KEY, edit(doc, radius=0.51), f'"{etag(doc)}"')
    assert all(a.radius == 0.51 for a in saved.axles)
    assert store.summary(KEY).label_state == "edited"
    with pytest.raises(ConflictError):  # old etag is no longer valid
        store.save(KEY, edit(doc), etag(doc))


def test_noop_save_does_not_write(store, prelabel):
    doc = store.open(KEY).doc
    assert store.save(KEY, edit(doc), etag(doc)).updated_at == doc.updated_at


def test_review_reset_on_axle_edit(store, prelabel):
    doc = store.open(KEY).doc
    doc = store.save(KEY, edit(doc, status="ok", comment="fine"), etag(doc))
    assert doc.review.status == "ok" and doc.review.reviewed_at is not None
    doc = store.save(KEY, edit(doc, status="ok", comment="fine", z=0.5), etag(doc))
    assert doc.review.status == "unreviewed" and doc.review.comment == "fine"
    # setting the status in the same save as an edit is an explicit review of the new axles
    doc = store.save(KEY, edit(doc, status="not_ok", z=0.52), etag(doc))
    assert doc.review.status == "not_ok"


def test_prelabel_index_validated(store, vehicle):
    doc = store.open(KEY).doc
    from axel_labler.model import LabelAxle

    bad = LabelAxle(type="axle", y=1, z=0.5, radius=0.5, x_min=1, x_max=2, prelabel_index=0)
    with pytest.raises(InvalidError):
        store.save(KEY, LabelEdit(axles=[bad], review=ReviewEdit(status="unreviewed")), etag(doc))


def test_lift_axles_excluded_from_gt(store, prelabel):
    doc = store.open(KEY).doc
    from axel_labler.model import LabelAxle

    lift = LabelAxle(type="lift_axle", y=7.0, z=0.7, radius=0.5, x_min=1.6, x_max=2.0)
    e = edit(doc)
    e.axles.append(lift)
    store.save(KEY, e, etag(doc))
    s = store.summary(KEY)
    assert s.gt_state == "match" and s.lift_axle_count == 1 and s.axle_count == 3


def test_updated_prelabel_and_reimport(store, prelabel):
    doc = store.open(KEY).doc
    store.save(KEY, edit(doc, status="ok"), etag(doc))
    newer = prelabel_doc(axle_space="0;410;133")
    newer["axles"] = newer["axles"][:2]
    prelabel.write_text(json.dumps(newer))
    store.rescan()
    assert store.summary(KEY).prelabel_updated
    r = store.open(KEY)
    assert r.prelabel_updated
    kept = store.reimport_prelabel(KEY, keep_axles=True).doc
    assert len(kept.axles) == 3 and all(a.prelabel_index is None for a in kept.axles)
    assert kept.ground_truth.axle_space == "0;410;133"
    replaced = store.reimport_prelabel(KEY, keep_axles=False)
    assert len(replaced.doc.axles) == 2 and not replaced.prelabel_updated
    assert replaced.doc.review.status == "unreviewed"


def test_invalid_prelabel_is_a_warning(store, vehicle, dirs):
    (dirs["prelabels"] / f"{vehicle}.prelabel.json").write_text('{"format": "nope"}')
    r = store.open(KEY)
    assert r.doc.prelabel is None and r.warnings
    store.rescan()
    assert store.summary(KEY).error


def test_prelabel_for_other_vehicle_rejected(store, vehicle, dirs):
    (dirs["prelabels"] / f"{vehicle}.prelabel.json").write_text(json.dumps(prelabel_doc("other")))
    assert store.open(KEY).warnings


def test_stale_pcd_and_accept(store, prelabel, dirs):
    doc = store.open(KEY).doc
    store.save(KEY, edit(doc, status="ok"), etag(doc))
    write_pcd(dirs["pcd"] / f"{VID}.pcd", make_points(seed=1))
    r = store.open(KEY)
    assert r.stale and store.summary(KEY).stale
    r = store.accept_pcd(KEY)
    assert not r.stale and r.doc.review.status == "unreviewed"


def test_ids_are_validated(store):
    for bad in ("../etc/passwd", ".hidden", "a/b", ""):
        with pytest.raises(NotFoundError):
            store.open(bad)


def test_index_cache_avoids_rereading(cfg, prelabel, monkeypatch):
    first = Store(cfg)
    first.startup()
    first.open(KEY)
    first.flush()  # as on shutdown: saves are spaced out
    second = Store(cfg)

    def boom(*_a, **_k):
        raise AssertionError("file re-read although unchanged")

    monkeypatch.setattr(second, "_read_label_info", boom)
    monkeypatch.setattr(second, "_read_prelabel_info", boom)
    monkeypatch.setattr(second, "_read_transform_info", boom)
    second.startup()
    assert second.summary(KEY).label_state == "prelabeled"


def test_index_cache_rereads_old_transform_infos(cfg, vehicle, dirs):
    transform = {"params": {}, "vehicle_class": "Bus", "speed": 61.5}
    (dirs["pcd"] / f"{vehicle}.transform.json").write_text(json.dumps(transform))
    first = Store(cfg)
    first.startup()
    # as cached before the weight, speed and source were read
    for entry in first._cache.data.values():
        if entry["info"].get("v") == store_module.TRANSFORM_INFO_VERSION:
            entry["info"] = {"vehicle_class": entry["info"]["vehicle_class"]}
    first._cache.dirty = True
    first.flush()
    second = Store(cfg)
    second.startup()
    assert second.summary(KEY).speed == 61.5


def test_cold_index_matches_warm(cfg, dirs):
    for i in range(40):
        vid = f"veh-{i:04d}"
        write_pcd(dirs["pcd"] / f"{vid}.pcd", make_points(seed=i))
        (dirs["prelabels"] / f"{vid}.prelabel.json").write_text(json.dumps(prelabel_doc(vid)))
    (dirs["prelabels"] / "veh-0003.prelabel.json").write_text("not json")
    cold = Store(cfg)
    cold.startup()
    cold.import_all()
    (dirs["cache"] / "index-cache.json").unlink()
    cold = Store(cfg)
    cold.startup()  # nothing cached: every label and prelabel is read (in parallel)
    warm = Store(cfg)
    warm.startup()
    assert cold.summaries() == warm.summaries()
    states = {s.id: (s.label_state, s.error is not None) for s in cold.summaries()}
    assert states[KEY] == ("prelabeled", False)
    assert states[f"{DAY}/veh-0003"] == ("none", True)


def test_import_all(store, prelabel, dirs):
    write_pcd(dirs["pcd"] / "veh-0002.pcd", make_points(seed=2))
    result = store.import_all()
    assert result["imported"] == 1 and result["failed"] == []
    assert store.summary(KEY).label_state == "prelabeled"
    assert store.summary(f"{DAY}/veh-0002").label_state == "none"


def test_import_all_in_chunks_as_open_would(cfg, dirs, monkeypatch):
    monkeypatch.setattr(store_module, "IMPORT_CHUNK", 3)
    keys = []
    for i in range(8):
        vid = f"veh-{i:04d}"
        write_pcd(dirs["pcd"] / f"{vid}.pcd", make_points(seed=i))
        (dirs["prelabels"] / f"{vid}.prelabel.json").write_text(json.dumps(prelabel_doc(vid)))
        keys.append(f"{DAY}/{vid}")
    # a prelabel without a PCD: not a vehicle of the list
    (dirs["prelabels"] / "veh-0099.prelabel.json").write_text(json.dumps(prelabel_doc("veh-0099")))
    # a label file made before its prelabel was there: it still awaits it
    pre = dirs["prelabels"] / "veh-0002.prelabel.json"
    raw = pre.read_bytes()
    pre.unlink()
    store = Store(cfg)
    store.startup()
    created = store.open(keys[2]).doc.created_at
    pre.write_bytes(raw)

    real_load = store._load_prelabel

    def broken_meanwhile(key):
        if key == (keys[5], None):
            raise InvalidError("prelabel file invalid: changed meanwhile")
        return real_load(key)

    monkeypatch.setattr(store, "_load_prelabel", broken_meanwhile)
    pcd_reads, writes = [], []
    real_read, real_write = Path.read_bytes, store_module.atomic_write_bytes

    def read(path):
        if path.suffix == ".pcd":
            pcd_reads.append(path.name)
        return real_read(path)

    def write(path, data):
        writes.append(path.name)
        real_write(path, data)

    monkeypatch.setattr(Path, "read_bytes", read)
    monkeypatch.setattr(store_module, "atomic_write_bytes", write)

    result = store.import_all()

    assert result["imported"] == 7
    error = "prelabel file invalid: changed meanwhile"
    assert result["failed"] == [{"id": keys[5], "frame_index": None, "error": error}]
    assert sorted(pcd_reads) == [f"veh-{i:04d}.pcd" for i in range(8)]  # each read once
    assert sum(n.endswith(".axles.json") for n in writes) == 7
    # the index cache after the rescan and at the end, not after every vehicle
    assert writes.count("index-cache.json") == 2
    assert store.read_doc(keys[2]).created_at == created
    states = {s.id: s.label_state for s in store.summaries()}
    assert states == {**{k: "prelabeled" for k in keys}, keys[5]: "prelabel_available"}

    # the doc is the one opening the vehicle makes
    imported = store.read_doc(keys[0])
    (dirs["labels"] / "veh-0000.axles.json").unlink()
    opened = store.open(keys[0]).doc
    ignore = {"created_at": True, "updated_at": True, "prelabel": {"imported_at"}}
    assert imported.model_dump(exclude=ignore) == opened.model_dump(exclude=ignore)


def test_import_leaves_an_item_changed_meanwhile(store, prelabel, monkeypatch):
    real_build = store._build_import

    def build_then_review(key, **kw):
        item = real_build(key, **kw)
        # meanwhile the vehicle is opened and reviewed (the import does not hold the lock)
        doc = store.open(KEY).doc
        store.save(KEY, edit(doc, "ok"), f'"{etag(doc)}"')
        return item

    monkeypatch.setattr(store, "_build_import", build_then_review)
    assert store.import_all() == {"imported": 0, "replaced": 0, "updated_left": 0, "failed": []}
    assert store.read_doc(KEY).review.status == "ok"
    assert store.summary(KEY).review_status == "ok"


def newer_prelabel(path: Path, vid: str = VID, **extra) -> None:
    """Rewrite the prelabel file as a better prelabeler would: other axles, another GT."""
    doc = prelabel_doc(vid, axle_space="0;410", **extra)
    doc["axles"] = doc["axles"][:2]
    path.write_text(json.dumps(doc))


def test_import_replaces_changed_prelabels_of_untouched_label_files(store, prelabel, dirs):
    store.import_all()
    old = store.read_doc(KEY)
    newer_prelabel(prelabel, ground_truth_incorrect={"reason": "2 axles found"})
    pcd = dirs["pcd"] / f"{VID}.pcd"
    write_pcd(pcd, make_points(seed=1))  # regenerated meanwhile
    assert store.import_all() == {"imported": 0, "replaced": 0, "updated_left": 1, "failed": []}
    assert store.read_doc(KEY) == old  # only on request
    assert store.summary(KEY).prelabel_updated

    result = store.import_all(replace_updated=True)

    assert result == {"imported": 0, "replaced": 1, "updated_left": 0, "failed": []}
    doc = store.read_doc(KEY)
    assert [a.y for a in doc.axles] == [9.12, 5.03]
    assert doc.prelabel.file_sha256 == sha256_file(prelabel)
    assert doc.ground_truth.axle_space == "0;410"
    assert doc.ground_truth_incorrect.by == "prelabeler"
    assert doc.ground_truth_incorrect.reason == "2 axles found"
    assert doc.pcd.sha256 == sha256_file(pcd)  # made anew, as importing into no file would
    assert doc.review.status == "unreviewed"
    s = store.summary(KEY)
    assert s.label_state == "prelabeled" and not s.prelabel_updated and not s.stale
    assert store.import_all(replace_updated=True)["replaced"] == 0  # nothing new


TOUCHES = {
    "ok": lambda d: edit(d, status="ok"),
    "not_ok": lambda d: edit(d, status="not_ok"),
    "comment": lambda d: edit(d, comment="smeared"),
    "edited": lambda d: edit(d, radius=0.45),
    "deleted": lambda d: LabelEdit(axles=[], review=ReviewEdit(status="unreviewed")),
    "uncertain": lambda d: edit(d, uncertain_axle=True),
    "checked": lambda d: edit(d).model_copy(update={"uncertain_checked": True}),
    "marked": lambda d: edit(d).model_copy(update={"ground_truth_incorrect": True}),
}


def test_import_leaves_label_files_touched_by_hand(cfg, dirs):
    keys = {}
    for i, name in enumerate(TOUCHES):
        vid = f"veh-{i:04d}"
        write_pcd(dirs["pcd"] / f"{vid}.pcd", make_points())
        independent = {"axle": False, "lift_axle": False}  # a person's mark keeps the review
        pre = prelabel_doc(vid, depends_on_ground_truth=independent)
        (dirs["prelabels"] / f"{vid}.prelabel.json").write_text(json.dumps(pre))
        keys[name] = f"{DAY}/{vid}"
    store = Store(cfg)
    store.startup()
    store.import_all()
    for name, key in keys.items():
        doc = store.read_doc(key)
        store.save(key, TOUCHES[name](doc), etag(doc))
    before = {k: store.read_doc(k) for k in keys.values()}
    assert before[keys["marked"]].review.status == "unreviewed"
    for key in keys.values():
        assert not store_module.replaceable(before[key]), key
        vid = key.split("/")[1]
        newer_prelabel(dirs["prelabels"] / f"{vid}.prelabel.json", vid)

    result = store.import_all(replace_updated=True)

    assert result == {"imported": 0, "replaced": 0, "updated_left": len(keys), "failed": []}
    assert {k: store.read_doc(k) for k in keys.values()} == before
    assert all(store.summary(k).prelabel_updated for k in keys.values())


def test_import_leaves_a_chosen_selected_frames_prelabel(store, prelabel, selected_frames, dirs):
    store.open(KEY)
    path = dirs["prelabels"] / VID / "selected_frames.prelabel.json"
    path.parent.mkdir()
    path.write_text(json.dumps(selected_prelabel_doc()))
    store.reimport_prelabel(KEY, keep_axles=False, selected_frames=True)
    newer_prelabel(prelabel)
    assert store.import_all(replace_updated=True)["replaced"] == 0
    doc = store.read_doc(KEY)
    assert store_module.from_selected_frames(doc) and not store_module.replaceable(doc)


def test_replace_checks_the_label_file_again(store, prelabel):
    doc = store.open(KEY).doc
    assert store._build_import((KEY, None), replace_updated=True).doc is None  # same file
    newer_prelabel(prelabel)
    assert store._build_import((KEY, None)).doc is None  # only on request
    assert store._build_import((KEY, None), replace_updated=True).replaced
    # reviewed since the rescan
    store.save(KEY, edit(doc, status="ok"), etag(doc))
    assert store._build_import((KEY, None), replace_updated=True).doc is None


def test_cli_replaces_updated_prelabels(store, prelabel, roots, caplog):
    store.import_all()
    newer_prelabel(prelabel)
    args = [f"--{n}-dir={roots[d]}" for n, d in (("pcd", "pcd"), ("labels", "labels"))]
    args += [f"--prelabel-dir={roots['prelabels']}", f"--cache-dir={roots['cache']}"]
    with caplog.at_level(logging.INFO):
        main(["import-prelabels", *args])
        assert "imported 0, replaced 0 prelabel(s)" in caplog.text
        assert "1 vehicle(s) keep an older prelabel" in caplog.text
        main(["import-prelabels", "--replace-updated", *args])
    assert "imported 0, replaced 1 prelabel(s)" in caplog.text
    assert len(store.read_doc(KEY).axles) == 2


def test_activity_steps_and_time_left(monkeypatch):
    now = [100.0]
    monkeypatch.setattr(store_module.time, "monotonic", lambda: now[0])
    act = store_module.Activity("import_prelabels", ["a", "b"])
    act.step_to("b", 100)
    assert act.as_dict()["step_index"] == 1 and act.as_dict()["eta_s"] is None
    act.done = 25
    now[0] += 1
    assert act.eta_s() is None  # too soon to tell
    now[0] += 9  # 25 of 100 in 10 s
    assert act.as_dict()["eta_s"] == 30.0 and act.left() == ", ~30 s left"
    act.done = 10
    assert act.left() == ", ~2 min left"
    act.step_to("not planned")
    assert act.as_dict()["step_index"] is None and act.as_dict()["eta_s"] is None


def test_rescan_steps_without_prelabels(cfg, vehicle):
    store = Store(dataclasses.replace(cfg, prelabel_dir=None))
    steps = store.rescan_steps()
    assert steps[0] == "listing PCD folders" and steps[-1] == "building the vehicle list"
    assert not [s for s in steps if "prelabel" in s]
    store.startup()
    assert [s.id for s in store.summaries()] == [KEY]


def test_health_reports_the_running_task(store, prelabel, monkeypatch):
    seen = []
    real_stat = store_module._stat

    def spy(entry):
        seen.append(store.health()["activity"])
        return real_stat(entry)

    monkeypatch.setattr(store_module, "_stat", spy)
    store.rescan()
    running = {(a["task"], a["step"], a["total"]) for a in seen}
    assert ("rescan", "checking prelabel files", 1) in running
    assert all(a["steps"] == store.rescan_steps() for a in seen)
    assert all(a["steps"][a["step_index"]] == a["step"] for a in seen)
    assert store.health()["activity"] is None
    assert store.health()["last_rescan_s"] >= 0
    seen.clear()
    store.import_all()  # its rescan reports as part of the import
    assert seen and {a["task"] for a in seen} == {"import_prelabels"}
    assert seen[0]["steps"] == [*store.rescan_steps(), "importing prelabels"]
    assert store.health()["activity"] is None


def test_raw_pcds_and_tmp_files_ignored(store, dirs, vehicle):
    write_pcd(dirs["pcd"] / f"{vehicle}_raw.pcd", make_points())
    (dirs["labels"] / f".{vehicle}.axles.json.tmp-123").write_text("garbage")
    store.rescan()
    assert [s.id for s in store.summaries()] == [KEY]


# --- single frames ------------------------------------------------------------------------------


def test_frames_listed_with_selection(store, frames, monkeypatch):
    listed = store.frames(KEY)
    assert [(s.frame_index, s.selected, s.has_pcd) for s in listed] == [
        (SELECTED, True, True),
        (UNSELECTED, False, True),
    ]
    assert all(s.id == KEY and s.day == DAY and s.label_state == "none" for s in listed)
    assert [s.point_count for s in listed] == [len(make_points())] * 2  # from the PCD headers
    assert store.frames(f"{DAY}/no-such-vehicle") == []

    # the counts are cached: the headers are not read again
    def unreadable(path):
        raise AssertionError(f"header read again: {path}")

    monkeypatch.setattr("axel_labler.store.read_point_count", unreadable)
    assert [s.point_count for s in store.frames(KEY)] == [len(make_points())] * 2
    assert store.summary(KEY, SELECTED).point_count == len(make_points())


def test_open_frame_writes_nothing_until_saved(store, prelabel, frames, dirs):
    r = store.open(KEY, SELECTED)
    doc = r.doc
    path = dirs["labels"] / VID / f"frame_{SELECTED}.axles.json"
    assert not r.exists and not path.exists()
    assert store.summary(KEY, SELECTED).label_state == "none"
    assert doc.vehicle_id == VID and doc.pcd.file == f"{KEY}/frame_{SELECTED}.pcd"
    assert doc.single_frame.frame_index == SELECTED and doc.single_frame.selected
    assert doc.single_frame.metadata == {"matrix": None, "point_count": 1}
    assert doc.frame.transform["params"]["yaw_deg"] == 90.0  # the frames' transform
    # no prelabel of its own: the aggregate's ground truth, no axles
    assert doc.prelabel is None and doc.axles == []
    assert doc.ground_truth.axle_space == AXLE_SPACE
    unselected = store.open(KEY, UNSELECTED).doc
    assert not unselected.single_frame.selected and unselected.single_frame.metadata is None
    # the aggregate's own label file is untouched by opening frames
    assert not (dirs["labels"] / f"{VID}.axles.json").exists()

    # the first save writes the file; only a save with the "new" ETag may create it
    with pytest.raises(NotFoundError):
        store.save(KEY, edit(doc, status="bad_data"), etag(doc), frame=SELECTED)
    saved = store.save(KEY, edit(doc, status="bad_data"), f'"{NEW_ETAG}"', frame=SELECTED)
    assert LabelDoc.model_validate_json(path.read_bytes()) == saved
    assert saved.review.status == "bad_data" and saved.ground_truth.axle_space == AXLE_SPACE
    assert store.open(KEY, SELECTED).exists
    with pytest.raises(ConflictError):  # created meanwhile (e.g. in another tab)
        store.save(KEY, edit(doc), NEW_ETAG, frame=SELECTED)


def test_frame_follows_aggregate_ground_truth(store, prelabel, frames):
    agg = store.open(KEY).doc
    agg = store.reimport_prelabel(KEY, keep_axles=True).doc
    assert store.open(KEY, SELECTED).doc.ground_truth.axle_space == AXLE_SPACE
    prelabel.write_text(json.dumps(prelabel_doc(axle_space="0;400;140")))
    store.reimport_prelabel(KEY, keep_axles=True)
    assert agg.ground_truth.axle_space == AXLE_SPACE
    assert store.open(KEY, SELECTED).doc.ground_truth.axle_space == "0;400;140"


def test_frame_save_and_aggregate_counts(store, frames):
    assert not store.open(KEY, SELECTED).exists
    from axel_labler.model import LabelAxle

    a = LabelAxle(type="axle", y=9.137, z=0.512, radius=0.5, x_min=1.62, x_max=2.01)
    e = LabelEdit(axles=[a], review=ReviewEdit(status="ok"))
    saved = store.save(KEY, e, NEW_ETAG, frame=SELECTED)
    assert saved.review.status == "ok" and len(saved.axles) == 1
    # a first save writes the file even when nothing differs from the shown doc
    blank = store.open(KEY, UNSELECTED).doc
    store.save(KEY, edit(blank), NEW_ETAG, frame=UNSELECTED)
    frame = store.summary(KEY, SELECTED)
    assert frame.frame_index == SELECTED and frame.selected and frame.review_status == "ok"
    assert frame.axle_count == 1 and frame.label_state == "edited"
    agg = store.summary(KEY)
    assert agg.frame_index is None and agg.frames_labeled == 2 and agg.frames_reviewed == 1
    assert agg.label_state == "none"  # the aggregate itself is not labeled
    store.rescan()
    assert store.summary(KEY).frames_labeled == 2
    assert [s.review_status for s in store.frames(KEY)] == ["ok", "unreviewed"]


def test_frame_label_without_pcd_is_listed(store, frames):
    doc = store.open(KEY, UNSELECTED).doc
    store.save(KEY, edit(doc, status="bad_data"), NEW_ETAG, frame=UNSELECTED)
    (frames / f"frame_{UNSELECTED}.pcd").unlink()
    listed = {s.frame_index: s for s in store.frames(KEY)}
    assert not listed[UNSELECTED].has_pcd and listed[SELECTED].has_pcd
    assert listed[UNSELECTED].point_count is None and listed[SELECTED].point_count > 0
    with pytest.raises(NotFoundError):
        store.open(KEY, UNSELECTED)
    with pytest.raises(NotFoundError):  # no PCD, no new label file
        store.save(KEY, edit(doc), NEW_ETAG, frame=SELECTED + 7)


def test_frame_points_and_depth(store, frames):
    pts = store.points(KEY, UNSELECTED)
    assert abs(pts[:, 1].max() - store.points(KEY)[:, 1].max() - SHIFT_Y) < 0.6
    fit = store.autodepth(KEY, WHEELS[0][0] + SHIFT_Y, WHEELS[0][1], WHEELS[0][2], UNSELECTED)
    assert abs(fit.x_max - TIRE_X[1]) < 0.03
    with pytest.raises(NotFoundError):
        store.points(KEY, 4242)
    with pytest.raises(NotFoundError):
        store.open(KEY, -1)


def test_frame_prelabel_auto_import(store, frames, dirs):
    d = dirs["prelabels"] / VID
    d.mkdir()
    pre = prelabel_doc(frame_index=SELECTED, axle_space="0;411;134")
    (d / f"frame_{SELECTED}.prelabel.json").write_text(json.dumps(pre))
    (d / f"frame_{UNSELECTED}.prelabel.json").write_text(json.dumps(prelabel_doc()))
    store.rescan()
    listed = {s.frame_index: s for s in store.frames(KEY)}
    assert listed[SELECTED].label_state == "prelabel_available"
    assert listed[UNSELECTED].error and "frame_index" in listed[UNSELECTED].error
    result = store.import_all()
    assert result["imported"] == 1  # only the frame; the aggregate has no prelabel
    assert [f["frame_index"] for f in result["failed"]] == []
    doc = store.read_doc(KEY, SELECTED)
    assert doc.prelabel.document["frame_index"] == SELECTED and len(doc.axles) == 3
    assert doc.ground_truth.axle_space == "0;411;134"  # its own, not the aggregate's
    assert store.open(KEY, UNSELECTED).warnings  # mismatching frame_index


def test_aggregate_prelabel_with_frame_index_rejected(store, vehicle, dirs):
    path = dirs["prelabels"] / f"{vehicle}.prelabel.json"
    path.write_text(json.dumps(prelabel_doc(frame_index=1)))
    assert store.open(KEY).warnings


def test_frame_stale_and_accept(store, frames):
    doc = store.open(KEY, SELECTED).doc
    store.save(KEY, edit(doc, status="bad_data"), NEW_ETAG, frame=SELECTED)
    write_pcd(frames / f"frame_{SELECTED}.pcd", make_points(seed=8))
    (frames / "vehicle.json").write_text(json.dumps({"selected_frame_ids": []}))
    r = store.open(KEY, SELECTED)
    assert r.stale and r.doc.single_frame.selected
    r = store.accept_pcd(KEY, SELECTED)
    assert not r.stale and r.doc.review.status == "unreviewed"
    assert not r.doc.single_frame.selected


# --- bad data -------------------------------------------------------------------------------------


def test_bad_data_survives_axle_edits(store, prelabel):
    doc = store.open(KEY).doc
    doc = store.save(KEY, edit(doc, status="bad_data", comment="smeared"), etag(doc))
    assert doc.review.status == "bad_data" and doc.review.reviewed_at is not None
    doc = store.save(KEY, edit(doc, status="bad_data", comment="smeared", z=0.5), etag(doc))
    assert doc.review.status == "bad_data" and doc.axles[0].z == 0.5
    assert store.summary(KEY).review_status == "bad_data"


def test_accept_pcd_resets_bad_data(store, prelabel, dirs):
    doc = store.open(KEY).doc
    store.save(KEY, edit(doc, status="bad_data"), etag(doc))
    write_pcd(dirs["pcd"] / f"{VID}.pcd", make_points(seed=1))
    assert store.accept_pcd(KEY).doc.review.status == "unreviewed"


# --- uncertain axles ------------------------------------------------------------------------------


def mark_first(doc, **marks):
    """An edit of `doc` with its first axle marked."""
    e = edit(doc)
    e.axles[0] = e.axles[0].model_copy(update=marks)
    return e


def test_uncertain_marks_are_saved_and_counted(store, prelabel, dirs):
    doc = store.open(KEY).doc
    assert not doc.axles[0].uncertain_axle and not doc.axles[0].uncertain_lift
    doc = store.save(KEY, mark_first(doc, uncertain_axle=True, uncertain_lift=True), etag(doc))
    assert doc.axles[0].uncertain_axle and doc.axles[0].uncertain_lift
    on_disk = json.loads((dirs["labels"] / f"{VID}.axles.json").read_bytes())
    assert on_disk["axles"][0]["uncertain_axle"] is True
    assert on_disk["axles"][1]["uncertain_lift"] is False
    s = store.summary(KEY)
    assert (s.uncertain_axle_count, s.uncertain_lift_count) == (1, 1)
    # a mark is not the prelabel's: edited, and no longer untouched
    assert s.label_state == "edited" and not store_module.untouched(doc)
    assert s.gt_state == "match"  # the GT comparison ignores the marks


def test_uncertain_mark_resets_ok_like_any_axle_edit(store, prelabel):
    doc = store.open(KEY).doc
    doc = store.save(KEY, edit(doc, status="ok"), etag(doc))
    doc = store.save(KEY, mark_first(doc, uncertain_axle=True), etag(doc))
    assert doc.review.status == "unreviewed"
    # with a verdict in the same save, it stays
    e = mark_first(doc, uncertain_lift=True)
    e.review = ReviewEdit(status="ok")
    doc = store.save(KEY, e, etag(doc))
    assert doc.review.status == "ok" and doc.axles[0].uncertain_lift


def test_uncertain_checked_stamp(store, prelabel):
    doc = store.open(KEY).doc
    assert doc.uncertain_checked_at is None and not store.summary(KEY).uncertain_checked
    doc = store.save(KEY, edit(doc, status="ok"), etag(doc))
    # a verdict without changes that checks the axles writes the stamp
    e = edit(doc)
    e.uncertain_checked = True
    checked = store.save(KEY, e, etag(doc))
    assert checked.uncertain_checked_at is not None and checked.updated_at > doc.updated_at
    assert store.summary(KEY).uncertain_checked
    # checking again keeps the first stamp and writes nothing
    e = edit(checked)
    e.uncertain_checked = True
    again = store.save(KEY, e, etag(checked))
    assert again.uncertain_checked_at == checked.uncertain_checked_at
    assert again.updated_at == checked.updated_at
    # null keeps it, false removes it
    kept = store.save(KEY, edit(again, comment="x"), etag(again))
    assert kept.uncertain_checked_at == checked.uncertain_checked_at
    e = edit(kept, comment="x")
    e.uncertain_checked = False
    removed = store.save(KEY, e, etag(kept))
    assert removed.uncertain_checked_at is None and not store.summary(KEY).uncertain_checked


def test_new_axles_or_pcd_clear_the_check(store, prelabel, dirs):
    doc = store.open(KEY).doc
    e = mark_first(doc, uncertain_axle=True)
    e.uncertain_checked = True
    doc = store.save(KEY, e, etag(doc))
    assert doc.uncertain_checked_at is not None
    # re-importing the prelabel replaces the axles (and their marks): not checked any more
    doc = store.reimport_prelabel(KEY, keep_axles=False).doc
    assert doc.uncertain_checked_at is None and not any(a.uncertain_axle for a in doc.axles)
    e = edit(doc)
    e.uncertain_checked = True
    doc = store.save(KEY, e, etag(doc))
    write_pcd(dirs["pcd"] / f"{VID}.pcd", make_points(seed=1))
    assert store.accept_pcd(KEY).doc.uncertain_checked_at is None


def test_label_file_without_marks_is_still_valid(store, prelabel, dirs):
    store.open(KEY)
    path = dirs["labels"] / f"{VID}.axles.json"
    data = json.loads(path.read_bytes())
    for a in data["axles"]:
        del a["uncertain_axle"], a["uncertain_lift"]
    del data["uncertain_checked_at"]
    doc = LabelDoc.model_validate(data)
    assert not any(a.uncertain_axle or a.uncertain_lift for a in doc.axles)
    assert doc.uncertain_checked_at is None


# --- vehicle class --------------------------------------------------------------------------------


TRANSFORM_FIELDS = ("vehicle_class", "total_weight", "speed", "data_source_identifier")


def transform_fields(s) -> tuple:
    return tuple(getattr(s, f) for f in TRANSFORM_FIELDS)


def test_vehicle_class_from_transform(cfg, dirs, vehicle, frames):
    transform = {
        "params": {},
        "config": {},
        "vehicle_class": "LkwAnh",
        "speed": 37.4,
        "total_weight": 18250,
        "data_source_identifier": "site-a",
    }
    (dirs["pcd"] / f"{vehicle}.transform.json").write_text(json.dumps(transform))
    other = {"params": {}, "vehicle_class": None, "speed": "fast", "total_weight": True}
    for vid, content in [
        ("veh-0002", json.dumps(other | {"data_source_identifier": 7})),
        ("veh-0003", "not json"),
        ("veh-0004", None),
    ]:
        write_pcd(dirs["pcd"] / f"{vid}.pcd", make_points())
        if content is not None:
            (dirs["pcd"] / f"{vid}.transform.json").write_text(content)
    store = Store(cfg)
    store.startup()
    fields = {s.id: transform_fields(s) for s in store.summaries()}
    want = ("LkwAnh", 18250.0, 37.4, "site-a")
    unknown = (None,) * 4  # missing, unreadable or of another type
    assert fields == {KEY: want} | {f"{DAY}/veh-000{i}": unknown for i in (2, 3, 4)}
    assert store.summaries()[2].error is None  # an unreadable transform.json is no error
    assert {transform_fields(f) for f in store.frames(KEY)} == {want}
    assert transform_fields(store.summary(KEY, SELECTED)) == want

    # read again on rescan once the file changed
    transform["vehicle_class"] = "Sattelkraftfahrzeuge"
    (dirs["pcd"] / f"{vehicle}.transform.json").write_text(json.dumps(transform))
    store.rescan()
    assert store.summary(KEY).vehicle_class == "Sattelkraftfahrzeuge"


# --- selected_frames.pcd and its prelabel ------------------------------------------------------


def test_selected_points(store, selected_frames):
    points, index = store.selected_points(KEY)
    n = len(make_points())
    assert len(points) == len(index) == 2 * n
    assert set(index[:n]) == {SELECTED} and set(index[n:]) == {OTHER_SELECTED}
    # not a single frame of its own
    assert [f.frame_index for f in store.frames(KEY)] == [SELECTED, UNSELECTED]


def test_selected_points_missing_or_without_frame_index(store, frames):
    with pytest.raises(NotFoundError):
        store.selected_points(KEY)
    write_pcd(frames / "selected_frames.pcd", make_points())  # no frame_index field
    with pytest.raises(InvalidError):
        store.selected_points(KEY)


def test_selected_prelabel(store, prelabel, selected_frames, dirs):
    assert store.selected_prelabel(KEY) == (None, [])
    path = dirs["prelabels"] / VID / "selected_frames.prelabel.json"
    path.parent.mkdir()
    path.write_text(json.dumps(selected_prelabel_doc(sha256_file(selected_frames))))
    doc, warnings = store.selected_prelabel(KEY)
    assert warnings == [] and [a.y for a in doc.axles] == [9.15, 5.0]

    # compared only: neither imported nor listed, the aggregate keeps its own prelabel
    opened = store.open(KEY).doc
    assert len(opened.prelabel.document["axles"]) == 3
    store.rescan()
    assert store.summary(KEY).error is None
    assert [f.frame_index for f in store.frames(KEY)] == [SELECTED, UNSELECTED]

    path.write_text(json.dumps(selected_prelabel_doc("0" * 64)))
    doc, warnings = store.selected_prelabel(KEY)
    assert doc is not None and "another version" in warnings[0]

    path.write_text(json.dumps(selected_prelabel_doc(frame_index=SELECTED)))
    doc, warnings = store.selected_prelabel(KEY)
    assert doc is None and warnings[0].startswith("selected-frames prelabel frame_index")


def test_use_selected_prelabel(store, prelabel, selected_frames, dirs):
    store.open(KEY)  # imports the aggregate's own prelabel
    with pytest.raises(NotFoundError):
        store.reimport_prelabel(KEY, False, selected_frames=True)
    path = dirs["prelabels"] / VID / "selected_frames.prelabel.json"
    path.parent.mkdir()
    path.write_text(json.dumps(selected_prelabel_doc(sha256_file(selected_frames))))

    r = store.reimport_prelabel(KEY, False, selected_frames=True)
    assert r.doc.prelabel.document["pcd"]["file"] == "selected_frames.pcd"
    assert [(a.y, a.prelabel_index) for a in r.doc.axles] == [(9.15, 0), (5.0, 1)]
    assert all(a.x_max - a.x_min > 0.1 for a in r.doc.axles)  # depth fitted on the points
    # in use and unchanged: nothing to re-import, no warning about another PCD version
    assert not r.prelabel_updated and r.warnings == []
    assert store.summary(KEY).label_state == "prelabeled"
    store.rescan()
    assert not store.summary(KEY).prelabel_updated

    # a changed selected-frames prelabel is reported when the aggregate is opened
    changed = selected_prelabel_doc(sha256_file(selected_frames), tool_meta={"run": 2})
    path.write_text(json.dumps(changed))
    assert store.open(KEY).prelabel_updated
    # the imported one no longer matches a regenerated selected_frames.pcd
    points = make_points(seed=9)
    write_pcd(selected_frames, points, np.full(len(points), SELECTED))
    assert any("selected_frames.pcd" in w for w in store.open(KEY).warnings)

    # back to the aggregate's own prelabel
    r = store.reimport_prelabel(KEY, False)
    assert r.doc.prelabel.document["pcd"]["file"] == f"{VID}.pcd" and len(r.doc.axles) == 3
    with pytest.raises(InvalidError):
        store.reimport_prelabel(KEY, False, frame=SELECTED, selected_frames=True)


# --- day folders ----------------------------------------------------------------------------------


def test_same_id_on_two_days_is_two_vehicles(store, prelabel, roots, dirs):
    other_key = f"2000-01-02/{VID}"
    (roots["pcd"] / "2000-01-02").mkdir()
    write_pcd(roots["pcd"] / f"{other_key}.pcd", make_points())
    store.rescan()
    assert [(s.id, s.day, s.label_state) for s in store.summaries()] == [
        (KEY, DAY, "prelabel_available"),
        (other_key, "2000-01-02", "none"),  # the prelabel is in the other day folder
    ]
    opened = store.open(other_key).doc
    doc = store.save(other_key, edit(opened, status="bad_data"), etag(opened))
    assert doc.vehicle_id == VID and doc.pcd.file == f"{other_key}.pcd"
    assert (roots["labels"] / "2000-01-02" / f"{VID}.axles.json").is_file()
    assert store.summary(other_key).review_status == "bad_data"
    assert store.summary(KEY).review_status == "unreviewed"


def test_only_day_folders_count(cfg, roots, dirs, vehicle):
    write_pcd(roots["pcd"] / "veh-0009.pcd", make_points())  # the old flat layout: ignored
    (roots["pcd"] / "notes").mkdir()
    (roots["labels"] / "veh-0009.axles.json").write_text("{}")
    store = Store(cfg)
    store.startup()
    assert [s.id for s in store.summaries()] == [KEY]
    assert store.health()["day_folders"] == 1 and store.health()["pcd_count"] == 1
    with pytest.raises(NotFoundError):
        store.open("veh-0009")


def test_old_label_file_gets_the_day_on_save(store, prelabel, dirs):
    doc = store.open(KEY).doc
    path = dirs["labels"] / f"{VID}.axles.json"
    old = json.loads(path.read_text())
    old["pcd"]["file"] = f"{VID}.pcd"  # written before the day folders
    path.write_text(json.dumps(old))
    store.rescan()
    doc = store.open(KEY).doc
    assert doc.pcd.file == f"{VID}.pcd"  # opening alone does not rewrite the file
    saved = store.save(KEY, edit(doc, status="ok"), etag(doc))
    assert saved.pcd.file == f"{KEY}.pcd"
    assert json.loads(path.read_text())["pcd"]["file"] == f"{KEY}.pcd"
