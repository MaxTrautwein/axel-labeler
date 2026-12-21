import { Component, ElementRef, computed, effect, input, linkedSignal, output, signal, viewChild } from '@angular/core';

import { Palette } from '../core/colors';
import { DialogShell } from '../core/dialog';
import { downloadBlob } from '../core/download';
import { Icon } from '../core/icon';
import {
  EXPORT_SCALES, ExportScale, MAX_PIXELS, MAX_PIXELS_TOUCH, ViewSnapshot, cleanName, exportSize, fitScale, loadViewerPrefs, saveViewerPrefs,
} from '../core/viewer';

/** Room of the preview (CSS px). */
const THUMB_W = 480;
const THUMB_H = 240;

/** Export the current view as a PNG, downloaded on this device; the options of the last export are kept per browser. */
@Component({
  selector: 'app-export-dialog',
  imports: [DialogShell, Icon],
  template: `
    <app-dialog labelledBy="xi-title" (close)="closed.emit()">
      <div class="modal-header">
        <h2 id="xi-title" class="dlg-title">Export image</h2>
        <button type="button" class="btn btn-sm btn-outline-secondary ib ghost" aria-label="Close" (click)="closed.emit()"><app-icon name="x" /></button>
      </div>
      <div class="modal-body">
        <div class="thumb" [class.checker]="transparent()"><canvas #thumb aria-label="Preview of the image" role="img"></canvas></div>
        <div class="size">
          <span class="fw-bold" id="xi-size">Size</span>
          <div class="seg" role="group" aria-labelledby="xi-size">
            @for (s of scales; track s) {
              <button type="button" [attr.aria-pressed]="scale() === s" [disabled]="!sizes()[s].ok" (click)="pickScale(s)"
                [title]="sizes()[s].ok ? sizes()[s].w + ' × ' + sizes()[s].h + ' px' : 'Too large for this device'">{{ s }}×</button>
            }
          </div>
          <span class="mono">{{ fmt(size().w) }} × {{ fmt(size().h) }} px</span>
          @if (!sizes()[4].ok) { <span class="small muted">4×: too large for this device</span> }
        </div>
        <div class="opts">
          <label class="check"><input type="checkbox" [checked]="print()" (change)="print.set($any($event.target).checked); remember()" data-autofocus />
            <span><b>Print colours</b><br /><span class="muted">Light background and dark lines, whatever the theme.</span></span></label>
          <label class="check"><input type="checkbox" [checked]="transparent()" (change)="transparent.set($any($event.target).checked); remember()" />
            <span><b>Transparent background</b><br /><span class="muted">The points and lines keep their colours.</span></span></label>
          <label class="check"><input type="checkbox" [checked]="hideAxes()" (change)="hideAxes.set($any($event.target).checked); remember()" />
            <span><b>Hide axis lines</b><br /><span class="muted">No grid, ground line or metre labels.</span></span></label>
        </div>
        <div class="field">
          <label for="xi-name" class="fw-bold">File name</label>
          <div class="name">
            <input id="xi-name" class="form-control form-control-sm mono" type="text" spellcheck="false" [value]="name()"
              (input)="name.set($any($event.target).value)" (keydown.enter)="download()" />
            <span class="mono muted">.png</span>
          </div>
        </div>
        <p class="small muted">The image shows the view as it is now, without the legend.</p>
        @if (error(); as err) {
          <div class="c-alert c-alert--danger" role="alert">
            <app-icon name="alert-circle" [size]="20" />
            <div class="c-alert__body">{{ err }}</div>
          </div>
        }
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-sm btn-outline-secondary" (click)="closed.emit()">Cancel</button>
        <button type="button" class="btn btn-sm btn-primary" [disabled]="busy() || !size().ok" (click)="download()">
          <app-icon name="download" />{{ busy() ? 'Exporting…' : 'Download PNG' }}
        </button>
      </div>
    </app-dialog>
  `,
  styles: `
    .thumb { display: grid; place-items: center; min-height: 120px; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
    .thumb canvas { display: block; max-width: 100%; }
    /* a checkerboard behind a transparent image */
    .thumb.checker {
      background: repeating-conic-gradient(var(--bg-hover) 0% 25%, var(--bg-raised) 0% 50%) 0 0 / 16px 16px;
    }
    .size { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
    .opts { display: flex; flex-direction: column; gap: 12px; }
    .opts .check { align-items: flex-start; gap: 8px; }
    .opts input { margin-top: 2px; }
    .field { display: flex; flex-direction: column; gap: 4px; }
    .name { display: flex; align-items: center; gap: 4px; }
    .name input { flex: 1; min-width: 0; }
    @media (pointer: coarse) {
      .btn, .form-control, .seg > button { min-height: 40px; }
      .form-control { font-size: 16px; }
      .seg > button { padding: 0 16px; }
    }
    @media (max-width: 576px) {
      .modal-body { padding: 16px; }
      .modal-footer { padding: 12px 16px; }
    }
    @media (orientation: landscape) and (max-height: 500px) {
      .modal-body { padding: 12px 16px; gap: 12px; }
      .modal-footer { padding: 8px 16px; }
      .thumb { display: none; }
    }
  `,
})
export class ExportDialog {
  /** The view to export. */
  readonly view = input.required<ViewSnapshot>();
  readonly defaultName = input.required<string>();
  /** Palette and colour table of the image: the screen's, or (print) the light ones. */
  readonly look = input.required<(print: boolean) => { palette: Palette; table: readonly string[] }>();
  readonly closed = output<void>();

