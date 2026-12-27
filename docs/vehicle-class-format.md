# Vehicle-class proposal format (`axel-vehicle-class`, version 1)

This document specifies the files a tool writes to **propose a vehicle class** to axel-labler. The
weighing station's class (`vehicle_class` of `<vehicle_id>.transform.json`) is sometimes wrong; a
proposal suggests another one. **A proposal only suggests:** nothing changes until a person accepts
it in the labeler (see [label-format.md §4.2](label-format.md#42-vehicle-class)).

JSON Schema: [`schema/axel-vehicle-class.v1.schema.json`](schema/axel-vehicle-class.v1.schema.json) ·
Example: [`examples/example.vehicle-class.json`](examples/example.vehicle-class.json)

## 1. Files

- One file per vehicle, next to the prelabels: `<prelabel_dir>/<day>/<vehicle_id>.vehicle-class.json`,
  where `<day>` is the day folder of the PCD (`<pcd_dir>/<day>/<vehicle_id>.pcd`). Only aggregates
  have a class; there are no files per single frame.
- The file is independent of `<vehicle_id>.prelabel.json`: it can come from another tool, and
  writing it never changes the axle prelabel or its import.
- Write atomically, as prelabel files are written ([prelabel-format.md §1](prelabel-format.md#1-files)):
  a temporary file whose name starts with `.` and contains `.tmp-`, then a rename over the target.
- Rewriting a file is allowed: the labeler reads the files on every rescan and shows the current
  proposal. It is never imported or copied into a label file on its own.

## 2. Content

```json
{
  "format": "axel-vehicle-class",
  "format_version": 1,
  "vehicle_id": "UUID",
  "tool": {"name": "my-prelabeler", "version": "abc1234"},
  "created_at": "2000-01-01T10:00:00Z",
  "vehicle_class": "LkwAnh",
  "reason": "trailer behind the cab",
  "score": 0.93,
  "tool_meta": {}
}
```

| Field | Required | Type | Meaning |
|---|---|---|---|
| `format`, `format_version` | yes | `"axel-vehicle-class"`, `1` | Format identification. |
| `vehicle_id` | yes | string | Must equal the file name stem; otherwise the file is rejected. |
| `tool.name` | yes | string | e.g. `"my-prelabeler"`. |
| `tool.version` | no | string \| null | e.g. the git commit. |
| `created_at` | yes | timestamp | ISO 8601, UTC. |
| `vehicle_class` | yes | string | The proposed class: one of `Pkw`, `PkwAnh`, `Lieferwagen`, `Lkw`, `LkwAnh`, `Sattelkraftfahrzeuge`, `Bus`, `Phantom`. Any other value makes the file invalid. |
| `reason` | no | string | Short free text for the person deciding (default `""`). |
| `score` | no | number \| null | Tool-specific confidence. |
| `tool_meta` | no | object | Free-form tool data; stored but not interpreted. |

Numbers must be finite. Unknown keys outside `tool_meta` make the file invalid. Writing a file that
proposes the weighing station's own class is allowed; it is then not shown as an open proposal.

## 3. What the labeler does with it

- The vehicle list shows the proposal. It is **open** while it differs from the class in effect and
  nobody has decided on it; the chip **Class check · Proposal open** finds such vehicles. The chips
  **Class proposal · Proposal = DB / Proposal ≠ DB / No proposal** compare it with the weighing
  station's class (decided or not).
- A person accepts the proposal, keeps the class in effect, or sets any other class. The decision is
  stored in the aggregate's label file as `vehicle_class_review`, with `by: "prelabeler"` when the
  proposal was accepted and a verbatim copy of the proposal file as it was then
  ([label-format.md §4.2](label-format.md#42-vehicle-class)).
- A newer proposal (another `vehicle_class`) is open again, also after a decision.
- Invalid files are reported in the UI (flag **File error**) and ignored.
