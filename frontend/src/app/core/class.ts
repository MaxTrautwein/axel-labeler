// The phone class view: its vehicles (one scope), the choices of its start page, the session.
import { Injectable } from '@angular/core';

import { VehicleClassEdit } from './models';
import { CardSession, parseFilter } from './review';
import { EMPTY_FILTER, VehicleFilter, filterToParams, sameFilter } from './vehicles';

/** The class view decides on the vehicle class; it has one scope, for its skips and its default vehicles. */
export interface ClassScope {
  id: 'class';
  filter: VehicleFilter;
}

/** By default the vehicles nobody decided on yet. */
export const CLASS_SCOPE: ClassScope = { id: 'class', filter: { ...EMPTY_FILTER, classCheck: ['undecided'] } };

/** Identifies a class session: the filter its queue was taken with. */
export function classSignature(filter: VehicleFilter): string {
  return JSON.stringify(['class', filterToParams(filter)]);
}

// --- choices of the start screen, stored per browser -------------------------------------------

export interface ClassPrefs {
  /** The vehicles last chosen (null: the scope's default). */
  filter: VehicleFilter | null;
}

export const CLASS_PREFS_KEY = 'axel-labler.class.v1';
/** Separate from the review's and the edit's, so a vehicle skipped here does not move up there. */
export const CLASS_SKIPS_KEY = 'axel-labler.class.skips.v1';

/** Stored JSON; a filter equal to the default counts as none. */
export function parseClassPrefs(raw: unknown): ClassPrefs {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const f = r['filter'] && typeof r['filter'] === 'object' ? parseFilter(r['filter']) : null;
  return { filter: f && !sameFilter(f, CLASS_SCOPE.filter) ? f : null };
}

export function serializeClassPrefs(p: ClassPrefs): unknown {
  return p.filter ? { filter: filterToParams(p.filter) } : {};
}

export function loadClassPrefs(): ClassPrefs {
  try {
    const text = localStorage.getItem(CLASS_PREFS_KEY);
    return parseClassPrefs(text ? JSON.parse(text) : null);
  } catch {
    return parseClassPrefs(null);
  }
}

export function saveClassPrefs(p: ClassPrefs): void {
  try {
    localStorage.setItem(CLASS_PREFS_KEY, JSON.stringify(serializeClassPrefs(p)));
  } catch {
    // storage unavailable: the choices last for this session only
  }
}

// --- the session -------------------------------------------------------------------------------

/** The phone class view: one tap decides on the class of the open vehicle and moves on. */
@Injectable({ providedIn: 'root' })
export class ClassSession extends CardSession<ClassScope> {
  constructor() {
    super(CLASS_SKIPS_KEY);
  }

  /** Decide on the class of the open item (only the decision is written), then the next. */
  pick(edit: VehicleClassEdit, text: string): void {
    this.setClass(edit, text, true);
  }
}