  readonly scales = EXPORT_SCALES;
  readonly fmt = (n: number) => n.toLocaleString('en-US');
  private readonly thumb = viewChild.required<ElementRef<HTMLCanvasElement>>('thumb');
  private readonly maxPixels = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
    ? MAX_PIXELS_TOUCH : MAX_PIXELS;
  /** The size of the view when the dialog opened. */
  private readonly css = computed(() => this.view().cssSize());
  readonly sizes = computed(() => {
    const { w, h } = this.css();
    const max = this.view().maxSide();
    return Object.fromEntries(EXPORT_SCALES.map((s) => [s, exportSize(w, h, s, this.maxPixels, max)])) as Record<ExportScale, ReturnType<typeof exportSize>>;
  });
  private readonly prefs = loadViewerPrefs().export;
  /** The size of the last export, or the largest below it that fits this device. */
  readonly scale = linkedSignal<ExportScale>(() => fitScale(this.prefs.scale, (s) => this.sizes()[s].ok));
  readonly size = computed(() => this.sizes()[this.scale()]);
  readonly print = signal(this.prefs.print);
  readonly transparent = signal(this.prefs.transparent);
  readonly hideAxes = signal(this.prefs.hideAxes);
  readonly name = linkedSignal(() => this.defaultName());
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  constructor() {
    // the preview, with the options
    effect(() => {
      const opts = this.options();
      const { w, h } = this.css();
      const canvas = this.thumb().nativeElement;
      if (w === 0 || h === 0) return;
      const t = Math.min(THUMB_W / w, THUMB_H / h, 1) * (window.devicePixelRatio || 1);
      try {
        const img = this.view().snapshot(t, opts);
        canvas.width = img.width;
        canvas.height = img.height;
        canvas.style.width = `${img.width / (window.devicePixelRatio || 1)}px`;
        canvas.getContext('2d')?.drawImage(img, 0, 0);
      } catch {
        // the download says so
      }
    });
  }

  /** The size last chosen (kept when this window shows a smaller one because it does not fit). */
  private chosenScale = this.prefs.scale;

  pickScale(s: ExportScale): void {
    this.scale.set(s);
    this.chosenScale = s;
    this.remember();
  }

  /** Remember the options as chosen, also when the dialog is cancelled (only on a choice, not on opening). */
  remember(): void {
    saveViewerPrefs({ export: { scale: this.chosenScale, print: this.print(), transparent: this.transparent(), hideAxes: this.hideAxes() } });
  }

  private options() {
    return { ...this.look()(this.print()), grid: !this.hideAxes(), transparent: this.transparent() };
  }

  download(): void {
    if (this.busy() || !this.size().ok) return;
    this.busy.set(true);
    this.error.set(null);
    // let "Exporting…" show before the (blocking) drawing
    setTimeout(() => {
      try {
        const img = this.view().snapshot(this.scale(), this.options());
        img.toBlob((blob) => {
          this.busy.set(false);
          if (!blob) {
            this.error.set('Could not make the image. Try a smaller size.');
            return;
          }
          downloadBlob(blob, `${cleanName(this.name())}.png`);
          this.closed.emit();
        }, 'image/png');
      } catch {
        this.busy.set(false);
        this.error.set('Could not make the image. Try a smaller size.');
      }
    }, 30);
  }
}
