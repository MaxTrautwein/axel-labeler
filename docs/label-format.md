# Axle label format (`axel-labels`, version 1)

This document specifies the label files written by **axel-labler** and the manifest written by its
export. It is the contract for every application that consumes the labels.

| Artifact | File | JSON Schema |
|---|---|---|
| Label file, one per vehicle (aggregate) and per labeled single frame | `<day>/<vehicle_id>.axles.json`, `<day>/<vehicle_id>/frame_<n>.axles.json` | [`schema/axel-labels.v1.schema.json`](schema/axel-labels.v1.schema.json) |
| Export manifest (version 2) | `manifest.json` | [`schema/axel-labels-export.v2.schema.json`](schema/axel-labels-export.v2.schema.json) |
| Prelabel input (embedded copy) | see [prelabel-format.md](prelabel-format.md) | [`schema/axel-prelabel.v1.schema.json`](schema/axel-prelabel.v1.schema.json) |
| Vehicle-class proposal (embedded copy) | see [vehicle-class-format.md](vehicle-class-format.md) | [`schema/axel-vehicle-class.v1.schema.json`](schema/axel-vehicle-class.v1.schema.json) |

Examples: [`examples/example.axles.json`](examples/example.axles.json) (aggregate),
[`examples/example.frame.axles.json`](examples/example.frame.axles.json) (single frame),
[`examples/example.manifest.json`](examples/example.manifest.json).

All files are UTF-8 JSON. Timestamps are ISO 8601 in UTC (`2000-01-01T10:00:00Z`, optionally with
fractional seconds). Lengths are metres. Unknown keys are not allowed (the schemas use
`additionalProperties: false`), except inside the verbatim copies `frame.transform`,
`single_frame.metadata`, `prelabel.document.tool_meta` and `vehicle_class_review.proposal.tool_meta`.

**Day folders.** The PCD, prelabel and label directories each hold one folder per recording day,
named `YYYY-MM-DD` (`<day>`); everything of a vehicle is inside its day folder, and a vehicle is
identified by `<day>` and `vehicle_id` (the same id on two days is two vehicles). Paths in this
document are relative to the vehicle's day folder unless they start with `<day>/` or a directory.

## 1. Coordinate frame `side_view`

Labels are given in the side-view frame `side_view`:

| Axis | Meaning |
|---|---|
| x | lateral (across the vehicle); **positive towards the sensor** |
| y | longitudinal (along the vehicle); **vehicle front at larger y** |
| z | up; **ground at z = 0** |

The labeled PCD file (`pcd.file`) is the output of an upstream transform step and has different
axes: x along the vehicle (front towards +x), y across it (sensor side at the smaller y), z up with
the ground at 0. The labeler turns the points by 90° about z (a rotation, not a mirror):

| Label frame → PCD | PCD → label frame |
|---|---|
| `pcd_x = y` | `x = −pcd_y` |
| `pcd_y = −x` | `y = pcd_x` |
| `pcd_z = z` | `z = pcd_z` |

As the PCD's y usually starts at 0 on the sensor side, `x_min`/`x_max` are usually ≤ 0.

Nothing else about the transform is assumed: in particular neither snapping to a grid nor a
particular origin is required. If the PCD came with a `<vehicle_id>.transform.json`, it is copied
verbatim into `frame.transform`, so the labels can be mapped back to the original sensor frame with
the transform step's own definition of that file. The labeler does not interpret it; it only reads
its `vehicle_class` (if present), the weighing station's class (section 4.2).

Single frames (section 2.1) have the same PCD axes. A **selected** frame is registered to the
aggregate's coordinates (exactly if the transform step gives the frames the aggregate's transform),
so the aggregate's axles fit it; in an **unselected** frame the vehicle is usually at another
position along y. Their `frame.transform` is a verbatim copy of
`<vehicle_id>/transform.json`.

## 2. Label file

