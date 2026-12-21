import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** Outline icons on a 24 px grid (path data in the style of Lucide, ISC licence); circles and rects as paths. */
const ICONS = {
  'alert-circle': ['M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0', 'M12 8v4', 'M12 16h.01'],
  'alert-triangle': ['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3', 'M12 9v4', 'M12 17h.01'],
  'arrow-down-to-line': ['M12 17V3', 'm6 11 6 6 6-6', 'M19 21H5'],
  'arrow-up-from-line': ['m18 9-6-6-6 6', 'M12 3v14', 'M5 21h14'],
  check: ['M20 6 9 17l-5-5'],
  'chevron-down': ['m6 9 6 6 6-6'],
  'chevron-left': ['m15 18-6-6 6-6'],
  'chevron-right': ['m9 18 6-6-6-6'],
  'chevron-up': ['m18 15-6-6-6 6'],
  'circle-dashed': ['M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0'],
  copy: [
    'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z',
    'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2',
  ],
  download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5', 'M12 15V3'],
  /** Full screen: arrows out to the corners. */
  expand: ['m21 21-6-6m6 6v-4.8m0 4.8h-4.8', 'M3 16.2V21m0 0h4.8M3 21l6-6', 'M21 7.8V3m0 0h-4.8M21 3l-6 6', 'M3 7.8V3m0 0h4.8M3 3l6 6'],
  filter: ['M22 3H2l8 9.46V19l4 2v-8.54L22 3z'],
  'help-circle': ['M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0', 'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3', 'M12 17h.01'],
  info: ['M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0', 'M12 16v-4', 'M12 8h.01'],
  keyboard: [
    'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
    'M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10',
  ],
  maximize: ['M8 3H5a2 2 0 0 0-2 2v3', 'M21 8V5a2 2 0 0 0-2-2h-3', 'M3 16v3a2 2 0 0 0 2 2h3', 'M16 21h3a2 2 0 0 0 2-2v-3'],
  layers: [
    'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z',
    'm22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65', 'm22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65',
  ],
  menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  'more-horizontal': ['M13 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0', 'M20 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0', 'M6 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0'],
  'move-horizontal': ['m18 8 4 4-4 4', 'M2 12h20', 'm6 8-4 4 4 4'],
  'panel-left-close': ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M9 3v18', 'm16 15-3-3 3-3'],
  'panel-left-open': ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M9 3v18', 'm14 9 3 3-3 3'],
  'panel-right-close': ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M15 3v18', 'm8 9 3 3-3 3'],
  'panel-right-open': ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M15 3v18', 'm10 15-3-3 3-3'],
  plus: ['M5 12h14', 'M12 5v14'],
  redo: ['m15 14 5-5-5-5', 'M20 9H9.5a5.5 5.5 0 0 0 0 11H13'],
  refresh: [
    'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8', 'M21 3v5h-5',
    'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16', 'M8 16H3v5',
  ],
  'rotate-ccw': ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5'],
  search: ['M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0', 'm21 21-4.3-4.3'],
  /** Leave full screen: arrows in from the corners. */
  shrink: ['m15 15 6 6m-6-6v4.8m0-4.8h4.8', 'M9 19.8V15m0 0H4.2M9 15l-6 6', 'M15 4.2V9m0 0h4.8M15 9l6-6', 'M9 4.2V9m0 0H4.2M9 9 3 3'],
  /** Snap to GT: a guide line with two rungs. */
  snap: ['M12 3v18', 'M5 8h14', 'M5 16h14'],
  trash: ['M3 6h18', 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6', 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2'],
  undo: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'],
  upload: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm17 8-5-5-5 5', 'M12 3v12'],
  x: ['M18 6 6 18', 'm6 6 12 12'],
} satisfies Record<string, string[]>;

export type IconName = keyof typeof ICONS;

/** Decorative inline icon in the text colour; the control around it carries the accessible name. */
@Component({
  selector: 'app-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg [attr.width]="size()" [attr.height]="size()" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      [attr.stroke-width]="stroke()" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"
      [attr.stroke-dasharray]="name() === 'circle-dashed' ? '3 3' : null">
      @for (d of paths(); track $index) {
        <path [attr.d]="d" />
      }
    </svg>
  `,
  host: { 'aria-hidden': 'true' },
  styles: `:host { display: inline-flex; flex: none; vertical-align: -3px; } svg { display: block; }`,
})
export class Icon {
  readonly name = input.required<IconName>();
  readonly size = input(16);
  readonly stroke = input(2);
  readonly paths = computed(() => ICONS[this.name()]);
}
