import { Component, computed, inject } from '@angular/core';

import { COLORMAP_NAMES, ChannelScale, buildLut, channelStats } from '../core/colors';
import { ConfirmService } from '../core/dialog';
import { EditorStore } from '../core/editor';
import { ScaleChannel, SettingsStore, ThemeSetting, ViewSettings } from '../core/settings';
import { shortId } from '../core/keys';
import { SideView } from '../side-view/side-view';

/** Defaults of the labeling view, stored in this browser; the side view of the open vehicle is the preview. */
@Component({
  selector: 'app-settings',
  imports: [SideView],
  templateUrl: './settings.html',
  styleUrl: './settings.css',
})
export class Settings {
  readonly settings = inject(SettingsStore);
  readonly ed = inject(EditorStore);
  private readonly confirm = inject(ConfirmService);
  readonly d = this.settings.defaults;

  readonly sections = [
    { id: 'appearance', label: 'Appearance' },
    { id: 'colours', label: 'Point colours' },
    { id: 'scales', label: 'Colour scales' },
    { id: 'frames', label: 'Single frames' },
    { id: 'layout', label: 'Layout' },
  ];
  readonly themes: { value: ThemeSetting; label: string }[] = [
    { value: 'system', label: 'Follow the system' },
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
  ];
  readonly channels = [
    { key: 'reflectivity', label: 'Reflectivity', unit: '', log: true },
    { key: 'x', label: 'Lateral x', unit: 'm', log: false },
  ] as const;
  readonly colormaps = computed(() =>
    COLORMAP_NAMES.map((name) => ({
      name,
      label: name[0].toUpperCase() + name.slice(1),
      gradient: buildLut(name, this.d().reverseColormap).gradient,
    })),
  );
  readonly stats = computed(() => {
    const p = this.ed.points();
    return p ? { x: channelStats(p, 'x'), reflectivity: channelStats(p, 'reflectivity') } : null;
  });

  /** "3f9a2c71 · aggregate" of the open item. */
  readonly previewName = computed(() => {
    const id = this.ed.id();
    if (!id) return '';
    const f = this.ed.frame();
    return `${shortId(id)} · ${f === null ? 'aggregate' : `frame ${f}`}`;
  });

  /** Section menu: scroll there (a plain #fragment link would go through the router). */
  go(e: Event, id: string): void {
    e.preventDefault();
    const el = document.getElementById(id);
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    el?.focus({ preventScroll: true });
  }

  set<K extends keyof ViewSettings>(key: K, value: ViewSettings[K]): void {
    this.settings.patchDefaults({ [key]: value } as Partial<ViewSettings>);
  }

  scale(channel: ScaleChannel, patch: Partial<ChannelScale>): void {
    for (const v of Object.values(patch)) if (typeof v === 'number' && !Number.isFinite(v)) return;
    this.settings.patchDefaultScale(channel, patch);
  }

  /** Centimetres (rounded to 0.1) of a value in metres. */
  cm(m: number): number {
    return Math.round(m * 1000) / 10;
  }

  /** One end of the depth window, typed in cm; ignored unless far stays beyond near. */
  depthWindow(end: 'min' | 'max', e: Event): void {
    const v = this.num(e) / 100;
    const cur = this.d().scales.depth;
    const ok = Number.isFinite(v) && (end === 'min' ? v < cur.max : v > cur.min);
    if (ok) this.settings.patchDefaultScale('depth', end === 'min' ? { min: v } : { max: v });
    else (e.target as HTMLInputElement).value = String(this.cm(cur[end]));
  }

  num(e: Event): number {
    return parseFloat((e.target as HTMLInputElement).value);
  }

  minPoints(e: Event): void {
    const v = this.num(e);
    if (Number.isFinite(v) && v >= 0) this.set('minFramePoints', Math.round(v));
  }

  checked(e: Event): boolean {
    return (e.target as HTMLInputElement).checked;
  }

  fmt(channel: ScaleChannel, v: number): string {
    return channel === 'x' ? v.toFixed(2) : String(Math.round(v));
  }

  async resetAll(): Promise<void> {
    const ok = await this.confirm.ask({
      title: 'Reset all view settings?',
      text: 'Every setting on this page goes back to its built-in default.',
      confirm: 'Reset',
      danger: true,
    });
    if (ok) this.settings.resetDefaults();
  }
}
