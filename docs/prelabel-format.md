# Prelabel format (`axel-prelabel`, version 1)

This document specifies the files a prelabeler writes so that
**axel-labler** can import automatic axle proposals and the ground-truth axle spacing.
axel-labler never connects to the weighing-station database itself: **the ground truth reaches it
only through these files.**

JSON Schema: [`schema/axel-prelabel.v1.schema.json`](schema/axel-prelabel.v1.schema.json) ·
Example: [`examples/example.prelabel.json`](examples/example.prelabel.json)

## 1. Files

- The prelabel directory holds one folder per recording day, `<day>` = `YYYY-MM-DD`, named like the
  day folder of the PCDs (`<pcd_dir>/<day>/`). Files outside a day folder are ignored.
- One file per vehicle: `<prelabel_dir>/<day>/<vehicle_id>.prelabel.json`, where `vehicle_id` is the
  stem of the PCD file (`<day>/<vehicle_id>.pcd`) the prelabel was computed on.
- Optionally one file per single frame of a vehicle (see
  [label-format.md §2.1](label-format.md#21-single-frames)):
  `<prelabel_dir>/<day>/<vehicle_id>/frame_<n>.prelabel.json` for the PCD `<vehicle_id>/frame_<n>.pcd`, with
  `"frame_index": n`. A single frame without a prelabel file gets the ground truth of its aggregate.
- Optionally one file for the selected frames in one cloud:
  `<prelabel_dir>/<day>/<vehicle_id>/selected_frames.prelabel.json` for `<vehicle_id>/selected_frames.pcd`,
  with `"frame_index": null` (or missing) and `pcd.file` `selected_frames.pcd`. It is shown for
  comparison next to the aggregate and imported **only on request** (section 3).
- The directory is on a CIFS share that axel-labler reads concurrently. **Write atomically**: write
  to a temporary file in the same directory whose name starts with `.` and contains `.tmp-`
  (e.g. `.<vehicle_id>.prelabel.json.tmp-<random>`), then rename it over the target. Such temporary
  files are ignored by the labeler.
- Write a file even if no axles were found, as long as the ground truth is known: the labeler then
  still shows the ground-truth guide for manual labeling.
- Rewriting a file is allowed (e.g. a better prelabeler version). The labeler notices the change and
  offers to re-import it; it never overwrites manual work on its own. On request it replaces the
  changed prelabels of label files nothing was done to by hand in one go (section 3).

## 2. Content

```json
{
  "format": "axel-prelabel",
  "format_version": 1,
  "vehicle_id": "UUID",
  "pcd": {"file": "UUID.pcd", "sha256": null},
  "tool": {"name": "my-prelabeler", "version": "abc1234"},
  "created_at": "2000-01-01T10:00:00Z",
  "ground_truth": {
    "axle_space": "0;411;133",
    "source": "DB.Table",
    "weighing_data_id": 4711
  },
  "ground_truth_incorrect": null,
  "depends_on_ground_truth": {"axle": true, "lift_axle": false},
  "axles": [
    {"type": "axle", "y": 9.12, "z": 0.49, "radius": 0.49, "score": 15.25},
    {"type": "axle", "y": 5.03, "z": 0.49, "radius": 0.49, "x_min": 1.6, "x_max": 2.0, "score": 12.5}
  ],
  "tool_meta": {"cy": 0.49, "offset": -1.44}
}
```

| Field | Required | Type | Meaning |
|---|---|---|---|
| `format`, `format_version` | yes | `"axel-prelabel"`, `1` | Format identification. |
| `vehicle_id` | yes | string | Must equal the file name stem (for a single frame: the directory name); otherwise the file is rejected. |
| `frame_index` | no | int \| null | n of the single frame `<vehicle_id>/frame_<n>.pcd` the prelabel is for; null or missing for the aggregate. Must match the file name. |
| `pcd.file` | yes | string | File name of the PCD the proposal was computed on (e.g. `UUID.pcd`, `frame_1001.pcd`). |
| `pcd.sha256` | no | string \| null | SHA-256 of that PCD. If given and different from the PCD the labeler sees, a warning is shown. |
| `tool.name` | yes | string | e.g. `"my-prelabeler"`. |
| `tool.version` | no | string \| null | e.g. the git commit (`git rev-parse --short HEAD`, `+dirty` if uncommitted). |
| `created_at` | yes | timestamp | ISO 8601, UTC. |
| `ground_truth` | yes | object \| null | null if no weighing record was found for the vehicle. |
| `ground_truth.axle_space` | yes | string \| null | **The weighing-station database value, unmodified** (do not parse, round or reformat it). null if the field is empty. |
| `ground_truth.source` | no | string \| null | Where the value comes from, e.g. `"DB.Table"`. |
| `ground_truth.weighing_data_id` | no | int \| null | Id of the database row, for traceability. |
| `ground_truth_incorrect` | no | object \| null | Set if the prelabeler is **sure the ground truth is wrong**: `axle_space` does not describe the vehicle in the PCD (section 2.1). Only with a `ground_truth`. null or missing: no such statement. |
| `ground_truth_incorrect.reason` | no | string | Short free text for the person reviewing it (e.g. `"5 axles found with a clear fit, the GT has 3"`). Default `""`. |
| `depends_on_ground_truth` | no | object \| null | Whether the proposed axles were **placed using `ground_truth.axle_space`** (section 2.1). null or missing: unknown, counts as dependent. |
| `depends_on_ground_truth.axle` | yes | bool | The regular axles (`type: "axle"`) were placed using the GT spacing. |
| `depends_on_ground_truth.lift_axle` | yes | bool | The lift axles were placed using the GT spacing. |
| `axles` | yes | array | Proposed axles, any order (may be empty). |
| `axles[].type` | yes | `"axle"` \| `"lift_axle"` | `lift_axle` only for a raised lift axle. |
| `axles[].y`, `axles[].z` | yes | number | Wheel centre, metres, in the label frame (see [label-format.md §1](label-format.md#1-coordinate-frame-side_view)): `y` = PCD x (along the vehicle), `z` = PCD z; `z > 0`. |
| `axles[].radius` | yes | number | Wheel radius, metres, `> 0`. |
| `axles[].x_min`, `axles[].x_max` | no | number \| null | Lateral extent of the visible wheel set in the label frame (`x` = −PCD y). If missing, the labeler fits it from the points. |
| `axles[].score` | no | number \| null | Tool-specific confidence. |
| `tool_meta` | no | object | Free-form tool data (fit parameters, debug values); stored but not interpreted. |

Numbers must be finite (no NaN/Infinity). Unknown keys outside `tool_meta` make the file invalid.

### 2.1 Wrong ground truth

The weighing-station value is sometimes wrong for the vehicle that was scanned. Two fields let the
prelabeler say what it knows about that; both are optional, but writing them (null if unused) is
recommended:

- `ground_truth_incorrect`: the prelabeler states that `ground_truth.axle_space` is wrong, e.g.
  because it found the axles with a clear fit and their number or gaps contradict the ground truth.
  `ground_truth` itself still holds the database value **unmodified**. Leave it null when merely
  no match was found: the labeler shows such vehicles as "GT off" anyway, and a person decides.
- `depends_on_ground_truth`: whether the proposed axles follow the ground truth, separately for
  regular and lift axles. A prelabeler that fits the axles to the GT gaps sets `"axle": true`; one
  that finds them from the points alone sets false. If either value is true, the prelabel as a whole
  counts as dependent. A file without the field counts as dependent.

Both describe the vehicle, so they are read from the aggregate's prelabel only
(`<vehicle_id>.prelabel.json`, or `selected_frames.prelabel.json` once it is imported in its
place); in a single frame's prelabel file they are allowed and ignored.

## 3. What the labeler does with it

- On first opening a vehicle (or single frame) that has no labels yet (or via "Import prelabels" /
  `axel-labler import-prelabels`), the file is imported: its complete content is stored unchanged as
  `prelabel.document` in the label file, `ground_truth` is copied into the label file as-is, and the
  proposed axles become the editable labels (sorted front to back).
- The original proposal stays in the label file as a reference, so the difference between the
  prelabel and the final labels can be evaluated later.
- A file that changed after its import is re-imported per vehicle on request. "Import prelabels"
  with *Also replace changed prelabels* (`axel-labler import-prelabels --replace-updated`) does it
  for all label files nothing was done to by hand (unreviewed, axles as imported, no comment, no
  GT mark by a person, no uncertainty mark or check): they are made anew from the changed file.
- Invalid files are reported in the UI and ignored; manual labeling keeps working.
- Proposals for the vehicle class are separate files next to the prelabels,
  `<day>/<vehicle_id>.vehicle-class.json` ([vehicle-class-format.md](vehicle-class-format.md)).
  They are read on every rescan and never imported; changing one does not make the prelabel
  "changed", and a class decision never keeps a changed prelabel from replacing a label file.
- A `ground_truth_incorrect` of an aggregate's prelabel is copied into its label file as
  `ground_truth_incorrect` with `"by": "prelabeler"` (see
  [label-format.md §4.1](label-format.md#41-marked-incorrect)); the vehicle is listed as
  "GT incorrect" instead of "GT off". The review status is not changed by it.
- When a person marks the ground truth incorrect and the imported prelabel depends on it
  (`depends_on_ground_truth`, missing = dependent), its unreviewed or OK labels become **Not OK**:
  they follow the wrong spacing. With an independent prelabel the review status stays.
- A `selected_frames.prelabel.json` is read each time its aggregate is opened and shown next to it
  (overlay and comparison with the labels). If its `pcd.sha256` differs from the current
  `selected_frames.pcd`, a warning is shown. It is stored only when the user imports it as the
  aggregate's prelabel ("Use as prelabel"); it then takes the place of `<vehicle_id>.prelabel.json`
  as described above, and a later change of the file is offered for re-import.

## 4. Changes

Format version 1 was extended compatibly with `ground_truth_incorrect` and
`depends_on_ground_truth`. Files without them stay valid. axel-labler versions from before the
extension reject files that contain them (unknown keys), so update axel-labler first.

## 5. Implementation notes (informative)

Convert numpy scalars with `float()` before serialising. A minimal atomic writer:

```python
import json, os, uuid
from pathlib import Path

def write_prelabel(directory: Path, doc: dict) -> None:  # directory: <prelabel_dir>/<day>
    target = directory / f"{doc['vehicle_id']}.prelabel.json"
    tmp = directory / f".{target.name}.tmp-{uuid.uuid4().hex}"
    tmp.write_text(json.dumps(doc, indent=2))
    os.replace(tmp, target)
```