```json
{
  "format": "axel-labels",
  "format_version": 1,
  "vehicle_id": "UUID",
  "single_frame": null,
  "pcd": {"file": "2000-01-01/UUID.pcd", "sha256": "5526f6…", "point_count": 8101},
  "frame": {"name": "side_view", "transform": {"params": {…}, "config": {…}}},
  "ground_truth": {"axle_space": "0;411;133", "source": "DB.Table", "weighing_data_id": 4711},
  "ground_truth_incorrect": null,
  "vehicle_class_review": {"vehicle_class": "LkwAnh", "original": "Lkw", "by": "prelabeler",
    "reason": "trailer behind the cab", "proposal": {…verbatim proposal file…}, "at": "2000-01-01T12:00:00Z"},
  "prelabel": {"imported_at": "…", "file_sha256": "…", "document": {…verbatim prelabel file…}},
  "axles": [
    {"type": "axle", "y": 9.12, "z": 0.505, "radius": 0.505, "x_min": 1.6201, "x_max": 2.0098, "prelabel_index": 1,
     "uncertain_axle": false, "uncertain_lift": false},
    {"type": "lift_axle", "y": 7.412, "z": 0.684, "radius": 0.49, "x_min": 1.64, "x_max": 2.0, "prelabel_index": null,
     "uncertain_axle": false, "uncertain_lift": true}
  ],
  "review": {"status": "ok", "comment": "", "reviewed_at": "2000-01-01T12:00:00.679280Z"},
  "uncertain_checked_at": "2000-01-01T12:00:00.679280Z",
  "created_at": "…",
  "updated_at": "…",
  "labeler_version": "0.1.0"
}
```

| Field | Type | Meaning |
|---|---|---|
| `format`, `format_version` | `"axel-labels"`, `1` | Format identification. |
| `vehicle_id` | string | Vehicle id = PCD file stem (the lidar vehicle uuid); for a single frame the id of its aggregate. The day is the first part of `pcd.file`. |
| `single_frame` | object \| null | The single frame these labels are for (section 2.1); null for the aggregate. |
| `pcd.file` | string | Path of the labeled PCD relative to the PCD directory: `<day>/<vehicle_id>.pcd` or `<day>/<vehicle_id>/frame_<n>.pcd`. Files written before the day folders have no `<day>/` (see section 8). |
| `pcd.sha256` | string | SHA-256 of the PCD **the labels refer to**. If the PCD on disk has a different hash, the labels are stale (the PCD was regenerated) and must not be used. |
| `pcd.point_count` | int | Number of points used by the labeler. |
| `frame.name` | `"side_view"` | See section 1. |
| `frame.transform` | object \| null | Verbatim copy of `<vehicle_id>.transform.json`, or null. |
| `ground_truth` | object \| null | Weighing-station axle spacing (section 4); null if unknown. |
| `ground_truth_incorrect` | object \| null | Set if the ground truth is marked incorrect (section 4.1); always null for a single frame. |
| `vehicle_class_review` | object \| null | Set if a person decided on the vehicle class (section 4.2); always null for a single frame. |
| `prelabel` | object \| null | Unchanged reference copy of the imported prelabel (section 5); null if labeled fully manually. |
| `axles` | array | The labels (section 3), ordered **front to back** (descending y). |
| `review` | object | Review result (section 6). |
| `uncertain_checked_at` | timestamp \| null | When a person last gave a review with the axles in view and so checked them for uncertain axles (section 3.1); null if nobody did. |
| `created_at`, `updated_at` | timestamp | File creation / last change. |
| `labeler_version` | string | axel-labler version that wrote the file. |

### 2.1 Single frames

The aggregate `<vehicle_id>.pcd` is fused from single frames of the vehicle. They are read from its
day folder in the PCD directory, if present:

