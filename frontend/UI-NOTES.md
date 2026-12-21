# UI notes

Open points from the redesign (Clear design system, compact variant) for later UI work.

## Needs the API

- **Export count.** The export dialog cannot say "Export N files": the vehicle summaries carry the
  review status of aggregates only, not of their single frames. A dry run of the export (or the
  per-status counts in `/api/vehicles`) would allow it.
- **Import count.** "Import prelabels" has no count for the same reason: prelabels of single frames
  are not in the summaries. (Its confirmation and progress are there: `/api/health` reports the
  running task.) Its *Also replace changed prelabels* option counts the aggregates from the last
  rescan only; files changed since then show up in the result.
- **Progress in other tabs.** A tab follows a running task (rescan, import, export, startup) only
  once it sees it: when it loads, or at the end of a task of its own. Otherwise its opening and
  saving just wait. Polling the health all the time (or a push from the API) would show it
  everywhere.

## Layout

- **Tool groups on a laptop.** At 1366 px with both columns open, the floating axle tools and view
  tools on the side view need two rows (below about 1040 px of side view the axle tools are
  icons only). A vertical axle toolbar along the left edge would keep the top free.
- **Right column width.** It is 440 px (the design said 420) so that the axle table fits without
  scrolling. The table therefore has no delete button per row: delete with `Del` or "Delete axle"
  on the side view. Bring it back if people miss it.
- **Settings menu.** The section menu does not highlight the section in view.

## Accessibility

- **Lower view tabs.** They are tabbable buttons with `role="tab"`, without the arrow-key movement
  of the ARIA tabs pattern, because `←` / `→` step through the frames.
- **Canvases.** Axles can be selected with `1`–`9` and from the axle table, but the side view has
  no keyboard panning or zoom (only `F` to fit).
- **Contrast check.** The Clear tokens are made to pass (text 4.5:1, edges and icons 3:1); colours
  added later (canvas palettes, frame colours of the close-ups) should be checked the same way.

## Review view (phone)

- **Shake and screen.** Shake to undo (motion events) and keeping the screen on (wake lock) need a
  secure context: HTTPS, or `localhost` (USB port forwarding). The app serves plain HTTP, so they are
  left out; they would fit in `review/review.ts`.
- **Thresholds.** The swipe distances and speeds (`SWIPE` in `core/gestures.ts`) are starting values;
  tune them on the phone.
- **Edge back gesture.** Android's back swipe from the screen edge cannot be blocked; it leaves the
  review. Forward comes back to the same vehicle, because the address holds it.
- **After a reload** the queue is taken again from the filter, so the progress counts what is left.
- **Undo and review time.** Undo restores status and comment, not `reviewed_at`; the API keeps no
  history of reviews.
- **Custom scopes** can be added and deleted, not edited. They have two verdicts; a third one (on
  swipe up) and *SF prelabel + OK* exist only in the built-in scopes.
- **Skips** are kept per browser (`localStorage`), as the scope choices are, so a phone and a PC
  each have their own. Undoing a verdict does not bring back the skip it cleared.
- **SF prelabel + OK** is two writes (import, then the review). If the second fails, the label file
  keeps the selected-frames prelabel unreviewed; the card reloads and shows it.
- **Key hints** on the buttons show only with a mouse (`pointer: fine`).
- **Canvases.** The views are not readable by screen readers; the line above them says the state in
  words.

## Viewer

- **No legend in the image.** The exported PNG is the view only (by choice); the file name says the
  base and the view. Drawing the legend into it would be the next step if images need it.
- **Frame colours** repeat after 10 frames (`FRAME_COLORS`), so more selected frames share colours.
  Light canvases (light theme, print colours) use a darker set of the same hues (`FRAME_COLORS_LIGHT`).
- **Size limit.** On touch screens 4× is offered only up to about 16.7 megapixels (iOS canvas
  limit); other browsers allow far more. Not measured on real phones.
- **No share or copy.** Sharing a file and copying an image need a secure context (HTTPS); the app
  serves plain HTTP, so the image is downloaded.
- **Full screen** is not offered where the browser has no Fullscreen API (iPhone Safari).
- **Camera** is not in the address: a shared 3D link opens at its preset, not at a hand-turned view.
- **3D colours** now go through three.js colour management, so they match the 2D views (before, the
  3D points were drawn somewhat lighter than the colormap).

## Other

- **Font.** The design uses Atkinson Hyperlegible. The app keeps the system font (closed network,
  no font dependency); self-host it, e.g. from the `@fontsource` package, if wanted.
- **Long lists.** The vehicle list renders every row (two lines with badges). If it gets slow with
  many thousand vehicles, render only the visible rows.
