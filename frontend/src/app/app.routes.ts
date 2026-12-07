import { Routes } from '@angular/router';

import { Settings } from './settings/settings';
import { Workspace } from './workspace/workspace';

export const routes: Routes = [
  { path: '', component: Workspace },
  { path: 'v/:day/:id', component: Workspace },
  { path: 'v/:day/:id/f/:frame', component: Workspace },
  { path: 'settings', component: Settings },
  { path: '**', redirectTo: '' },
];