```
<vehicle_id>.pcd                    the aggregate
<vehicle_id>/frame_<n>.pcd          single frame n (an integer without leading zeros)
<vehicle_id>/frame_<n>.json         optional per-frame metadata, copied verbatim
<vehicle_id>/transform.json         optional, copied verbatim into frame.transform
<vehicle_id>/vehicle.json           optional; "selected_frame_ids": [n, …] = the frames fused into the aggregate
<vehicle_id>/selected_frames.pcd    optional; the selected frames in one cloud, with a per-point
                                    frame_index (= n); not labeled on its own
```

The labeler can show the aggregate with the points of `selected_frames.pcd`. Its axles may therefore
have been placed on those points; they still refer to the aggregate PCD (`pcd`), which has the same
coordinates when the transform step applies one transform to the aggregate and its frames.

Other files are ignored. Each single frame is labeled and reviewed on its own, in
`<labels_dir>/<day>/<vehicle_id>/frame_<n>.axles.json`, with the same content as an aggregate's label file
plus the fields below. Unlike an aggregate's, a frame's label file is only written once something
was saved for it (axles or a review); merely viewing a frame leaves no file.

| Field | Type | Meaning |
|---|---|---|
| `single_frame.frame_index` | int | n of `<vehicle_id>/frame_<n>.pcd`. |
| `single_frame.selected` | bool | The frame is one of the frames fused into the aggregate. |
| `single_frame.metadata` | object \| null | Verbatim copy of `<vehicle_id>/frame_<n>.json`, or null. |

Without a prelabel of its own, a frame's `ground_truth` is the aggregate's (it is the same vehicle).
A frame's `ground_truth_incorrect` and `vehicle_class_review` are always null: the mark and the
class decision of the aggregate's label file apply to the whole vehicle (sections 4.1, 4.2; the
export manifest repeats the decision for each frame, section 7).
Axles copied from the aggregate have `prelabel_index: null`.

## 3. Axles: "circle with depth"

Each entry describes the **visible sensor-side wheel set** of one axle as a cylinder whose axis is
parallel to x:

| Field | Type | Meaning |
|---|---|---|
| `type` | `"axle"` \| `"lift_axle"` | `lift_axle` only for a **raised** lift axle. A lowered lift axle cannot be told apart from a regular one and is labeled `axle`. |
| `y`, `z` | number | Wheel centre (hub) in the side view. `z > 0`. |
| `radius` | number | Wheel (tire) radius, `> 0`. |
| `x_min`, `x_max` | number | Lateral extent of the visible wheel set, from its inner edge to the outer tire face; for twin tires both tires are included. `x_min < x_max`. |
| `prelabel_index` | int \| null | Index into `prelabel.document.axles` of the prelabel axle this axle was derived from; null if the axle was added manually. |
| `uncertain_axle` | bool | The labeler is not sure that this is an axle at all (a spare wheel, noise, a part of the body?). |
| `uncertain_lift` | bool | The labeler is not sure whether this is a raised lift axle or not; `type` is the best guess. |

Geometry is rounded to 0.1 mm. The cylinder is centred at `((x_min + x_max) / 2, y, z)` with length
`x_max - x_min`; in the PCD that is `(y, −(x_min + x_max) / 2, z)` with the axis parallel to
PCD y. Only the sensor side is labeled; the far-side wheels are not represented.

Whether an axle was **edited** is not stored; compare it with its prelabel axle
(`prelabel.document.axles[prelabel_index]`) instead.

### 3.1 Uncertain axles

`uncertain_axle` and `uncertain_lift` record the labeler's doubt about one axle; the axle itself is
the best guess. They are independent of the review: a label file can be `ok` with marked axles (the
labels are as good as they can be told). Consumers that need certain labels should leave out marked
axles, or the whole file. The marks are part of the axle: changing one is an axle change (section 6).
The ground-truth comparison of the labeler ignores them (it uses `type`).

`uncertain_checked_at` says that a person has looked at the axles for doubt: it is set (once) by a
review given with the axles in view, also when no axle needed a mark. Files reviewed before the marks
existed have null; a regular axle with both marks `false` there means "not checked", not "certain".
Re-importing a prelabel that replaces the axles, and accepting a regenerated PCD, set it back to null.

