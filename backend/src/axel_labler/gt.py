"""Ground-truth axle spacing: parsing and comparison (no database access).

Convention (see docs/label-format.md): axle_space holds one value per axle on the ground, in cm.
values[1:] are the gaps between consecutive regular axles, front to back; the meaning of values[0]
is unknown and it is not used. Raised lift axles are not part of the ground truth.

The ground truth can be marked incorrect (`ground_truth_incorrect` of the aggregate's label file),
by the prelabeler or a person; see `apply_gt_mark`.
"""

from dataclasses import dataclass
from datetime import datetime
from typing import Any

from pydantic import BaseModel

from axel_labler.model import GroundTruth, GtIncorrect, GtState, LabelDoc, Review


@dataclass
class GapRow:
    index: int  # gap between regular axle `index` and `index + 1` (0-based, front to back)
    gt_m: float | None
    measured_m: float | None
    delta_m: float | None
    ok: bool | None


def parse(axle_space: str) -> list[float]:
    """';'-separated centimetres -> floats. Raises ValueError for anything else."""
    tokens = [t.strip() for t in axle_space.split(";")]
    values = [float(t) for t in tokens if t]
    if not values:
        raise ValueError("empty axle_space")
    return values


def compare(
    gt: GroundTruth | None, regular_y: list[float], tol_m: float
) -> tuple[GtState, list[GapRow]]:
    """Compare GT gaps with the measured gaps of the regular axles (any order of regular_y)."""
    if gt is None or gt.axle_space is None:
        return "missing", []
    try:
        values = parse(gt.axle_space)
    except ValueError:
        return "invalid", []
    ys = sorted(regular_y, reverse=True)
    gt_gaps = [v / 100 for v in values[1:]]
    measured = [ys[i] - ys[i + 1] for i in range(len(ys) - 1)]
    rows = []
    for i in range(max(len(gt_gaps), len(measured))):
        g = gt_gaps[i] if i < len(gt_gaps) else None
        m = measured[i] if i < len(measured) else None
        d = m - g if g is not None and m is not None else None
        rows.append(GapRow(i, g, m, d, None if d is None else abs(d) <= tol_m))
    if len(ys) != len(values):
        return "count_mismatch", rows
    if any(r.ok is False for r in rows):
        return "gap_mismatch", rows
    return "match", rows


def depends_on_gt(value: Any) -> bool:
    """`depends_on_ground_truth` of a prelabel: true if the axles of any type were placed using
    the GT spacing; unknown (null or missing) counts as dependent."""
    if isinstance(value, BaseModel):
        value = value.model_dump()
    if not isinstance(value, dict):
        return True
    return bool(value.get("axle")) or bool(value.get("lift_axle"))


def prelabel_depends_on_gt(document: dict[str, Any] | None) -> bool:
    """The imported prelabel (`prelabel.document`, None without one) depends on the GT."""
    return document is not None and depends_on_gt(document.get("depends_on_ground_truth"))


def has_gt(doc: LabelDoc) -> bool:
    return doc.ground_truth is not None and doc.ground_truth.axle_space is not None


def apply_gt_mark(doc: LabelDoc, mark: bool, now: datetime, not_ok_rule: bool = True) -> bool:
    """A person marks the ground truth incorrect (`mark`) or removes the mark; True if the doc
    changed.

    Marking keeps an existing mark (the prelabeler's stays the prelabeler's). Unless the person
    had marked it already, the Not-OK rule applies (`not_ok_rule`): if the imported prelabel
    placed its axles using the GT spacing, unreviewed or OK labels become Not OK (they follow the
    wrong spacing). Bad data and Not OK stay. Raises ValueError if there is no GT to mark.
    """
    cur = doc.ground_truth_incorrect
    if not mark:
        doc.ground_truth_incorrect = None
        return cur is not None
    if not has_gt(doc):
        raise ValueError("there is no ground truth to mark incorrect")
    if cur is not None and cur.by == "user":
        return False
    changed = False
    if cur is None:
        doc.ground_truth_incorrect = GtIncorrect(by="user", at=now)
        changed = True
    document = doc.prelabel.document if doc.prelabel else None
    review = doc.review
    if not_ok_rule and review.status in ("unreviewed", "ok") and prelabel_depends_on_gt(document):
        doc.review = Review(status="not_ok", comment=review.comment, reviewed_at=now)
        changed = True
    return changed
