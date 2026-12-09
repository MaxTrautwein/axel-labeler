import { inject } from '@angular/core';
import { CanActivateFn, Routes } from '@angular/router';

import { EditorStore } from './core/editor';
import { Settings } from './settings/settings';
import { Workspace } from './workspace/workspace';

/** Pending edits of the labeling view are saved first (navigation stops if that fails). */
const saveEdits: CanActivateFn = () => inject(EditorStore).save();

export const routes: Routes = [
  { path: '', component: Workspace },
  { path: 'v/:day/:id', component: Workspace },
  { path: 'v/:day/:id/f/:frame', component: Workspace },
  { path: 'settings', component: Settings },
  // all vehicles as a table: find in steps, select, edit together, export rows (loaded on demand)
  { path: 'table', loadComponent: () => import('./table/table').then((m) => m.Table), canActivate: [saveEdits] },
  // the scoped review (phone view), loaded on demand
  { path: 'review', loadComponent: () => import('./review/review-start').then((m) => m.ReviewStart), canActivate: [saveEdits] },
  { path: 'review/run', loadComponent: () => import('./review/review').then((m) => m.Review), canActivate: [saveEdits] },
  { path: '**', redirectTo: '' },
];