## 4. Ground truth

`ground_truth.axle_space` is the axle-spacing value of the weighing-station database, stored **1:1**
(it is never parsed, normalised or edited by the labeler). `weighing_data_id` identifies the
database row, `source` names the database.
The whole object is copied from the prelabel file at import.

Interpretation used by the labeler (informative, not part of the stored data):

- `axle_space` is a `;`-separated list of centimetres with one value per axle **on the ground**.
- `values[1:]` are the distances between consecutive **regular** axles (`type: "axle"`), front to back.
  The meaning of `values[0]` is unknown; it is not used.
- Raised lift axles are not part of the ground truth.

The labeler compares these gaps with the labeled regular axles (default tolerance 0.10 m).

### 4.1 Marked incorrect

```json
"ground_truth_incorrect": {"by": "user", "reason": "", "at": "2000-01-01T12:00:00Z"}
```

`ground_truth_incorrect` says that `ground_truth.axle_space` does not describe the vehicle in the
PCD (the stored value itself stays unmodified). It is set in the aggregate's label file only and
applies to the vehicle's single frames too; null if nobody said so.

| Field | Type | Meaning |
|---|---|---|
| `by` | `"prelabeler"` \| `"user"` | `prelabeler`: taken over from the imported prelabel's `ground_truth_incorrect` ([prelabel-format.md §2.1](prelabel-format.md#21-wrong-ground-truth)). `user`: a person marked it in the labeler. |
| `reason` | string | The prelabeler's reason; empty if none. |
| `at` | timestamp | When it was set; for the prelabeler the prelabel's `created_at`. |

- Importing a prelabel into the aggregate (again) takes its statement over (or null without one),
  except that a person's mark stays as long as `ground_truth.axle_space` is unchanged.
- When a person marks it, and the imported prelabel placed its axles using the ground truth
  (`prelabel.document.depends_on_ground_truth`, missing = dependent), unreviewed or OK labels
  become `not_ok` (section 6). A person confirming a prelabeler's mark keeps `by: "prelabeler"`.
- Edits of the axles and accepting a regenerated PCD keep the mark.

Consumers that compare labels with the ground truth should skip vehicles with a mark. The labels
themselves can still be correct (`review.status` tells).

### 4.2 Vehicle class

The weighing station's class is `frame.transform.vehicle_class` (the verbatim copy of
`<vehicle_id>.transform.json`). It is sometimes wrong. A tool can propose another class
([vehicle-class-format.md](vehicle-class-format.md)), and a person decides:

```json
"vehicle_class_review": {
  "vehicle_class": "LkwAnh",
  "original": "Lkw",
  "by": "prelabeler",
  "reason": "trailer behind the cab",
  "proposal": {"format": "axel-vehicle-class", "format_version": 1, "vehicle_id": "UUID", "tool": {…}, "vehicle_class": "LkwAnh", …},
  "at": "2000-01-01T12:00:00Z"
}
```

