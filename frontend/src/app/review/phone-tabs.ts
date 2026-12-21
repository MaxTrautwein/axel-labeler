import { Component } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';

import { Icon } from '../core/icon';

/** Head of the phone start pages: Review | Edit | View, and the way back to the labeling view. */
@Component({
  selector: 'app-phone-tabs',
  imports: [RouterLink, RouterLinkActive, Icon],
  template: `
    <nav class="tabs" aria-label="Phone views">
      <a routerLink="/review" routerLinkActive #r="routerLinkActive" [attr.aria-current]="r.isActive ? 'page' : null"
        title="Give verdicts, two or three at a time">Review</a>
      <a routerLink="/edit" routerLinkActive #e="routerLinkActive" [attr.aria-current]="e.isActive ? 'page' : null"
        title="Fix the axles of Not OK vehicles and of those with a wrong GT">Edit</a>
      <a routerLink="/view" title="Look at vehicles in 2D or 3D and save the view as an image; changes nothing">View</a>
    </nav>
    <a routerLink="/" class="btn btn-outline-secondary"><app-icon name="chevron-left" />Labeling</a>
  `,
  styles: `
    :host { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
    .tabs { display: flex; gap: 4px; padding: 4px; border-radius: 12px; background: var(--bg-hover); }
    .tabs a {
      display: inline-flex; align-items: center; min-height: 40px; padding: 0 20px; border-radius: 8px;
      font-size: 18px; font-weight: 700; color: var(--muted); text-decoration: none;
    }
    .tabs a[aria-current='page'] { background: var(--bg-raised); color: var(--accent); box-shadow: var(--shadow-raised); }
    .btn { min-height: 40px; --bs-btn-font-size: 16px; }
  `,
})
export class PhoneTabs {}
