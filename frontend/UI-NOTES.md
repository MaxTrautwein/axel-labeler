# UI notes

Open points from the redesign (Clear design system, compact variant) for later UI work.

## Needs the API

- **Export count.** The export dialog cannot say "Export N files": the vehicle summaries carry the
  review status of aggregates only, not of their single frames. A dry run of the export (or the
  per-status counts in `/api/vehicles`) would allow it.
- **Import count.** "Import prelabels" has no count for the same reason: prelabels of single frames
  are not in the summaries. (Its confirmation and progress are there: `/api/health` reports the
  running task.)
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

## Other

- **Font.** The design uses Atkinson Hyperlegible. The app keeps the system font (closed network,
  no font dependency); self-host it, e.g. from the `@fontsource` package, if wanted.
- **Long lists.** The vehicle list renders every row (two lines with badges). If it gets slow with
  many thousand vehicles, render only the visible rows.
