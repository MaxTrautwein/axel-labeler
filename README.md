# Axel Labler

A web app for labeling truck axles in per-vehicle LiDAR point clouds. You create, edit and delete
axles, starting from automatic prelabels or fully by hand. Each vehicle is then reviewed (OK /
Not OK / Bad data), at the desk or with swipes on a phone, and the OK ones are exported for
downstream use.

- Each vehicle is an **aggregate** point cloud fused from several **single frames**. Besides the
  aggregate, each single frame can be labeled and reviewed on its own. *Selected* frames are the ones
  fused into the aggregate (registered to its coordinates); *unselected* frames are the others.

- Each axle is a **"circle with depth"**: a wheel centre `(y, z)`, a radius, and the lateral extent
  `x_min..x_max` of the visible wheel set. There are two types, `axle` and `lift_axle` (a lift axle
  is only labeled as such when it is raised). An axle can be marked **uncertain**: maybe not an
  axle at all, or maybe a lift axle or not.
- The PCDs are expected with x along the vehicle (front towards +x), y across it (sensor side at
  the smaller y) and z up (ground at 0). The labeler turns them into its side-view frame
  (x lateral, y along the vehicle, z up), so the side view shows PCD x against z. See
  [label-format.md §1](docs/label-format.md#1-coordinate-frame-side_view).
- The **ground-truth axle spacing** from the weighing station is always drawn as a guide. It is
  stored 1:1 in every label file.
- File formats:
  - [docs/label-format.md](docs/label-format.md): labels and export, for consumers
  - [docs/prelabel-format.md](docs/prelabel-format.md): prelabel input, for the prelabeler
  - JSON Schemas in [docs/schema/](docs/schema/), examples in [docs/examples/](docs/examples/)

```
 transform step                        prelabeler
  <day>/<uuid>.pcd (+ .transform.json)   <day>/<uuid>.prelabel.json  (proposals + verbatim DB axle_space)
          │                                  │
          ▼  (read-only)                     ▼  (read-only)
 ┌──────────────── docker compose ────────────────┐
 │  web  (nginx + Angular)  ──/api──▶  api (FastAPI) │──▶ <day>/<uuid>.axles.json   (labels)
 └──────────────────────────────────────────────────┘──▶ export/<timestamp>/  (manifest + copies)
```

The app never connects to the weighing database. Ground truth reaches it only through the prelabel
files.

## Running it

Requirements: Docker with Compose. The data lives on the CIFS share, which is mounted on the host.

```bash
cp .env.example .env        # set the four directories (and BIND_ADDR/PORT if needed)
docker compose up -d --build
# open http://127.0.0.1:8080
docker compose down         # stop everything
```

`docker compose logs -f api` shows each startup step. The first start on a large share (empty
cache) can take a while before the UI responds. So does the first start after an update that
indexes more of the label and prelabel files (e.g. the review comment and the GT mark): each of
them is read once again.

`.env` settings:

`PCD_DIR`, `PRELABEL_DIR` and `LABELS_DIR` hold one folder per recording day, named `YYYY-MM-DD`
(`<day>` below); the files of a vehicle are in its day folder, and files outside a day folder are
ignored. The app shows all days at once. The labels go to the day folder of their PCD.

| Variable | Meaning |
|---|---|
| `PCD_DIR` | Transformed PCDs: per day the aggregates `<uuid>.pcd` (optional `<uuid>.transform.json`; its `vehicle_class` is the weighing station's class (see *Vehicle class* below), and `total_weight`, `speed` and `data_source_identifier` are shown in the Table) and, optionally, the single frames `<uuid>/frame_<n>.pcd` with `<uuid>/vehicle.json` (`selected_frame_ids`) and `<uuid>/selected_frames.pcd`; see [label-format.md §2.1](docs/label-format.md#21-single-frames). Mounted read-only. |
| `PRELABEL_DIR` | Prelabel files from the prelabeler, in the same day folders, and optional class proposals `<uuid>.vehicle-class.json` ([vehicle-class-format.md](docs/vehicle-class-format.md)). Mounted read-only; it may stay empty. |
| `LABELS_DIR` | Where the label files are written (`<day>/<uuid>.axles.json`). |
| `EXPORT_DIR` | Where exports are written. |
| `BIND_ADDR`, `PORT` | Where the UI is published. The default is `127.0.0.1:8080`. |
| `GT_TOLERANCE_M`, `MAX_DEPTH_M` | Ground-truth gap tolerance (default 0.10 m) and the maximum automatic wheel-set depth (default 0.8 m). |

### CIFS / permissions

- Mount the share on the host as usual (e.g. under `/mnt/share`) **before** starting. The
  compose file bind-mounts the configured subdirectories into the API container. If the share is
  not mounted, the vehicle list is simply empty.
- The API runs as root inside the container, so it can write `LABELS_DIR` and `EXPORT_DIR`. With
  rootless Docker, container root is your own user. With rootful Docker, the CIFS mount options
  (`uid=`/`gid=`) decide who owns the files.
- The app was built with a share in mind:
  - Files are written to a temp file and renamed into place, with retries.
  - Nothing relies on file watching, locks or modification times; use **Rescan** after files change.
    A rescan reads every folder again and can take a while. Opening and saving wait until it is
    done. That is why **Rescan** and **Import prelabels** ask first and say how long the last rescan
    took. While a startup, rescan, import, export or bulk edit runs, a **task chip** in the top bar
    (on the phone views: in their header) names it, with its step, its count and, once it can
    tell, the time left in that step at its speed so far. A tap or click on the chip lists all
    steps of the task; steps with nothing to do (such as reading files that are cached) are passed
    over. `/api/health` reports the same. The chip also shows a task that another tab or device
    started (*(another tab)*): a tab notices one when it comes to the front or a request takes
    long. When such a task ends, the vehicle list is read again. The buttons that start another
    task are off meanwhile.
  - The directory index is cached on a local volume. It is written at the end of every long task
    and otherwise at most every 30 s. After a start the API answers right away and builds the index
    in the background: a **Starting up** page lists its steps and their progress, and the pages
    and the vehicle list come when it is done.
- The top bar shows problems such as a missing directory or missing write permission.

### Before the day folders

Older setups mounted a single day folder as `PCD_DIR` (and the labels next to it). Point
`PCD_DIR`, `PRELABEL_DIR` and `LABELS_DIR` at the folders **above** the day folders instead; the
existing label files are then found in their day folder as they are. Their `pcd.file` gets the day
the next time they are saved. The first start reads every file once, since the cache is keyed by the
paths.

### Exposing it on the network

`BIND_ADDR=0.0.0.0` (or a LAN address) publishes the UI on the network. There is **no
authentication**, so only do this inside a secured network. The API port itself is never published;
nginx proxies `/api`.

**A phone** in that network opens `http://<address>:<PORT>/review` (or `/edit`). Over USB it works
without publishing anything:
1. Turn on USB debugging on the phone.
2. In Chrome on the PC, open `chrome://inspect` and, under *Port forwarding*, forward port 8080 to
   `localhost:8080`.
3. On the phone, open `http://localhost:8080/review`.

The review vibrates on each verdict, and the edit on each save, where the phone allows it. Motion sensors (shake) and keeping
the screen on would need HTTPS, so they are not used; set the phone's screen timeout instead.

The other pages are made for a PC, but they can still be used on a phone to get around. The top
bar becomes one row of links that you can swipe, and its actions (Rescan, Import prelabels,
Export, Import) move into **More**. The labeling view shows the list, the views and the label
panels one at a time (*Vehicles · View · Labels*). A touch double tap adds no axle there; to work
on a phone, use Review, Edit or Class. Table rows open in the viewer.

## Workflow

1. **Prelabels (optional).** The prelabeler writes `<day>/<uuid>.prelabel.json` into `PRELABEL_DIR`. A
   prelabel is imported automatically the first time you open a vehicle that has no labels yet. To
   import all of them at once, use **Import prelabels** (or the CLI). It starts with a rescan, then
   reads and imports many vehicles in parallel. Opening and saving keep working during the import
   itself; a vehicle you open meanwhile is left as you leave it.
   - **A better prelabeler.** When the prelabel files are rewritten (or `PRELABEL_DIR` points at the
     output of a new prelabeler), tick *Also replace changed prelabels in untouched label files* in
     the **Import prelabels** dialog (CLI: `--replace-updated`). A label file whose prelabel file
     changed is then made anew from it, as if it had not been there, but only if nothing was done
     to it by hand: unreviewed, the axles as imported, no comment, no GT mark by a person, no
     uncertainty mark or check, and not switched to the selected-frames prelabel. The dialog says
     how many vehicles that was at the last rescan. All others keep their labels and the old
     prelabel; the result says how many, and the flag **New prelabel** finds them (re-import one in
     its prelabel panel). A class decision (see 4) does not count as work by hand: the file is
     replaced all the same, and the decision stays.
2. **Label.** Use the side view (y–z) for wheel position and radius, and the **Section** view (x–z of
   the selected axle) for the lateral depth. The **3D** tab is for checking the result.
   - The blue dashed circles show where the ground truth expects the regular axles. They are anchored
     at the selected regular axle, otherwise at the front-most one.
   - **Snap to GT** (`G`) moves the other regular axles onto the guide. **Fill from GT** does the
     same and adds missing axles. With **Follow GT** (GT panel) on, moving a regular axle moves the
     others along at the ground-truth spacing.
   - The original prelabel stays in the label file as a reference. **P** shows it as an overlay,
     and the axle table shows the change against it. The revert button next to it reverts one
     axle; **Reset to the prelabel** (prelabel panel) reverts all of them.
   - **Uncertain axles.** When you are not sure, keep your best guess and mark the selected axle:
     **Uncertain axle** (`U`: maybe not an axle at all, e.g. a spare wheel, noise or a part of the
     body) and/or **Uncertain lift** (`Shift+U`: maybe a raised lift axle, maybe not), with the
     checkboxes under the axle table. The label gets a `?` (`2?`, `3 lift?`). The marks are saved in
     the label file and so are in the export; they do not change the GT check. A mark is an edit of
     the axle like any other (an OK becomes *unreviewed* unless you review again).
   - **Aggregate | Selected frames** (view tools on the side view, `S`) shows the aggregate with the
     points of `<uuid>/selected_frames.pcd` instead of its own: the selected frames in one cloud,
     about nine times denser. You still edit the aggregate's labels, and **Fit depth** fits on the
     points you see.
     Both clouds share their coordinates when the transform step gives the frames the aggregate's
     transform. If it did not (older output), the side-view legend warns **Other transform**: the
     labels can then be off by a few cm on the selected frames. The choice is a view setting
     (**Keep**, under the view tools, makes it the default).
   - **Colour** (view tools) colours the points by lateral x, reflectivity, **Depth (wheel shape)** or
     not at all. *Depth* spends the whole colour map on the 22 cm just behind the vehicle's near
     side (−2 to 20 cm: red near, blue far, grey deeper), so tyre, rim recess and hub opening come
     apart where lateral x shows a wheel in one colour. The near side is the 99th percentile of x of
     the points up to 0.8 m high, taken along the vehicle (±0.75 m), so a trailer that runs further
     from the sensor than its tractor gets its own. Nearer points are drawn over deeper ones. It
     works on the aggregate, the selected frames and single frames; the window is in **Settings**.
3. **Single frames.** If the vehicle has single frames, its row in the vehicle list unfolds into
   the aggregate and the frames worth labeling: those with at least the minimum of points (2000 by
   default; **Settings**) and every selected frame, marked **Selected**. The rest, mostly frames with only
   a few points, is folded away below. Both are ordered by point count, most first. Each row shows
   the review status, the point count and the axle count. `←` / `→` step through the aggregate and
   the listed frames in that order.
   - The **Axle close-ups** tab (aggregate only) shows one close-up per axle in the side-view
     projection. The close-ups run rear to front, left to right, as the axles in the side view;
     each is centred on its axle and numbered like it. The part of the vehicle that belongs to a
     neighbour (beyond halfway to it) is veiled behind a dashed line. The points come from
     `<uuid>/selected_frames.pcd`, the selected frames in one cloud as the transform step writes
     it, instead of the aggregate. Use it to check how well the frames line up: each point carries
     its frame, so the chips switch single frames off (**Shift+click** shows only that frame), and
     **Colour by frame** gives each frame its own colour. The close-ups are read-only: wheel zooms, drag pans, a click selects the axle,
     double-click (or `F`) fits again. They refit when a column is shown or hidden, unless you
     zoomed or panned. They shrink to fit; only very long vehicles scroll (Shift+wheel), starting at
     the front.
   - **Selected-frames prelabel.** If the prelabeler also wrote a prelabel for
     `selected_frames.pcd` (`PRELABEL_DIR/<day>/<uuid>/selected_frames.prelabel.json`), the aggregate
     shows it for comparison: **Shift+P** draws it in magenta (thick dashes with a halo, a × at the
     wheel centre, `SF1`… below) in the side view and the close-ups. The **Selected-frames
     prelabel** panel lists the axle count and GT check of the labels, the aggregate's prelabel and
     this prelabel. It also pairs each of its axles with the nearest label axle (within 50 cm along
     y) and shows Δy, Δz and Δr; a click on a row selects that label axle.

     If it is the better one, **Use as the prelabel** imports it as the aggregate's prelabel: it
     replaces the axles (asking first if they were edited) and becomes the label file's prelabel
     reference, so the change against it is tracked as with any prelabel. The prelabel panel then
     says "From selected_frames.pcd" and offers **Use the aggregate prelabel** to switch back.
   - **Copy from aggregate** (Axles panel) puts the aggregate's axles into the open frame (`Ctrl+Z`
     undoes it). In selected frames they fit as they are. In unselected frames the vehicle is
     somewhere else: **Ctrl+drag** an axle to move all axles together.
   - Every frame has its own label file (`LABELS_DIR/<day>/<uuid>/frame_<n>.axles.json`) and its own review.
     The file is written the first time you save something for the frame (axles or a review);
     viewing a frame leaves no file. The GT guide uses the aggregate's ground truth.
4. **Review.** Mark the aggregate or frame **OK** (`O`), **Not OK** (`N`: the labels are wrong) or
   **Bad data** (`B`: the input point cloud is bad, whatever the labels are). Add a comment for the
   last two. A later edit of the axles resets OK / Not OK to *unreviewed*; Bad data stays. Each frame
   is reviewed independently of its aggregate, so a good frame of a bad aggregate can still be OK.
   A review also records that the axles were **checked for uncertain ones** (`uncertain_checked_at`,
   once per label file), also when none needed a mark. Files reviewed before the marks existed have
   no such stamp: the chip **Not checked for uncertain** finds them, and the phone edit scope
   *Check for uncertain axles* goes through them (see 6).

   **GT incorrect.** If the weighing-station axle spacing does not fit the vehicle, **Mark GT
   incorrect** (GT panel, aggregate only) marks it; the mark is saved with the labels and holds for
   the vehicle's frames too. If the labels follow a prelabel that placed its axles using the GT
   spacing (`depends_on_ground_truth` of the prelabel; unknown counts as yes), unreviewed or OK
   labels become **Not OK** at the same time; otherwise the review stays. The prelabeler can mark it
   as well ([prelabel-format.md §2.1](docs/prelabel-format.md#21-wrong-ground-truth)); the panel then
   says "by the prelabeler" and shows its reason. **Remove mark** takes either back. Edits of the
   axles keep the mark.

   **Vehicle class.** The class comes from the weighing station (`vehicle_class` of
   `<uuid>.transform.json`) and is sometimes wrong. The **Vehicle class** panel (aggregate only)
   shows it and lets you set the right one: one of Pkw, PkwAnh, Lieferwagen, Lkw, LkwAnh,
   Sattelkraftfahrzeuge, Bus, Phantom, with an optional reason. **Keep …** confirms the class in
   effect, also one that has no button (e.g. Sonstige); **Remove** takes the decision back. The
   panel shows the weight the weighing station measured (`total_weight`, the whole vehicle with any
   trailer) and a hint when it is above the usual maximum of the class (e.g. a Pkw over 3.5 t).
   **?** opens a short guide on choosing the class after TLS 2012 "8+1" (BASt) as far as a side
   view can tell; for vehicles no button fits (motorcycles, tractors, work machines) keep the DB
   class, else set Phantom. A tool can propose a class in `PRELABEL_DIR/<day>/<uuid>.vehicle-class.json`
   ([vehicle-class-format.md](docs/vehicle-class-format.md)); the panel then shows the proposal with
   its reason and **Accept**. A proposal never changes the class by itself. The
   decision is saved at once, on its own: the axles, the review and the comment stay as they are,
   and a better prelabel can still replace the label file (see 1). It is stored in the label file
   with the weighing station's class, who it came from (`prelabeler`: the proposal accepted, `user`:
   chosen by hand), the reason and a copy of the proposal
   ([label-format.md §4.2](docs/label-format.md#42-vehicle-class)), and the export carries it. The
   list and the Table show the class in effect, with `*` if it was corrected and `?` while a
   proposal is open (the tooltip tells which). On a phone, the **Class** tab decides on one
   vehicle per tap (see 7).

   **Filters** in the vehicle list unfolds chips for the day (when there is more than one day
   folder; the rows then show their day too), the review status, label state, ground-truth
   match (**GT off**: count or gaps differ; **GT incorrect**: marked, see above), vehicle class (the class in effect: a person's decision, else `vehicle_class` of `<uuid>.transform.json`; **Unknown** = Phantom, Sonstige, none or unknown), class check (**Not decided**: nobody kept or set the class yet; **Proposal open**: a proposal differs from the class in effect and nobody decided on it yet; **Corrected**; **DB confirmed**), class proposal (against the weighing station's class, decided or not: **Proposal = DB**, **Proposal ≠ DB**, **No proposal**; a group of its own, so *Not decided* + *Proposal = DB* finds the vehicles that are quick to confirm)
   and flags (**Labeled frames**: vehicles with labeled single frames; the badge **N frames** counts
   them. **Uncertain axle**, **Uncertain lift**: vehicles with a marked axle, badge **N uncertain**;
   with *Unreviewed* they find the OKs a new mark reset. **Not checked for uncertain**: reviewed,
   but not checked for uncertain axles yet). Each chip shows how many vehicles it would match. Chips in one group combine with *or*,
   groups with *and*, and the filter is kept in the URL. Folded, the chosen chips stay visible and
   a click removes one. `↑`/`↓` walk through the filtered list.

   Vehicles without a PCD are hidden; the count line says how many. Such an entry is a label file
   left over after its PCD was removed (opening a vehicle creates its label file; a single frame's
   is written on its first save). The **PCD missing** chip shows them. The files stay on disk, and the
   export skips them.
5. **Scoped review (phone).** **Review** in the top bar opens a view made for a phone that works on a
   PC as well. It shows one vehicle at a time and offers two verdicts, one per side (or three). Its
   start page has the tabs **Review**, **Edit** (see 6), **Class** (see 7) and **View** (see 9).
   - **Start.** Pick the scope, the vehicles and the gesture style.
     - The built-in scopes are *Not OK | ↑ OK | SF prelabel + OK*, *OK | SF prelabel + OK*,
       *Bad data | GT incorrect*, *Bad data | Not OK* and *Keep class | Accept proposal*.
     - *Not OK | ↑ OK | SF prelabel + OK* chooses between the prelabel in use and the
       selected-frames prelabel. It has a third verdict on swipe up (`↑`) and therefore no skip.
       *SF prelabel + OK* (right) first replaces the axles by the selected-frames prelabel (as
       **Use as the prelabel** does, depths fitted on `selected_frames.pcd`), then marks it OK.
       It is open only on vehicles with a `selected_frames.prelabel.json`. By default the scope
       takes the unreviewed vehicles whose axles were not edited by hand and match the GT
       (**GT match**).
     - *Bad data | GT incorrect* sorts out bad input: the point cloud is bad (left), or the
       weighing-station spacing is wrong (right, marks it as **Mark GT incorrect** does, Not OK
       included). By default it takes the unreviewed vehicles with **GT match**: a prelabel that
       depends on the GT places its axles by the GT spacing, so they match even where it is wrong.
     - *OK | SF prelabel + OK* and *Bad data | Not OK* are for the vehicles you are unsure about:
       two verdicts and skip (`↑`). They take the same vehicles by default as *Not OK | ↑ OK | SF
       prelabel + OK* and *Bad data | GT incorrect*.
     - *Keep class | Accept proposal* decides on the vehicle class: keep the class in effect
       (left) or accept the proposal (right, open only on a vehicle with an open proposal). By
       default it takes the vehicles with **Proposal open**, whatever their review. It changes
       nothing but the class decision (not the review, not the comment, not the check for uncertain
       axles). For another class, tap the class on the card (see below).
     - **New scope…** adds your own: a verdict (a review status, *GT incorrect*, *Keep class* or
       *Accept proposal*) and an optional comment per side (for *Keep class*: the reason of
       the decision).
     - A scope brings its vehicles (by default *Unreviewed*). You can change them with the same
       filter chips as the list. Each scope keeps the vehicles you last chose for it;
       **Reset to default** (next to the *Vehicles* heading) brings its default back.
     - Your own scopes and the last choices are stored per browser.
   - **The card** shows the side view with the axles and the GT guide. Below it is one close-up per
     axle, front at the right, drawn from `<uuid>/selected_frames.pcd` as in the labeling view.
     **Aggregate | Selected frames** on the side view (`S`) shows it with the aggregate's points or
     with the selected frames too; the choice is kept per browser. Without a `selected_frames.pcd`
     (badge **No selected frames**) both show the aggregate.
     - In a scope with *SF prelabel + OK* or *Not OK*, the card also draws the selected-frames
       prelabel (dashed, SF1… on the side view), so a Not OK can be checked against it. A badge
       tells how it fits the ground truth (**SF GT match**, …), **No SF prelabel** if there is none,
       and **SF in use** if it already is the prelabel.
   - **Gestures.** The buttons are there in every style.
     - *Card swipe*: swipe the card left or right for the verdict, up to skip (or for the third
       verdict), down to go back.
       Pinch zooms a view. Zoomed in, one finger pans it; a double tap fits it again.
     - *Swipe pad*: the views pan and zoom, and a strip at the bottom takes the swipes.
     - *Buttons only*: no swipes.
     - On a PC: `←` `→` `↑` `↓` (see [Keyboard](#keyboard)). The mouse drags like a finger, and the
       wheel zooms.
   - **A verdict** sets the review status (or marks the GT) and leaves the axles as they are. A
     verdict with a comment (such as "smeared") adds it to the comment already there, after `; `,
     unless the comment holds it already.
     - A verdict also counts as **checked for uncertain axles** (see 4). The review card shows the
       marks (`2?`, badge **N uncertain**) but cannot set them: skip a vehicle with an uncertain
       axle, and mark it in the edit.
   - **Bad data…** (the warning button at the top right, `B`) marks the vehicle *Bad data* in any
     scope, with a comment, as in the phone edit (see 6).
   - **The class** on the card (Review and Edit tabs) is a button: it opens the class sheet with the
     open proposal (**Accept**), all classes, **Keep …** (confirms the class in effect), the weight,
     the class guide (**?**) and **Remove decision**. The choice is saved at once and stays on the vehicle (it does not move
     on); **Undo** takes it back like a verdict. A badge **Proposal …** shows an open proposal.
   - **Undo** (the button under the card, or `Ctrl+Z`) takes the verdicts back one after another and
     returns to each vehicle. The status and comment come back exactly, and a GT mark the verdict
     added is removed again. The review time becomes the
     time of the undo, or none for *Unreviewed*. Undoing *SF prelabel + OK* imports the prelabel
     there was before again and puts back the axles exactly as they were.
   - **Saving.** Verdicts are saved in the background, and the bar under the card shows how it went.
     If a save fails, for example because the file was changed elsewhere, the vehicle keeps its old
     review and the bar says so. *SF prelabel + OK* also leaves a label file changed elsewhere alone.
   - **The queue** is fixed when you start, so reviewed vehicles stay in it and **Back** reaches them.
     - The address holds the scope, the filter and the vehicle, so a reload carries on there.
     - The queue is then taken again: with *Unreviewed*, the vehicles reviewed so far are no longer
       in it.
   - **Skips.** The review remembers, per scope and per browser, which vehicles you skipped there.
     A skip counts once per session, and only on a vehicle that was shown without a verdict.
     - The queue takes the vehicles you skipped in other scopes first and those you skipped in this
       scope last, fewest skips first. The rest keep the order of the list.
     - The start page says how many vehicles that moves. **Forget skips** clears the skips of the
       chosen scope.
     - A verdict clears the vehicle's skip in its scope. The card shows a badge (**Skipped 2× here**,
       **Skipped elsewhere**) whose tooltip names the scopes.
   - **Label files.** Opening a vehicle creates its label file and imports its prelabel, as in the
     labeling view. The review also does this for the next vehicle, which it loads ahead (with its
     points and its selected frames).

   To use a phone, see [Exposing it on the network](#exposing-it-on-the-network).
6. **Phone edit.** The **Edit** tab of the phone view (`/edit`) fixes the axles, one vehicle at a
   time, with the same card as the review. It is made for a phone and works on a PC as well.
   - **Start.** Pick what to fix; each scope has its own default vehicles, changed with the filter
     chips and kept per browser (**Reset to default** brings them back).
     - *Fix Not OK*: the axles are off as a whole, so a drag moves **all** axles together, along
       the vehicle and up or down. By default it takes the **Not OK** vehicles whose GT is not
       marked incorrect.
     - *Fix bad GT*: the GT spacing is wrong, so a prelabel that depends on it placed the axles by
       a wrong spacing. A drag moves **one** axle; add and delete axles as needed. By default it
       takes the **Not OK** and **Unreviewed** vehicles with **GT incorrect**.
     - *Check for uncertain axles*: goes through the **OK** vehicles reviewed before the uncertainty
       marks existed (**Not checked for uncertain**). Mark the doubtful axles, then **Save + OK**;
       also when none needs a mark, which records the check, so the vehicle leaves the queue on
       every device.
     - *Review uncertain axles*: the vehicles with a marked axle (**Uncertain axle**, **Uncertain
       lift**), any review. Confirm with **Save + OK**, take a mark off, or fix the axle.
   - **The card** shows the side view and one close-up per axle (as in the review) with the axles
     you edit and the GT guide (not where the GT is marked incorrect); the selected-frames prelabel
     is not drawn here. The info line shows the GT check of the axles as they are now and **Edited**
     while there are unsaved changes. Without axles the side view fills the card.
   - **Move: All | One** (`M`) switches what a drag moves, for the open vehicle: each vehicle
     starts with the scope's default (*Fix Not OK*: All, *Fix bad GT*: One).
   - **Gestures.** One finger edits, two fingers pan and zoom the view under them, and a double tap
     fits it again.
     - In a close-up, a drag anywhere moves its axle (or all of them). On the side view a drag
       that starts at an axle moves all axles (*All*) or that axle (*One*); elsewhere it pans, so a
       pinch never drags the axles.
     - A drag moves the axles freely, after a few pixels (so a tap never moves one). With **Keep a
       drag to one direction** (start page, kept per browser) it keeps to the direction it starts
       in, along the vehicle or up and down, so a sideways drag never changes the height. When a
       drag ends, the other close-ups centre on their axles again.
     - A tap selects an axle (its close-up gets a frame). **Add** (`+`), then a tap, places a
       regular axle there, with the size of the others and its depth fitted on the points.
     - The tool buttons act on the selected axle: delete, lift axle / regular axle, radius −1 cm /
       +1 cm. With *All* the radius buttons change all axles. The undo button (`Ctrl+Z`) takes the
       edits of this vehicle back one by one.
     - **Uncertain** (the `?` button on the selected close-up, `U` / `Shift+U`) marks the selected
       axle: **Uncertain axle** (maybe not an axle) and **Uncertain lift** (maybe a raised lift axle,
       maybe not). Each save (also **Save + OK** without changes) records the check for uncertain
       axles.
     - On a PC the mouse drags like a finger, the right button pans, and the wheel zooms (keys:
       see [Keyboard](#keyboard)).
   - **Saving.** **Save + OK** writes the axles and marks them OK; **Save** writes them without a
     verdict (*Unreviewed*, to look at again later). Both go on to the next vehicle and are saved
     in the background, as the review's verdicts; **Undo save** takes the last save back (axles and
     review). A GT mark stays. **Skip** and **Back** go on without saving. With unsaved changes,
     they ask first, and so does leaving the edit. A save counts only once the vehicle has been
     shown for a moment, so the second tap of a double tap never saves the next one unseen.
   - **Bad data** (the warning button at the top right, `B`) marks the vehicle *Bad data* with a
     comment: tap one of the reasons used before on Bad data vehicles (the most used first), or
     type one. It is added to the comment there is, the edited axles are saved with it, and it goes
     on to the next vehicle, with **Undo save** as for the other saves.
   - **Skips** are remembered per scope and per browser, apart from the review's: the queue takes
     the vehicles skipped in the other scope first and those skipped in this one last.
7. **Phone class view.** The **Class** tab of the phone view (`/class`) decides on the vehicle
   class, one vehicle at a time and one tap per vehicle. It is made for a phone and works on a PC
   as well.
   - **Start.** Choose the vehicles with the filter chips. By default it takes those nobody decided
     on yet (**Not decided**); add **Proposal = DB** for those whose proposal agrees with the
     weighing station (one **Keep** each). The choice is kept per browser, and **Reset to default**
     brings the default back.
   - **The card** shows the side view of the whole vehicle with its axles and the GT guide (no
     close-ups), with **Aggregate | Selected frames** (`S`) as on the review card. Pinch zooms it,
     one finger pans it, a double tap fits it again. The info line shows the class in effect, the
     measured weight (the whole vehicle with any trailer) with a badge **Over …** when it is above
     the usual maximum of the class, and a badge **Proposal …** for an open proposal.
   - **The classes** are always on screen under the card (at the right on a phone on its side and
     on a PC): the 8 settable classes, with the weighing station's tagged **DB**, and **Accept …**
     (`A`) for an open proposal. A tap saves the class and opens the next vehicle. The DB class
     keeps the weighing station's class (*DB confirmed*); another one corrects it (*Corrected*).
     **Remove decision** takes a decision back. A tap counts only once the vehicle has been shown
     for a moment, so the second tap of a double tap never decides on the next vehicle unseen.
   - **Keep …** (`Enter`), between **Back** and **Skip**, is in the same place on every vehicle: it
     keeps the class in effect and opens the next vehicle, also a DB class that has no button (e.g.
     Sonstige). On a vehicle already decided it only goes on and writes nothing.
   - **?** (top right) opens the guide on choosing the class after TLS 2012 "8+1" (BASt), as far
     as a side view can tell, with the role of the weight.
   - **Only the class decision is saved**, in the background, as with the review's verdicts. The
     axles, the review and its comment stay as they are, and a better prelabel can still replace
     the label file (see 1). **Undo** takes the last class back and returns to the vehicle;
     **Back** and **Skip** go on without a decision.
   - **The queue** is fixed when you start: a decided vehicle stays in it and **Back** reaches it.
     The address holds the filter and the vehicle, so a reload carries on there. The vehicles you
     skipped here come last (remembered per browser, apart from the review's and the edit's).
   - **Label files.** Opening a vehicle creates its label file and imports its prelabel, as in the
     review; the next vehicle is loaded ahead.
8. **Table.** **Table** in the top bar lists all vehicles as rows (200 per page): day, id, source,
   class, weight, speed, labels, axles, the GT value and state, the GT mark, whether the prelabel
   uses the GT, review, comment, times and flags. Source, weight (kg) and speed (km/h) are
   `data_source_identifier`, `total_weight` and `speed` of `<uuid>.transform.json`. Click a column
   to sort; the id opens the vehicle in the labeling view, or in the viewer if **Settings** says so
   (on a phone always in the viewer).
   - **Find in steps.** Filter with the chips of the list, the vehicle id, *Comment contains* and *GT
     axle space contains*. **Add all shown** puts the rows into the selection, which stays when the
     filter changes: filter again and add more, **Remove shown**, or **Keep only shown** (the
     selection that also matches the filter). **Selected only** lists the selection itself.
     Shift+click selects a range of rows.
   - **Edit N selected…** changes all selected vehicles at once, in this order: the comment (remove a
     phrase, or replace it), the review status, the GT mark (mark or remove). Marking makes labels Not
     OK as **Mark GT incorrect** does; the dialog says how many. A vehicle without a label file gets
     one, as on opening it. For example, older reviews that said "Incorrect GT" in the comment: chip
     *Bad data*, comment contains "Incorrect GT", **Add all shown**, then **Edit selected…** with
     status *Unreviewed*, GT *Mark incorrect* and comment *Remove a phrase* "Incorrect GT".
     Afterwards only the vehicles the edit failed on stay selected.
   - **CSV** / **JSON** (export) downloads the selected rows (or, without a selection, the rows shown)
     with all columns, for other tools.
9. **Viewer.** **Viewer** in the top bar (`/view`, on a phone too) shows vehicles without changing
   anything: it never writes to the share, not even the label file and prelabel import that opening a
   vehicle in the labeling view does (the API's `GET /api/vehicles/<day>/<id>?readonly=true`). A
   vehicle never opened for labeling shows its prelabel (badge *Not opened yet*). Pick vehicles in
   the list with its filters, then:
   - **Aggregate**, **Selected frames** (`selected_frames.pcd`: all frames, or click the frame chips
     to hide some, Shift+click to show only one) or a single **Frame**;
   - **2D** (the side view) or **3D**, with the camera presets *Side*, *Top*, *Front*, *Iso* and
     *Orthographic* (no perspective);
   - **Overlays**: labels, prelabel, selected-frames prelabel, GT guide; **Colour** by lateral x,
     reflectivity, depth, none, or by frame (selected frames).

   The info line shows the review, class, weight, speed, the label gaps against the GT and the
   warnings. **Export image…** (`E`) downloads the view as a PNG on this device: 1×, 2× or 4× its
   size, optionally with print colours (light background), a transparent background or without the
   axis lines (grid, ground line, metre labels); the legend is not in the image. The dialog remembers
   its last settings in this browser (4× falls back to the largest size that fits). The address holds
   the vehicle, the frame and all these choices (and the list filters), so it can be shared or
   bookmarked. Colormap, colour scales and point sizes are those of **Settings**.
10. **Export.** **Export…** writes `EXPORT_DIR/<timestamp>/` containing:
   - `manifest.json`, listing the PCD path and label path of each exported aggregate and single frame
   - `labels/<day>/` with copies of the label files of all days (frames under `labels/<day>/<uuid>/`)

   Only label files with one of the chosen review statuses (default OK) are exported; the
   manifest gives the status of each. Items whose PCD has changed since labeling are skipped, and
   the manifest lists them. The uncertainty marks are in the copied label files
   (`axles[].uncertain_axle`, `axles[].uncertain_lift`, `uncertain_checked_at`).
   The class decision is in the aggregate's label file (`vehicle_class_review`, with the weighing
   station's class as `original`); each manifest item gives the weighing station's class
   (`vehicle_class`) and the vehicle's decision (`vehicle_class_review`, for its frames too). A
   decision on a vehicle you did not review for its axles is only exported with *Unreviewed*
   chosen as well.

   The export runs on the server as a job, not in the page; so do **Import…** and **Import
   prelabels**. If the phone locks, the connection drops (a VPN reconnecting) or the tab is
   reloaded, the page asks again until it gets through (the chip says *Connection lost* meanwhile)
   and then shows the outcome. While the job runs, a tap beside its dialog does not close it;
   **Hide** or ✕ only hides it. The chip then stays until you have seen the outcome: **Show
   result** opens the dialog again, **Dismiss** clears it. The prelabel import shows its counts
   and its first failures in the chip's panel.
11. **Switching to fresh folders.** When the preprocessing or the labeling changes, start over in
    new PCD, prelabel and label folders, and carry the old results over with an export:
    1. In the old setup, export **Bad data** (and OK / Not OK / Unreviewed if you want them too).
    2. Point the folders at the new ones. Keep `EXPORT_DIR`, or copy the export folder into the new
       one.
    3. **Import…** (top bar) lists the exports in `EXPORT_DIR` and in its day folders
       (`EXPORT_DIR/<day>/<timestamp>/`, from older setups); pick one.

    Each item goes to its day folder and is matched by vehicle id and frame. The day comes from the
    manifest; for exports from before the day folders it is the last folder of `roots.pcd`, and
    without one there the item is skipped (*day unknown*):
    - **Unchanged PCD** (same SHA-256): the whole label file comes over (axles, review, prelabel
      reference), whatever its status. Its `frame` / `single_frame` copies are refreshed from the
      current PCD folder. If the new prelabel differs, the prelabel panel offers it as usual.
    - **Changed PCD:** only **Bad data** comes over, as the review (status, comment, time) of the
      current labels, a GT mark set by a person (if the GT is the same) and the class decision
      (the class belongs to the vehicle, not to the PCD); the label file is created as on opening
      the item, with the new prelabel. Everything else is skipped (*PCD changed*).
    - A class decision of the current label file always stays.
    - Nothing already reviewed or edited in the new folder is overwritten, so running the import
      twice changes nothing. The result lists the skipped items with the reason.

**Settings** (top bar) holds the defaults of the view, stored per browser: dark, light or the
system's theme, colormap, point size (one for the aggregate, one for single frames), and the colour scale for lateral x and reflectivity: *auto* stretches
over the percentiles of each vehicle (reflectivity: logarithmic by default, so a few retroreflectors
don't wash out the rest); *fixed* uses one range for all vehicles. Depth has its own colours (the
colormap does not apply) and a window, −2 to 20 cm behind the near side by default. Changes made with the view tools
of the labeling view last for the session unless you click **Keep** under them. The minimum of
points for the frame list and the layout (hidden columns, unfolded filters, where table rows open)
are set there as well.

Changes are saved with `Ctrl+S`, and automatically when you switch vehicles. If a label file was
changed elsewhere (for example by the CLI), saving reports a conflict. You can then reload the file
or overwrite it with your version.

### Keyboard

| Key | Action |
|---|---|
| double-click / `A` | add an axle at the cursor (radius: the median of the other axles, else a typical one for the vehicle class; its depth is fitted automatically) |
| drag circle / rim handle | move it (`Shift`: keep its height, `Ctrl`: move all axles along the vehicle) / change its radius |
| `1`–`9`, `Esc` | select an axle / clear the selection |
| arrows, `Shift`+arrows | nudge the selected axle by 1 cm / 10 cm; with no axle selected: `←` `→` previous / next item of the open vehicle (aggregate, frames), `↑` `↓` previous / next vehicle in the filtered list |
| `[` `]` | change the radius by 1 cm (`Shift`: 10 cm) |
| `T`, `D`, `Del` | toggle lift axle, fit depth, delete |
| `U`, `Shift+U` | mark the selected axle Uncertain axle / Uncertain lift (again: take the mark off) |
| `G` | move the other regular axles onto the GT guide |
| `P`, `Shift+P` | prelabel overlay, selected-frames prelabel overlay |
| `S` | aggregate: show its own points / the points of `selected_frames.pcd` |
| `F`, `L`, `R` | fit the view, hide/show the vehicle list, hide/show the label panels |
| `O`, `N`, `B` | review OK (saves) / Not OK / Bad data (both focus the comment) |
| `,` `.` | previous / next item of the open vehicle, even with an axle selected |
| `PageDown` / `PageUp` | next / previous vehicle, even with an axle selected |
| `Ctrl+S`, `Ctrl+Z`, `Ctrl+Shift+Z` | save, undo, redo |
| `?` | this list, in the app (also **Shortcuts** in the top bar) |

In the scoped review (**Review**):

| Key | Action |
|---|---|
| `←` `→` | the left / right verdict of the scope |
| `↑` `↓` | skip (or the third verdict of the scope) / back |
| `Ctrl+Z`, `Backspace` | undo the last verdict |
| `B` | Bad data (with a comment) |
| `S` | the side view with the aggregate's points or with the selected frames |
| `F`, `Esc` | fit the views, end the review |

In the phone edit (**Edit**):

| Key | Action |
|---|---|
| `←` `→`, `↑` `↓` | move the axles (*All*) or the selected one (*One*) by 1 cm (`Shift`: 10 cm) |
| `[` `]` | radius of all axles (*All*) or of the selected one (*One*) −1 cm / +1 cm (`Shift`: 10 cm) |
| `1`–`9` | select an axle |
| `M` | Move: All / One |
| `A`, `Del`, `T` | add (then click where), delete, lift axle / regular axle |
| `U`, `Shift+U` | Uncertain axle / Uncertain lift on the selected axle |
| `Ctrl+Z`, `Ctrl+Shift+Z` | undo / redo an edit |
| `Enter`, `Shift+Enter` | Save + OK, Save (no verdict) |
| `B` | Bad data (with a comment) |
| `PageDown`, `PageUp` | skip, back |
| `Backspace` | undo the last save |
| `S` | the side view with the aggregate's points or with the selected frames |
| `F`, `Esc` | fit the views; cancel Add, or end the edit |

In the phone class view (**Class**):

| Key | Action |
|---|---|
| `1`–`8` | the classes in the order of the buttons (Pkw … Phantom): saves, then the next vehicle |
| `Enter` | keep the class in effect, then the next vehicle |
| `A` | accept the open proposal |
| `→` `←`, `PageDown` `PageUp` | skip, back |
| `Ctrl+Z`, `Backspace` | undo the last class |
| `?` | the guide on choosing the class |
| `S` | the side view with the aggregate's points or with the selected frames |
| `F`, `Esc` | fit the view, end the class view |

In the viewer (**Viewer**):

| Key | Action |
|---|---|
| `↑` `↓`, `PageUp` `PageDown` | previous / next vehicle in the filtered list |
| `←` `→`, `,` `.` | previous / next item of the vehicle (aggregate, frames) |
| `S`, `V` | aggregate / selected frames; 2D / 3D |
| `H`, `P`, `Shift+P`, `Shift+G` | overlays: labels, prelabel, selected-frames prelabel, GT guide |
| `C`, `F` | next colouring; fit the view (3D: the camera preset again) |
| `E`, `L` | export the view as an image; hide/show the vehicle list |
| wheel / drag / double-click | 2D: zoom / pan / fit (a phone: pinch, drag, double-tap) |

## CLI

```bash
docker compose run --rm api axel-labler import-prelabels   # --replace-updated: see Workflow 1
docker compose run --rm api axel-labler export --status ok bad_data   # any of ok, not_ok, bad_data, unreviewed
docker compose run --rm api axel-labler import-labels 20000101-120000   # an export in EXPORT_DIR (or <day>/<timestamp>)
```

## Development

- **Backend** (`backend/`, Python 3.12, uv, ruff):
  ```bash
  cd backend
  uv run ruff check && uv run pytest
  uv run axel-labler serve --pcd-dir /path/to/pcds --labels-dir /tmp/labels   # API on :8000
  uv run axel-labler schema   # after changing model.py: regenerates docs/schema/*.json
  ```
- **Frontend** (`frontend/`, Angular): no local Node is needed.
  - `docker compose -f docker-compose.yml -f docker-compose.dev.yml up` serves the dev server on
    `http://127.0.0.1:4200`, with live reload for both the API and the UI.
  - Tests: `docker compose -f docker-compose.yml -f docker-compose.dev.yml run --rm --no-deps ui-dev npm test`.
  - The TypeScript types for the file formats are generated from `docs/schema` before every
    build or test (`npm run gen:types`).
- `backend/src/axel_labler/model.py` is the single source of truth for the formats. After a change,
  regenerate the schemas, then update `docs/*.md` and `docs/examples/`. A test checks that the
  schemas and examples are in sync.
