import { Component, computed, inject, input, output } from '@angular/core';

import { AppState } from '../core/app-state';
import { GT_WORD, compareGt } from '../core/gt';
import { Icon, IconName } from '../core/icon';
import { shortId, splitKey } from '../core/keys';
import { AxelLabels, AxelPrelabel, GtState, LabelAxle, REVIEW_STATUS_TEXT, ReviewStatus, prelabelSourceOf } from '../core/models';
import { Clouds, Verdict } from '../core/review';
import {
  REVIEW_ICON, VehicleStore, WEIGHT_TITLE, classCorrected, classShort, classTitle, effectiveClass, weightHint, weightText,
} from '../core/vehicles';

export type Tone = 'success' | 'danger' | 'warning' | 'neutral';

export const STATUS_TONE: Record<Verdict, Tone> = {
  ok: 'success', not_ok: 'danger', bad_data: 'warning', unreviewed: 'neutral', gt_incorrect: 'warning',
  class_keep: 'neutral', class_accept: 'neutral',
};
const GT_ICON: Record<GtState, IconName> = {
  match: 'check', gap_mismatch: 'x', count_mismatch: 'x', missing: 'circle-dashed', invalid: 'alert-triangle',
  incorrect: 'alert-triangle',
};

/**
 * The info line of a phone card: id, day, class, axles (the weight, if asked for), GT and review
 * state, then notes (skipped, selected-frames prelabel, PCD changed, selected frames, edited) and the
 * comment.
 */
@Component({
  selector: 'app-card-info',
  imports: [Icon],
  template: `
    @if (info(); as i) {
      <span class="mono id">{{ i.id }}</span>
      <span class="muted">{{ i.day }}</span>
      @if (classEditable()) {
        <button type="button" class="cls" [title]="i.clsTitle + ' (tap to change)'" (click)="classTap.emit()">{{ i.cls || 'Class?' }}</button>
      } @else if (i.cls) {
        <span [title]="i.clsTitle">{{ i.cls }}</span>
      }
      @if (i.proposal; as p) {
        <span class="c-badge c-badge--info" [title]="p.title">{{ p.text }}</span>
      }
      @if (i.axles) { <span>{{ i.axles }}</span> }
      @if (weightInfo(); as w) {
        <span class="wt" [title]="weightTitle">{{ w.text }}</span>
        @if (w.hint; as h) {
          <span class="c-badge c-badge--icon c-badge--warning" [title]="h.text"><app-icon name="alert-triangle" [size]="14" [stroke]="2.5" />{{ h.badge }}</span>
        }
      }
      @if (i.gt; as g) {
        <span class="c-badge c-badge--icon c-badge--{{ g.tone }}"><app-icon [name]="g.icon" [size]="14" [stroke]="2.5" />{{ g.text }}</span>
      }
      <span class="c-badge c-badge--icon c-badge--{{ i.status.tone }}"><app-icon [name]="i.status.icon" [size]="14" [stroke]="2.5" />{{ i.status.text }}</span>
      @if (uncertain(); as u) {
        <span class="c-badge c-badge--icon c-badge--warning" [title]="u.title"><app-icon name="help-circle" [size]="14" [stroke]="2.5" />{{ u.text }}</span>
      }
      @if (edited()) { <span class="c-badge c-badge--info" title="The axles were changed and are not saved yet">Edited</span> }
      @if (skipped(); as sk) {
        <span class="c-badge c-badge--icon c-badge--neutral" [title]="sk.title"><app-icon name="chevron-up" [size]="14" [stroke]="2.5" />{{ sk.text }}</span>
      }
      @if (sfInfo(); as sf) {
        <span class="c-badge c-badge--icon c-badge--{{ sf.tone }}" [title]="sf.title"><app-icon [name]="sf.icon" [size]="14" [stroke]="2.5" />{{ sf.text }}</span>
        @if (sf.inUse) { <span class="c-badge c-badge--info" title="The prelabel in use is the selected-frames one">SF in use</span> }
      }
      @if (i.stale) { <span class="c-badge c-badge--warning">PCD changed</span> }
      @if (framesNote(); as fn) { <span class="c-badge c-badge--{{ fn.tone }}" [title]="fn.title">{{ fn.text }}</span> }
      @if (i.comment) { <span class="comment" [title]="i.comment">“{{ i.comment }}”</span> }
    }
  `,
  styles: `
    :host { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; font-size: 14px; line-height: 20px; }
    .id { font-weight: 700; }
    .wt { font-variant-numeric: tabular-nums; }
    .cls {
      min-height: 32px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--border-strong);
      background: var(--bg-raised); color: var(--fg); font: inherit;
    }
    .cls:hover { background: var(--bg-hover); }
    .comment { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
    /* a phone on its side: little height, one line */
    @media (orientation: landscape) and (max-height: 500px) { :host { flex-wrap: nowrap; overflow: hidden; white-space: nowrap; } }
  `,
})
export class CardInfo {
  private readonly app = inject(AppState);
  private readonly vehicles = inject(VehicleStore);

  readonly key = input.required<string>();
  /** The label file as shown (null: not loaded yet). */
  readonly doc = input<AxelLabels | null>(null);
  /** The axles shown (on the edit card: those being edited). */
  readonly axles = input<readonly LabelAxle[]>([]);
  readonly clouds = input<Clouds | null>(null);
  readonly stale = input(false);
  /** The card draws the selected-frames prelabel: this one (null: the vehicle has none). */
  readonly sf = input<AxelPrelabel | null | undefined>(undefined);
  /** Without a selected-frames prelabel, some verdicts are closed (the tooltip says so). */
  readonly sfNeeded = input(false);
  readonly skipped = input<{ text: string; title: string } | null>(null);
  readonly edited = input(false);
  /** The class is a button (aggregates): a tap asks to change it (`classTap`). */
  readonly classEditable = input(false);
  readonly classTap = output<void>();
  /** Show the measured weight after the axles, with a hint when it is above the class's usual maximum (class view). */
  readonly weight = input(false);
  readonly weightTitle = WEIGHT_TITLE;

