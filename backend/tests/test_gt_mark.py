"""The ground-truth mark (`ground_truth_incorrect`), the Not-OK rule and the bulk edit."""

import json
from datetime import UTC, datetime

import pytest
from conftest import AXLE_SPACE, DAY, KEY, SELECTED, VID, make_points, prelabel_doc, write_pcd
from fastapi.testclient import TestClient
from pydantic import ValidationError

from axel_labler.export import run_export, run_import
from axel_labler.gt import apply_gt_mark, depends_on_gt, prelabel_depends_on_gt
from axel_labler.model import BulkEdit, LabelEdit, PrelabelDoc, ReviewEdit
from axel_labler.server import create_app
from axel_labler.store import NEW_ETAG, InvalidError, Store, etag, remove_text, untouched

OTHER = "veh-0002"
OTHER_KEY = f"{DAY}/{OTHER}"
NOW = datetime(2000, 1, 2, tzinfo=UTC)
INDEPENDENT = {"axle": False, "lift_axle": False}


def write_prelabel(dirs, vid=VID, **extra):
    path = dirs["prelabels"] / f"{vid}.prelabel.json"
    path.write_text(json.dumps(prelabel_doc(vid, **extra)))
    return path


def save(store, key, status=None, comment=None, mark=None, frame=None):
    r = store.open(key, frame)
    doc = r.doc
    review = ReviewEdit(
        status=status or doc.review.status,
        comment=doc.review.comment if comment is None else comment,
    )
    edit = LabelEdit(axles=doc.axles, review=review, ground_truth_incorrect=mark)
    return store.save(key, edit, etag(doc) if r.exists else NEW_ETAG, frame)


def test_depends_on_gt():
    assert depends_on_gt(None) is True  # unknown counts as dependent
    assert depends_on_gt({"axle": False, "lift_axle": True}) is True
    assert depends_on_gt(INDEPENDENT) is False
    assert prelabel_depends_on_gt(None) is False  # no prelabel: labeled by hand
    assert prelabel_depends_on_gt({"axles": []}) is True
    assert prelabel_depends_on_gt({"depends_on_ground_truth": INDEPENDENT}) is False


def test_claim_needs_a_ground_truth():
    doc = prelabel_doc(ground_truth_incorrect={"reason": "x"})
    PrelabelDoc.model_validate(doc)
    with pytest.raises(ValidationError):
        PrelabelDoc.model_validate({**doc, "ground_truth": None})
    with pytest.raises(ValidationError):
        PrelabelDoc.model_validate(prelabel_doc(depends_on_ground_truth={"axle": True}))


def test_prelabel_claim_goes_to_the_aggregate(store, vehicle, frames, dirs):
    write_prelabel(dirs, ground_truth_incorrect={"reason": "5 axles found"})
    store.rescan()
    s = store.summary(KEY)  # not imported yet: the claim of the prelabel file
    assert s.label_state == "prelabel_available"
    assert (s.gt_state, s.gt_incorrect, s.gt_incorrect_reason) == (
        "incorrect",
        "prelabeler",
        "5 axles found",
    )
    doc = store.open(KEY).doc
    mark = doc.ground_truth_incorrect
    created = datetime(2000, 1, 1, 10, tzinfo=UTC)  # the prelabel's created_at
    assert (mark.by, mark.reason, mark.at) == ("prelabeler", "5 axles found", created)
    assert doc.review.status == "unreviewed"  # the prelabeler never reviews
    assert store.summary(KEY).gt_incorrect == "prelabeler"
    # a single frame shows its vehicle's mark; it is set on the vehicle only
    frame = store.open(KEY, SELECTED)
    assert frame.doc.ground_truth_incorrect is None
    assert store.summary(KEY, SELECTED).gt_state == "incorrect"
    with pytest.raises(InvalidError):
        save(store, KEY, mark=True, frame=SELECTED)


