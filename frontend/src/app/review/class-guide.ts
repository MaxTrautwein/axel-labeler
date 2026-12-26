import { Component, output } from '@angular/core';

import { DialogShell } from '../core/dialog';
import { Icon } from '../core/icon';

/**
 * How to choose the vehicle class: TLS 2012 "8+1" (BASt, Anhang 2) condensed to what a LiDAR side
 * view shows (shape, length, height, axles and gaps; no photo, no badge, no papers). Opened from the
 * class view (?), its start page, the class sheet and the class panel; rendered by the app shell.
 */
@Component({
  selector: 'app-class-guide',
  imports: [DialogShell, Icon],
  template: `
    <app-dialog labelledBy="cg-title" describedBy="cg-sub" (close)="closed.emit()">
      <div class="modal-header">
        <div class="ttl">
          <h2 id="cg-title" class="dlg-title">How to choose the class</h2>
          <p id="cg-sub" class="muted">TLS 2012 “8+1”, as far as a side view can tell</p>
        </div>
        <button type="button" class="btn btn-outline-secondary ib ghost close" aria-label="Close" data-autofocus (click)="closed.emit()">
          <app-icon name="x" [size]="20" />
        </button>
      </div>
      <div class="modal-body">
        <p>Judge the shape: height, length, the axles and the gaps between the parts. If the DB class is plausible, keep it.
          Correct it only when the shape clearly says otherwise.</p>

        <section aria-labelledby="cg-order">
          <h3 id="cg-order">In this order</h3>
          <ol>
            <li>A bus, also with a trailer → <b>Bus</b></li>
            <li>A tractor unit with a semi-trailer → <b>Sattel</b></li>
            <li>
              Otherwise: what is the front vehicle, and does it tow a trailer?
              <table class="table table-sm grid-table">
                <thead>
                  <tr><th scope="col"><span class="visually-hidden">Front vehicle</span></th><th scope="col">No trailer</th><th scope="col">Trailer</th></tr>
                </thead>
                <tbody>
                  <tr><th scope="row">Car</th><td>Pkw</td><td>Pkw+A</td></tr>
                  <tr><th scope="row">Van, up to 3.5 t</th><td>Liefer</td><td>Pkw+A</td></tr>
                  <tr><th scope="row">Truck, over 3.5 t</th><td>Lkw</td><td>Lkw+A</td></tr>
                </tbody>
              </table>
            </li>
            <li>Nothing fits, or you cannot decide → <b>Phantom</b></li>
          </ol>
        </section>

        <section aria-labelledby="cg-side">
          <h3 id="cg-side">In the side view</h3>
          <ul>
            <li><b>Pkw:</b> low, bonnet in front, 2 axles. SUVs, pick-ups and small box vans (Caddy, Kangoo) too.</li>
            <li><b>Liefer:</b> one van shell from front to back, short bonnet, often a high roof. Van-shaped people carriers
              (Multivan, Vito) too.</li>
            <li><b>Lkw:</b> a flat, upright cab over the engine, a separate body, large wheels. A tractor unit alone too.</li>
            <li><b>Sattel:</b> the semi-trailer's front lies over the tractor's rear axles and has no axle of its own; its axles
              sit at the back.</li>
            <li><b>Pkw+A, Lkw+A:</b> a gap (the drawbar may show as a thin line), then a trailer with its own axles.</li>
            <li><b>Bus:</b> one long, tall box (about 10–15 m, articulated 18 m), long overhangs, an even roof. The windows often
              show as a band with few points.</li>
          </ul>
        </section>

        <section aria-labelledby="cg-van">
          <h3 id="cg-van">Van or truck?</h3>
          <ul>
            <li>A closed van shell is Liefer, even when long or high.</li>
            <li>A cab over the engine with a gap to the body is Lkw, small light trucks too.</li>
            <li>A box, platform or tipper on a van cab is a borderline case: the weight may help.</li>
            <li>3 or more axles without a trailer: Lkw.</li>
            <li>Twin rear tyres, a high roof or a long wheelbase prove nothing.</li>
          </ul>
        </section>

        <section aria-labelledby="cg-weight">
          <h3 id="cg-weight">The weight</h3>
          <p>The station weighs the whole vehicle, any trailer included. The 3.5 t limit is the permissible weight, not the
            measured one.</p>
          <ul>
            <li>Over 3.5 t without a trailer supports Lkw for a goods vehicle. A clear car or van shape stays Pkw or Liefer.</li>
            <li>Up to 3.5 t proves nothing: an empty truck can be that light.</li>
            <li>With a trailer, the total says nothing about the towing vehicle.</li>
            <li>Above the usual maximum (Pkw, Liefer 3.5 t · Pkw+A 7 t · Lkw 32 t · Lkw+A 40 t · Sattel 44 t · Bus 40 t): an
              overload or a wrong reading, not another class. The badge <b>Over … t</b> says so.</li>
          </ul>
        </section>

        <section aria-labelledby="cg-special">
          <h3 id="cg-special">Special cases</h3>
          <ul>
            <li>Motorhome: by its base. Van → Liefer, truck chassis → Lkw.</li>
            <li>Articulated truck with an extra trailer → Sattel.</li>
            <li>Car transporter: the transporter's class, not its load's.</li>
            <li>Minibus: Bus with more than 9 seats. If you cannot tell, keep the DB class.</li>
            <li>Motorcycle, trike, quad, farm tractor, work machine: there is no button for these. Keep the DB class (e.g.
              Sonstige), else Phantom.</li>
          </ul>
        </section>

        <p class="keys muted">Keys in the class view: <kbd>1</kbd>–<kbd>8</kbd> class · <kbd>Enter</kbd> keep · <kbd>A</kbd> accept
          · <kbd>←</kbd> <kbd>→</kbd> back, skip · <kbd>Ctrl</kbd> <kbd>Z</kbd> undo · <kbd>?</kbd> this guide</p>
        <p class="src muted">
          Source: <a href="https://www.bast.de/DE/Publikationen/Regelwerke/Verkehrstechnik/Unterseiten/V5-tls-2012.pdf?__blob=publicationFile&amp;v=1"
            target="_blank" rel="noopener">TLS 2012, Anhang 2 (PDF, BASt)</a>.
          TLS codes: Pkw 7 · Pkw+A 2 · Liefer 11 · Lkw 3 · Lkw+A 8 · Sattel 9 · Bus 5 · Sonstige ≈ 6 nk Kfz. Phantom is not a
          TLS class.
        </p>
      </div>
    </app-dialog>
  `,
  styles: `
    .modal-header { align-items: flex-start; }
    .ttl { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .ttl p { margin: 0; font-size: 12px; line-height: 16px; }
    .close { flex: none; width: var(--touch-min); min-height: var(--touch-min); margin: -6px calc(-1 * var(--space-2)) 0 0; color: var(--muted); }
    .close:hover { color: var(--fg); }
    .modal-body { gap: var(--space-4); }
    section { display: flex; flex-direction: column; gap: var(--space-1); }
    h3 { margin: 0; font-size: 14px; line-height: 20px; }
    ol, ul { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: var(--space-1); }
    li::marker { color: var(--muted); }
    .grid-table { width: auto; margin: var(--space-1) 0 var(--space-1); }
    .grid-table th, .grid-table td { padding: var(--space-1) var(--space-2); }
    .grid-table tbody th { font-weight: 400; color: var(--muted); }
    .grid-table tbody td { font-weight: 700; }
    .src, .keys { font-size: 12px; line-height: 16px; }
    .src a { overflow-wrap: anywhere; }
    /* the keys only matter with a keyboard */
    .keys { display: none; }
    @media (hover: hover) and (pointer: fine) { .keys { display: block; } }
    /* a finger: read on a phone, larger text (as the class view) */
    @media (pointer: coarse) {
      .modal-body { font-size: 16px; line-height: 24px; }
      h3 { font-size: 16px; line-height: 24px; }
      .grid-table { font-size: 14px; line-height: 20px; }
    }
    @media (max-width: 576px) {
      .modal-header { padding: var(--space-3) var(--space-4); }
      .modal-body { padding: var(--space-4); }
    }
    /* a phone on its side: little height, more of it for the text */
    @media (orientation: landscape) and (max-height: 500px) {
      .modal-header { padding: var(--space-2) var(--space-4); }
      .modal-body { padding: var(--space-3) var(--space-4); gap: var(--space-3); }
    }
  `,
})
export class ClassGuide {
  readonly closed = output<void>();
}