| Field | Type | Meaning |
|---|---|---|
| `vehicle_class` | string | The class of the vehicle: one of `Pkw`, `PkwAnh`, `Lieferwagen`, `Lkw`, `LkwAnh`, `Sattelkraftfahrzeuge`, `Bus`, `Phantom`, or `original` verbatim (the person confirmed the weighing station's class, e.g. `Sonstige`). |
| `original` | string \| null | The weighing station's class when the decision was made, verbatim; null if there was none. |
| `by` | `"prelabeler"` \| `"user"` | `prelabeler`: a person accepted the proposal (`proposal.vehicle_class` equals `vehicle_class`). `user`: a person chose the class. Either way a person decided; a proposal alone never sets it. |
| `reason` | string | The proposal's reason (`prelabeler`), else the person's; empty if none. |
| `proposal` | object \| null | Verbatim copy of the proposal file there was when the decision was made (also when the person chose another class); null if there was none. |
| `at` | timestamp | When the decision was made. |

**The class of the vehicle** is `vehicle_class_review.vehicle_class` if it is set, else
`frame.transform.vehicle_class`. The decision is a vehicle's, set in the aggregate's label file
only, and applies to its single frames too.

- It is independent of the labels: setting or changing it leaves the axles, the review and
  `uncertain_checked_at` as they are, and it does not count as work done by hand on the labels. A
  better prelabel can still replace an untouched label file (prelabel-format.md §3); the decision
  stays.
- Re-importing a prelabel and accepting a regenerated PCD keep it (`original` keeps the class it was
  made against, also if `frame.transform` now holds another one).
- Taking an export folder over (section 7) brings the decision along, also onto a changed PCD, unless
  the current label file has one.

## 5. Prelabel reference

`prelabel.document` is the complete, unmodified content of the prelabel file that was imported
(format: [prelabel-format.md](prelabel-format.md)), `prelabel.file_sha256` the hash of that file and
`prelabel.imported_at` the import time. It is kept as a reference so the difference between the
automatic proposal and the final labels can always be evaluated:

- per axle: `axles[i]` vs `prelabel.document.axles[axles[i].prelabel_index]`
- removed proposals: indices of `prelabel.document.axles` not referenced by any axle
- added axles: axles with `prelabel_index: null`

If an axle's prelabel had no `x_min`/`x_max`, the labeler filled them by fitting the points; the
reference copy still contains `null`.

For an aggregate the imported prelabel is usually `<vehicle_id>.prelabel.json`. On request it can
instead be the prelabel of `<vehicle_id>/selected_frames.pcd`
(`<vehicle_id>/selected_frames.prelabel.json`); `prelabel.document.pcd.file` is then
`selected_frames.pcd`, and missing depths were fitted on those points. Its axles are in the
aggregate's coordinates when the transform step applies one transform to the aggregate and its
frames.

## 6. Review

| Field | Type | Meaning |
|---|---|---|
| `status` | `"unreviewed"` \| `"ok"` \| `"not_ok"` \| `"bad_data"` | Review result for the whole file (the aggregate, or one single frame). `not_ok`: the labels are wrong. `bad_data`: the input data (the PCD) is bad, whatever the labels are. |
| `comment` | string | Free text. |
| `reviewed_at` | timestamp \| null | When the status was last set (null while unreviewed). |

Any change of the axles after a review resets `ok` and `not_ok` to `unreviewed`, so `ok` always
refers to the axles as they are in the file. Marking the ground truth incorrect (section 4.1) sets
`unreviewed` and `ok` to `not_ok` when the axles come from a prelabel that depends on the ground
truth. `bad_data` refers to the input and stays; accepting a
regenerated PCD resets every status. The aggregate and each single frame are reviewed independently:
a single frame can be `ok` while its aggregate is `bad_data`, and vice versa.
**Consumers should only use label files with `status: "ok"`**, which is exactly what the default
export contains.

## 7. Export

An export creates a new folder `<export_dir>/<YYYYMMDD-HHMMSS>/` containing

- `labels/<day>/<vehicle_id>.axles.json`, `labels/<day>/<vehicle_id>/frame_<n>.axles.json` —
  byte-identical copies of the label files with one of the chosen review statuses, aggregates and
  single frames alike, of all days (a frozen snapshot)
- `manifest.json` — the list of exported label files (`format_version` 2)

```json
{
  "format": "axel-labels-export",
  "format_version": 2,
  "created_at": "2000-01-01T12:00:00.681094Z",
  "labeler_version": "0.1.0",
  "filter": {"review_status": ["ok", "bad_data"]},
  "roots": {"pcd": "/mnt/share/pcd", "export": "/mnt/share/export/20000101-120000"},
  "count": 2,
  "items": [
    {
      "vehicle_id": "UUID",
      "frame_index": null,
      "selected": null,
      "day": "2000-01-01",
      "pcd": "/mnt/share/pcd/2000-01-01/UUID.pcd",
      "labels": "/mnt/share/export/20000101-120000/labels/UUID.axles.json",
      "review_status": "ok",
      "axle_count": 3,
      "lift_axle_count": 1,
      "reviewed_at": "2000-01-01T12:00:00.679280Z",
      "vehicle_class": "Lkw",
      "vehicle_class_review": {"vehicle_class": "LkwAnh", "original": "Lkw", "by": "prelabeler", …}
    },
    {
      "vehicle_id": "UUID",
      "frame_index": 1001,
      "selected": true,
      "day": "2000-01-01",
      "pcd": "/mnt/share/pcd/2000-01-01/UUID/frame_1001.pcd",
      "labels": "/mnt/share/export/20000101-120000/labels/UUID/frame_1001.axles.json",
      "review_status": "bad_data",
      "axle_count": 3,
      "lift_axle_count": 1,
      "reviewed_at": "2000-01-01T12:10:00.512000Z",
      "vehicle_class": "Lkw",
      "vehicle_class_review": {"vehicle_class": "LkwAnh", "original": "Lkw", "by": "prelabeler", …}
    }
  ],
  "skipped": [{"vehicle_id": "…", "day": "2000-01-01", "frame_index": null, "reason": "stale_pcd"}]
}
```

- `filter.review_status` lists the chosen review statuses; `items[].review_status` is the
  `review.status` of each exported label file. **Consumers that want correct labels only take items
  with `review_status: "ok"`.**
- `items[].frame_index` / `items[].selected` are `single_frame.frame_index` / `.selected` of the
  label file, null for an aggregate.
- `items[].day` / `skipped[].day` is the day folder of the item (the recording day `YYYY-MM-DD`).
- `items[].vehicle_class` is the weighing station's class (`<vehicle_id>.transform.json`, verbatim;
  null if unknown), `items[].vehicle_class_review` the vehicle's class decision (section 4.2), from
  its aggregate's label file, for its single frames too; null if nobody decided. The class of the
  vehicle is `vehicle_class_review.vehicle_class`, else `vehicle_class`.