  private readonly summary = computed(() => this.vehicles.all().find((v) => v.id === this.key()) ?? null);
  /** The vehicle's GT is marked incorrect. */
  private readonly gtMarked = computed(() => !!this.doc()?.ground_truth_incorrect);

  readonly info = computed(() => {
    const k = this.key();
    const doc = this.doc();
    const s = this.summary();
    const regular = this.axles().filter((a) => a.type === 'axle');
    const lift = this.axles().length - regular.length;
    const gt = compareGt(doc?.ground_truth?.axle_space, regular.map((a) => a.y), this.app.config().gt_tolerance_m);
    const gtState: GtState = this.gtMarked() ? 'incorrect' : gt.state;
    const status = doc?.review.status ?? s?.review_status ?? 'unreviewed';
    return {
      id: shortId(k),
      day: splitKey(k).day,
      cls: s ? classShort(effectiveClass(s)) + (classCorrected(s) ? '*' : '') : '',
      clsTitle: s ? classTitle(s) : '',
      proposal: s?.vehicle_class_proposal_open
        ? {
            text: `Proposal ${classShort(s.vehicle_class_proposal)}`,
            title: `Class proposal: ${s.vehicle_class_proposal}${s.vehicle_class_proposal_reason ? ` (“${s.vehicle_class_proposal_reason}”)` : ''}`,
          }
        : null,
      axles: doc ? `${regular.length} axle${regular.length === 1 ? '' : 's'}${lift ? ` + ${lift} lift` : ''}` : '',
      gt: doc ? { text: gtState === 'missing' ? 'No GT' : `GT ${GT_WORD[gtState].text.toLowerCase()}`, tone: GT_WORD[gtState].tone, icon: GT_ICON[gtState] } : null,
      status: { text: REVIEW_STATUS_TEXT[status], tone: STATUS_TONE[status], icon: REVIEW_ICON[status] },
      comment: doc?.review.comment ?? '',
      stale: this.stale(),
    };
  });

  /** `3,900 kg` and the hint for the class in effect (null: not asked for, or no weight). */
  readonly weightInfo = computed(() => {
    const s = this.summary();
    const w = s?.total_weight ?? null;
    if (!this.weight() || !s || w === null) return null;
    return { text: weightText(w), hint: weightHint(w, effectiveClass(s)) };
  });

  /** `2 uncertain`, with the marked axles (numbered front first, as drawn) in the tooltip; null: none. */
  readonly uncertain = computed<{ text: string; title: string } | null>(() => {
    const marked = this.axles()
      .map((a, i) => {
        const why = [...(a.uncertain_axle ? ['maybe not an axle'] : []), ...(a.uncertain_lift ? ['lift or not'] : [])];
        return why.length ? `${i + 1} (${why.join('; ')})` : null;
      })
      .filter((s): s is string => s !== null);
    return marked.length ? { text: `${marked.length} uncertain`, title: `Uncertain: ${marked.join(', ')}` } : null;
  });

  /** The selected-frames prelabel against the GT, and whether it is the prelabel in use. */
  readonly sfInfo = computed<{ text: string; tone: Tone; icon: IconName; title: string; inUse: boolean } | null>(() => {
    const doc = this.doc();
    const sf = this.sf();
    if (sf === undefined || !doc) return null;
    if (!sf) {
      return {
        text: 'No SF prelabel', tone: 'neutral', icon: 'circle-dashed', inUse: false,
        title: this.sfNeeded()
          ? 'This vehicle has no selected-frames prelabel: only the other verdicts are open.'
          : 'This vehicle has no selected-frames prelabel.',
      };
    }
    const regular = sf.axles.filter((a) => a.type === 'axle');
    const state = compareGt(doc.ground_truth?.axle_space ?? sf.ground_truth?.axle_space, regular.map((a) => a.y), this.app.config().gt_tolerance_m).state;
    const lift = sf.axles.length - regular.length;
    return {
      text: state === 'missing' ? 'SF prelabel' : `SF GT ${GT_WORD[state].text.toLowerCase()}`,
      tone: GT_WORD[state].tone,
      icon: GT_ICON[state],
      inUse: prelabelSourceOf(doc) === 'selected_frames',
      title: `Selected-frames prelabel (SF1…, dashed): ${regular.length} axle${regular.length === 1 ? '' : 's'}${lift ? ` + ${lift} lift` : ''}`,
    };
  });

  /** A note on the selected frames of the item. */
  readonly framesNote = computed<{ text: string; tone: Tone; title: string } | null>(() => {
    const c = this.clouds();
    if (!c) return null;
    if (c.framesError) {
      return {
        text: 'Selected frames failed', tone: 'warning',
        title: `Loading selected_frames.pcd failed: ${c.framesError}. The views show the aggregate.`,
      };
    }
    if (!c.frames) {
      return { text: 'No selected frames', tone: 'neutral', title: 'This vehicle has no selected_frames.pcd: the views show the aggregate.' };
    }
    if (!c.frames.sameTransform) {
      return {
        text: 'Other transform', tone: 'warning',
        title: 'selected_frames.pcd was made with another transform than the aggregate: the labels can be off by a few cm on its points.',
      };
    }
    return null;
  });
}