def test_marking_sets_not_ok_if_the_prelabel_depends_on_the_gt(store, prelabel):
    doc = save(store, KEY, status="ok")
    assert doc.review.status == "ok"
    doc = save(store, KEY, mark=True)
    assert doc.ground_truth_incorrect.by == "user"
    assert doc.review.status == "not_ok" and doc.review.reviewed_at is not None
    s = store.summary(KEY)
    assert (s.gt_state, s.gt_incorrect, s.review_status) == ("incorrect", "user", "not_ok")
    assert not untouched(doc)
    # removing the mark leaves the review
    doc = save(store, KEY, mark=False)
    assert doc.ground_truth_incorrect is None and doc.review.status == "not_ok"
    assert store.summary(KEY).gt_state == "match"
    # an explicit status in the same edit wins
    doc = save(store, KEY, status="ok", mark=True)
    assert doc.review.status == "ok" and doc.ground_truth_incorrect.by == "user"
    # marking again changes nothing
    tag = etag(doc)
    assert etag(save(store, KEY, mark=True)) == tag


def test_marking_leaves_the_status_if_the_prelabel_is_independent(store, vehicle, dirs):
    write_prelabel(dirs, depends_on_ground_truth=INDEPENDENT)
    assert store.open(KEY).doc.prelabel is not None
    assert store.summary(KEY).prelabel_depends_on_gt is False
    doc = save(store, KEY, mark=True)
    assert doc.review.status == "unreviewed" and doc.ground_truth_incorrect.by == "user"


def test_bad_data_stays_bad_data(store, prelabel):
    doc = store.open(KEY).doc
    doc.review = doc.review.model_copy(update={"status": "bad_data"})
    assert apply_gt_mark(doc, True, NOW)
    assert doc.review.status == "bad_data" and doc.ground_truth_incorrect.at == NOW


def test_no_ground_truth_to_mark(store, vehicle):
    with pytest.raises(InvalidError):
        save(store, KEY, mark=True)


def test_apply_gt_mark_on_a_prelabeler_mark(store, vehicle, dirs):
    write_prelabel(dirs, ground_truth_incorrect={"reason": "r"})
    doc = store.open(KEY).doc
    # a person confirms: the mark stays the prelabeler's, the rule applies
    assert apply_gt_mark(doc, True, NOW)
    assert doc.ground_truth_incorrect.by == "prelabeler" and doc.review.status == "not_ok"
    assert apply_gt_mark(doc, False, NOW) and doc.ground_truth_incorrect is None


def test_reimport_keeps_a_persons_mark_while_the_gt_stays(store, vehicle, dirs):
    write_prelabel(dirs, ground_truth_incorrect={"reason": "r"})
    store.open(KEY)
    save(store, KEY, mark=False)
    save(store, KEY, mark=True)
    # a new prelabel without a claim: the person's mark stays
    write_prelabel(dirs, tool_meta={"run": 2})
    doc = store.reimport_prelabel(KEY, keep_axles=False).doc
    assert doc.ground_truth_incorrect.by == "user"
    # the spacing changed (the database was fixed): the mark was for the old one
    write_prelabel(dirs, axle_space="0;411;140")
    doc = store.reimport_prelabel(KEY, keep_axles=False).doc
    assert doc.ground_truth_incorrect is None
    # a prelabeler mark follows the prelabel
    write_prelabel(dirs, axle_space="0;411;140", ground_truth_incorrect={"reason": "again"})
    doc = store.reimport_prelabel(KEY, keep_axles=False).doc
    assert doc.ground_truth_incorrect.reason == "again"
    write_prelabel(dirs, axle_space="0;411;140")
    assert store.reimport_prelabel(KEY, keep_axles=False).doc.ground_truth_incorrect is None


def test_summary_fields(store, prelabel):
    doc = save(store, KEY, status="bad_data", comment="smeared")
    s = store.summary(KEY)
    assert (s.review_comment, s.reviewed_at) == ("smeared", doc.review.reviewed_at)
    assert s.gt_axle_space == AXLE_SPACE and s.prelabel_depends_on_gt is True
    assert s.gt_incorrect is None and s.gt_incorrect_reason == ""


def test_cached_infos_of_an_older_version_are_read_again(cfg, prelabel):
    first = Store(cfg)
    first.startup()
    first.open(KEY)
    first.flush()
    path = cfg.cache_dir / "index-cache.json"
    data = json.loads(path.read_text())
    for entry in data.values():
        entry["info"].pop("v", None)
    path.write_text(json.dumps(data))
    second = Store(cfg)
    read = []
    real = second._read_label_info

    def counted(p, key=None):
        read.append(p)
        return real(p, key)

    second._read_label_info = counted
    second.startup()
    assert len(read) == 1 and second.summary(KEY).label_state == "prelabeled"


