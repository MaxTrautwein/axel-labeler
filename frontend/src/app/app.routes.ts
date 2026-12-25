import { inject } from '@angular/core';
import { CanActivateFn, CanDeactivateFn, Routes } from '@angular/router';

import { EditorStore } from './core/editor';
import { Settings } from './settings/settings';
import { Workspace } from './workspace/workspace';

/** Pending edits of the labeling view are saved first (navigation stops if that fails). */
const saveEdits: CanActivateFn = () => inject(EditorStore).save();
/** The phone edit asks before unsaved axle edits are left behind. */
const keepDraft: CanDeactivateFn<{ canLeave(): Promise<boolean> }> = (c) => c.canLeave();

export const routes: Routes = [
  { path: '', component: Workspace },
  { path: 'v/:day/:id', component: Workspace },
  { path: 'v/:day/:id/f/:frame', component: Workspace },
  { path: 'settings', component: Settings },
  // all vehicles as a table: find in steps, select, edit together, export rows (loaded on demand)
  { path: 'table', loadComponent: () => import('./table/table').then((m) => m.Table), canActivate: [saveEdits] },
  // the viewer: look at vehicles in 2D or 3D and export the view as an image; read-only (loaded on demand)
  { path: 'view', loadComponent: () => import('./viewer/viewer').then((m) => m.Viewer), canActivate: [saveEdits] },
  { path: 'view/:day/:id', loadComponent: () => import('./viewer/viewer').then((m) => m.Viewer), canActivate: [saveEdits] },
  { path: 'view/:day/:id/f/:frame', loadComponent: () => import('./viewer/viewer').then((m) => m.Viewer), canActivate: [saveEdits] },
  // the scoped review (phone view), loaded on demand
  { path: 'review', loadComponent: () => import('./review/review-start').then((m) => m.ReviewStart), canActivate: [saveEdits] },
  { path: 'review/run', loadComponent: () => import('./review/review').then((m) => m.Review), canActivate: [saveEdits] },
  // the phone edit: fix the axles of a scope's vehicles, loaded on demand
  { path: 'edit', loadComponent: () => import('./edit/edit-start').then((m) => m.EditStart), canActivate: [saveEdits] },
  {
    path: 'edit/run', loadComponent: () => import('./edit/edit').then((m) => m.Edit),
    canActivate: [saveEdits], canDeactivate: [keepDraft],
  },
  // the phone class view: decide the vehicle class, one tap per vehicle, loaded on demand
  { path: 'class', loadComponent: () => import('./class/class-start').then((m) => m.ClassStart), canActivate: [saveEdits] },
  { path: 'class/run', loadComponent: () => import('./class/class-run').then((m) => m.ClassRun), canActivate: [saveEdits] },
  { path: '**', redirectTo: '' },
];