- `items[].pcd` / `items[].labels` are absolute paths **as seen on the host** (not inside the
  container). `roots` gives the two base directories so a consumer with a different mount point can
  replace the prefix.
- The PCDs are not copied; `items[].pcd` points to the original file whose hash was verified against
  `pcd.sha256` at export time.
- `skipped` lists label files matching the filter that were left out (`frame_index` null for an
  aggregate): `stale_pcd` (PCD changed since labeling), `missing_pcd`, `invalid` (label file does not
  validate).

An export folder can be imported again into another labels folder (for example after the PCDs were
regenerated): label files whose PCD is unchanged come over whole, of the others only `bad_data`
reviews, a person's ground-truth marks (if the ground truth is the same) and class decisions,
matched by `day` and vehicle id. A class decision of the current label file stays. See the README,
"Switching to fresh folders".

## 8. Versioning

Any incompatible change increments `format_version` (and the schema file name). Consumers must
check `format` and `format_version` and reject unknown versions.

Version 1 was extended compatibly with single frames (`single_frame`, the export's `frame_index` /
`selected`), the review status `bad_data`, `ground_truth_incorrect`, the uncertain axles
(`axles[].uncertain_axle`, `axles[].uncertain_lift`, `uncertain_checked_at`; missing = `false` /
null) and `vehicle_class_review` (missing = null). Files written before stay valid; a consumer that
only uses `status: "ok"` is not affected. The export manifest (version 2) was extended compatibly
with `items[].vehicle_class` and `items[].vehicle_class_review` (missing = null).

The export manifest is at version 2 (label files stay at version 1): an export can take several
review statuses and spans several days. Version 1 manifests have a single string
`filter.review_status`, no `items[].review_status` / `items[].day` and flat `labels/` (from before
the day folders); all their items have the status of the filter, and their day is the name of
`roots.pcd` if it is a date.

Label files written before the day folders have `pcd.file` without the `<day>/`; the labeler adds
it the next time it writes the file.