def test_remove_text():
    assert remove_text("Rain; Incorrect GT", "incorrect gt") == "Rain"
    assert remove_text("Incorrect GT; Rain", "Incorrect GT") == "Rain"
    assert remove_text("Incorrect GT", "Incorrect GT") == ""
    assert remove_text("Rain", "Incorrect GT") == "Rain"


def test_bulk_edit(store, prelabel, dirs):
    write_pcd(dirs["pcd"] / f"{OTHER}.pcd", make_points(seed=2))
    write_prelabel(dirs, OTHER)  # no label file yet
    write_pcd(dirs["pcd"] / "veh-0003.pcd", make_points(seed=3))  # no prelabel, no GT
    store.rescan()
    save(store, KEY, status="bad_data", comment="Rain; Incorrect GT")
    edit = BulkEdit(
        ids=[KEY, OTHER_KEY, f"{DAY}/veh-0003", KEY],
        comment_remove="incorrect gt",
        review_status="unreviewed",
        ground_truth_incorrect=True,
    )
    result = store.bulk_edit(edit)
    assert (result.changed, result.unchanged) == (2, 0)
    assert [(f.id, "no ground truth" in f.error) for f in result.failed] == [
        (f"{DAY}/veh-0003", True)
    ]
    assert {s.id for s in result.summaries} == {KEY, OTHER_KEY}
    doc = store.read_doc(KEY)
    assert doc.review.comment == "Rain" and doc.review.status == "not_ok"
    assert doc.ground_truth_incorrect.by == "user"
    other = store.read_doc(OTHER_KEY)  # made as on opening it: with its prelabel
    assert other.prelabel is not None and other.review.status == "not_ok"
    assert store.summary(OTHER_KEY).label_state == "prelabeled"
    # again: nothing to change
    again = store.bulk_edit(BulkEdit(ids=[KEY, OTHER_KEY], ground_truth_incorrect=True))
    assert (again.changed, again.unchanged, again.failed) == (0, 2, [])
    removed = store.bulk_edit(BulkEdit(ids=[KEY], ground_truth_incorrect=False, comment_set=""))
    assert removed.changed == 1
    doc = store.read_doc(KEY)
    assert doc.ground_truth_incorrect is None and doc.review.comment == ""


def test_bulk_edit_validation():
    with pytest.raises(ValidationError):
        BulkEdit(ids=[KEY])  # nothing to change
    with pytest.raises(ValidationError):
        BulkEdit(ids=[], review_status="ok")
    with pytest.raises(ValidationError):
        BulkEdit(ids=[KEY], comment_remove="a", comment_set="b")


def test_bulk_edit_api(cfg, prelabel):
    app = create_app(cfg)
    assert app.state.store.ready.wait(10)
    client = TestClient(app)
    r = client.post("/api/vehicles/bulk-edit", json={"ids": [KEY], "review_status": "ok"})
    assert r.status_code == 200
    body = r.json()
    assert body["changed"] == 1 and body["summaries"][0]["review_status"] == "ok"
    bad = client.post("/api/vehicles/bulk-edit", json={"ids": ["x"], "review_status": "ok"})
    assert bad.status_code == 200 and bad.json()["failed"][0]["id"] == "x"
    assert client.post("/api/vehicles/bulk-edit", json={"ids": [KEY]}).status_code == 422
    v = client.get("/api/vehicles").json()[0]
    assert v["gt_axle_space"] == AXLE_SPACE and v["gt_incorrect"] is None


def test_import_of_an_export_takes_a_persons_mark_over(cfg, prelabel, dirs, tmp_path):
    store = Store(cfg)
    store.startup()
    assert save(store, KEY, mark=True).review.status == "not_ok"
    save(store, KEY, status="ok")  # e.g. after checking the axles by eye
    _manifest, folder = run_export(store, ["ok"])
    write_pcd(dirs["pcd"] / f"{VID}.pcd", make_points(seed=11))  # the PCD was made again
    labels = tmp_path / "labels-new"
    labels.mkdir()
    fresh = Store(cfg.with_overrides(labels_dir=labels))
    fresh.startup()
    report = run_import(fresh, folder)
    assert (report.labels, report.reviews, report.skipped) == (0, 1, [])
    doc = fresh.read_doc(KEY)
    assert doc.ground_truth_incorrect.by == "user" and doc.review.status == "unreviewed"
    assert fresh.summary(KEY).gt_state == "incorrect"
