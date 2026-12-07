# axel-labler frontend

Angular UI of Axel Labler. Build, run and test it via Docker; see the repository README.

Styling: Bootstrap 5 (CSS only, bundled from npm through `angular.json`; no Bootstrap JS) with the
colours, sizes and component looks of the Clear design system in its compact variant (14 px text,
32 px controls, status always in words or icons, not colour alone).

- `src/styles.css` maps Clear's tokens per theme (`data-bs-theme`: dark, light, or following the
  system) onto Bootstrap's variables and holds the shared classes: `.c-badge`, `.c-alert`, `.panel`,
  `.fbar` (floating tool groups), `.seg`. The canvas colours are in `core/colors.ts` `PALETTES`.
- Icons: `<app-icon name="…">` (`core/icon.ts`), inline outline SVGs; no icon font, no glyphs.
- Dialogs: `<app-dialog>` and `ConfirmService` (`core/dialog.ts`) instead of `window.confirm()`.
- Touch: the review view (`review/`) handles pointer events itself (`core/gestures.ts`: swipes,
  pinch, double tap); no gesture library. Its views only draw. On a phone it uses 16 px text and
  40 px or larger touch targets, as Clear's touch rule asks.

Ideas for later UI work: `UI-NOTES.md`.
