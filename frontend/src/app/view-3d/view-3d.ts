import { AfterViewInit, Component, ElementRef, OnDestroy, effect, inject, input, output, untracked } from '@angular/core';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

import { Palette } from '../core/colors';
import { GtGuide } from '../core/gt';
import { Bounds, LabelAxle, Points, STRIDE } from '../core/models';
import { SettingsStore } from '../core/settings';
import type { CameraPreset, SnapshotOptions, ViewSnapshot } from '../core/viewer';

const POINT_SIZE_M = 0.035;
/** Depth (x) of a circle drawn without one, below the top of the points (as a new axle). */
const DEPTH_M = 0.35;
const UP = new THREE.Vector3(0, 0, 1);
/** From the target to the camera; top tilts a hair towards the sensor so that "up" stays defined. */
const DIRECTIONS: Record<CameraPreset, [number, number, number]> = {
  side: [1, 0, 0], top: [1e-3, 0, 1], front: [0, 1, 0], iso: [1, -0.6, 0.7],
};

/** A circle of a prelabel or the GT guide; drawn at its depth (x), else at the labels'. */
export interface Ring {
  y: number;
  z: number;
  radius: number;
  x_min?: number | null;
  x_max?: number | null;
}

/** What the scene is drawn with (the screen's, or an export's). */
interface Look {
  pal: Palette;
  table: readonly string[];
  transparent: boolean;
  grid: boolean;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * The points and axles in 3D (lazy-loaded via @defer), read-only: drag to rotate, right-drag to pan,
 * wheel to zoom. Axles are cylinders with their axis along x; prelabels and the GT guide circles at
 * the wheel's depth. Camera presets and an orthographic camera for the viewer page.
 */
@Component({
  selector: 'app-view-3d',
  template: `<canvas></canvas>`,
  styles: `
    :host { position: relative; display: block; overflow: hidden; background: var(--canvas-bg); touch-action: none; }
    canvas { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; }
  `,
})
export class View3d implements AfterViewInit, OnDestroy, ViewSnapshot {
  private readonly settings = inject(SettingsStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly points = input<Points | null>(null);
  /** Colour index per point into `table` (null: one colour). */
  readonly colors = input<Uint8Array | null>(null);
  readonly table = input<readonly string[]>([]);
  /** Multiplier on the point size. */
  readonly pointSize = input(1);
  readonly axles = input<readonly LabelAxle[]>([]);
  /** Index of the highlighted axle in `axles` (-1: none). */
  readonly selected = input(-1);
  readonly prelabel = input<readonly Ring[]>([]);
  /** The selected-frames prelabel. */
  readonly proposals = input<readonly Ring[]>([]);
  readonly guide = input<GtGuide | null>(null);
  /** A grid on the ground. */
  readonly grid = input(false);
  /** Another value: the next points are another item, place the camera for them. */
  readonly fitKey = input<unknown>(null);
  /** The camera preset; null: the labeling view's (from the sensor side, a bit behind, above). */
  readonly cam = input<CameraPreset | null>(null);
  /** Incremented to place the camera again. */
  readonly camRequest = input(0);
  readonly ortho = input(false);
  /** The camera was turned, panned or zoomed by hand. */
  readonly orbited = output<void>();

  private renderer: THREE.WebGLRenderer | null = null;
  private readonly scene = new THREE.Scene();
  private readonly persp = new THREE.PerspectiveCamera(40, 1, 0.05, 1000);
  private readonly orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 2000);
  private camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = this.persp;
  /** Half the height the orthographic camera sees at zoom 1 (m). */
  private orthoHalf = 5;
  private aspect = 1;
  private controls: OrbitControls | null = null;
  private cloud: THREE.Points | null = null;
  private bounds: Bounds | null = null;
  private readonly overlay = new THREE.Group();
  private gridLines: THREE.GridHelper | null = null;
  private observer?: ResizeObserver;
  /** The fitKey the camera was last placed for. */
  private cameraFor: unknown = undefined;

  constructor() {
    effect(() => {
      const p = this.points();
      const key = this.fitKey();
      untracked(() => {
        const place = key !== this.cameraFor;
        if (this.renderer) this.cameraFor = key;
        this.setPoints(p, place);
      });
    });
    effect(() => {
      this.colors();
      this.table();
      this.pointSize();
      this.settings.palette();
      untracked(() => {
        this.applyColors(this.look());
        this.render();
      });
    });
    effect(() => {
      this.axles();
      this.selected();
      this.prelabel();
      this.proposals();
      this.guide();
      this.settings.palette();
      untracked(() => {
        this.buildOverlay(this.look().pal);
        this.render();
      });
    });
    effect(() => {
      this.grid();
      this.settings.palette();
      untracked(() => {
        this.buildGrid(this.look());
        this.render();
      });
    });
    effect(() => {
      this.cam();
      this.camRequest();
      untracked(() => {
        this.placeCamera();
        this.render();
      });
    });
    effect(() => {
      const on = this.ortho();
      untracked(() => this.useOrtho(on));
    });
  }

  ngAfterViewInit(): void {
    const canvas = this.host.nativeElement.querySelector('canvas')!;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.persp.up.copy(UP);
    this.orthoCam.up.copy(UP);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.addEventListener('change', () => this.render());
    this.controls.addEventListener('start', () => this.orbited.emit());
    this.scene.add(this.overlay);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.host.nativeElement);
    this.resize();
    this.cameraFor = this.fitKey();
    this.setPoints(this.points(), true);
    if (this.ortho()) this.useOrtho(true);
    this.renderSoon();
  }

  /** Render again on the next frame (some browsers show nothing of a render made outside one). */
  private renderSoon(): void {
    requestAnimationFrame(() => this.render());
  }

  ngOnDestroy(): void {
    this.observer?.disconnect();
    this.controls?.dispose();
    this.clearGroup(this.overlay);
    this.removeGrid();
    this.removeCloud();
    this.renderer?.dispose();
    this.renderer = null;
  }

  /** The look on the screen. */
  private look(): Look {
    return { pal: this.settings.palette(), table: this.table(), transparent: false, grid: this.grid() };
  }

  private removeCloud(): void {
    if (!this.cloud) return;
    this.scene.remove(this.cloud);
    this.cloud.geometry.dispose();
    (this.cloud.material as THREE.Material).dispose();
    this.cloud = null;
  }

  private setPoints(p: Points | null, placeCamera: boolean): void {
    if (!this.renderer) return;
    this.removeCloud();
    this.bounds = p && p.count > 0 ? p.bounds : null;
    if (p) {
      const pos = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) {
        for (let k = 0; k < 3; k++) pos[i * 3 + k] = p.data[i * STRIDE + k];
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(p.count * 3), 3));
      this.cloud = new THREE.Points(geo, new THREE.PointsMaterial({ size: POINT_SIZE_M, vertexColors: true }));
      this.scene.add(this.cloud);
    }
    const look = this.look();
    this.applyColors(look);
    this.buildOverlay(look.pal);
    this.buildGrid(look);
    if (placeCamera) this.placeCamera();
    this.render();
  }

  /** Point colours and background (the colours as in the 2D views). */
  private applyColors(look: Look): void {
    if (!this.renderer) return;
    this.scene.background = look.transparent ? null : new THREE.Color(look.pal.background);
    this.renderer.setClearColor(0x000000, 0);
    if (!this.cloud) return;
    const attr = this.cloud.geometry.getAttribute('color') as THREE.BufferAttribute;
    const col = attr.array as Float32Array;
    const index = this.colors();
    const table = look.table.map((c) => new THREE.Color(c));
    const plain = new THREE.Color(look.pal.plain);
    const n = col.length / 3;
    for (let i = 0; i < n; i++) {
      const c = index && i < index.length && table.length ? table[index[i] % table.length] : plain;
      col[i * 3] = c.r;
      col[i * 3 + 1] = c.g;
      col[i * 3 + 2] = c.b;
    }
    attr.needsUpdate = true;
  }

  private clearGroup(group: THREE.Group): void {
    for (const child of [...group.children]) {
      group.remove(child);
      const obj = child as THREE.Mesh | THREE.LineSegments | THREE.LineLoop;
      obj.geometry.dispose();
      (obj.material as THREE.Material).dispose();
    }
  }

  /** The depth (x_min, x_max) of circles without one: the labels' median, else below the top of the points. */
  private defaultDepth(): [number, number] {
    const a = this.axles();
    const lo = median(a.map((x) => x.x_min));
    const hi = median(a.map((x) => x.x_max));
    if (lo !== null && hi !== null) return [lo, hi];
    const top = this.bounds?.xMax ?? DEPTH_M;
    return [top - DEPTH_M, top];
  }

  private buildOverlay(pal: Palette): void {
    if (!this.renderer) return;
    this.clearGroup(this.overlay);
    const selected = this.selected();
    this.axles().forEach((a, i) => {
      const color = i === selected ? pal.selected : a.type === 'axle' ? pal.axle : pal.liftAxle;
      const geo = new THREE.CylinderGeometry(a.radius, a.radius, a.x_max - a.x_min, 40);
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.3, depthWrite: false }));
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), new THREE.LineBasicMaterial({ color }));
      for (const obj of [mesh, edges]) {
        obj.rotation.z = Math.PI / 2; // cylinder axis (y) -> x
        obj.position.set((a.x_min + a.x_max) / 2, a.y, a.z);
        this.overlay.add(obj);
      }
    });
    const depth = this.defaultDepth();
    const rings = (list: readonly Ring[], color: string, dash: [number, number] | null) => {
      for (const r of list) {
        const xs = r.x_min != null && r.x_max != null ? [r.x_min, r.x_max] : depth;
        for (const x of xs) this.overlay.add(this.ring(x, r.y, r.z, r.radius, color, dash));
      }
    };
    rings(this.prelabel(), pal.prelabel, [0.06, 0.05]);
    rings(this.proposals(), pal.sfPrelabel, null);
    const g = this.guide();
    if (g) rings(g.positions.map((y) => ({ y, z: g.z, radius: g.radius })), pal.gt, [0.03, 0.05]);
  }

  /** A circle in the plane x = const (dashed: [dash, gap] in m). */
  private ring(x: number, y: number, z: number, r: number, color: string, dash: [number, number] | null): THREE.LineLoop {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < 64; i++) {
      const t = (i / 64) * Math.PI * 2;
      pts.push(new THREE.Vector3(x, y + r * Math.cos(t), z + r * Math.sin(t)));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = dash
      ? new THREE.LineDashedMaterial({ color, dashSize: dash[0], gapSize: dash[1] })
      : new THREE.LineBasicMaterial({ color });
    const loop = new THREE.LineLoop(geo, mat);
    if (dash) loop.computeLineDistances();
    return loop;
  }

  private removeGrid(): void {
    if (!this.gridLines) return;
    this.scene.remove(this.gridLines);
    this.gridLines.geometry.dispose();
    (this.gridLines.material as THREE.Material).dispose();
    this.gridLines = null;
  }

  /** 1 m grid on the ground (z = 0) under the points. */
  private buildGrid(look: Look): void {
    if (!this.renderer) return;
    this.removeGrid();
    const b = this.bounds;
    if (!look.grid || !b) return;
    const size = Math.ceil(Math.max(b.yMax - b.yMin, b.xMax - b.xMin) + 4);
    const grid = new THREE.GridHelper(size, size, look.pal.ground, look.pal.gridLabel);
    grid.rotation.x = Math.PI / 2; // the helper lies in x–z; the ground here is x–y
    grid.position.set(Math.round((b.xMin + b.xMax) / 2), Math.round((b.yMin + b.yMax) / 2), 0);
    const mat = grid.material as THREE.LineBasicMaterial;
    mat.transparent = true;
    mat.opacity = 0.35;
    this.gridLines = grid;
    this.scene.add(grid);
  }

  /** Place the camera for the preset, so that all points are in view. */
  private placeCamera(): void {
    const b = this.bounds;
    const c = this.controls;
    if (!b || !c) return;
    const center = new THREE.Vector3((b.xMin + b.xMax) / 2, (b.yMin + b.yMax) / 2, (b.zMin + b.zMax) / 2);
    const preset = this.cam();
    const tan = Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    if (preset === null) {
      const length = b.yMax - b.yMin;
      this.persp.position.set(b.xMax + Math.max(6, length * 0.9), center.y - length * 0.35, center.z + 3);
      this.orthoCam.position.copy(this.persp.position);
      this.setOrthoHalf(this.persp.position.distanceTo(center) * tan);
    } else {
      const d = new THREE.Vector3(...DIRECTIONS[preset]).normalize();
      const f = d.clone().negate();
      const r = new THREE.Vector3().crossVectors(f, UP).normalize();
      const u = new THREE.Vector3().crossVectors(r, f).normalize();
      let er = 0, eu = 0, ef = 0;
      for (const x of [b.xMin, b.xMax]) {
        for (const y of [b.yMin, b.yMax]) {
          for (const z of [b.zMin, b.zMax]) {
            const v = new THREE.Vector3(x, y, z).sub(center);
            er = Math.max(er, Math.abs(v.dot(r)));
            eu = Math.max(eu, Math.abs(v.dot(u)));
            ef = Math.max(ef, Math.abs(v.dot(f)));
          }
        }
      }
      const half = Math.max(eu, er / this.aspect) * 1.08 + 0.1;
      const pos = center.clone().addScaledVector(d, half / tan + ef);
      this.persp.position.copy(pos);
      this.orthoCam.position.copy(pos);
      this.setOrthoHalf(half);
    }
    this.orthoCam.zoom = 1;
    this.orthoCam.updateProjectionMatrix();
    c.target.copy(center);
    c.update();
  }

  private setOrthoHalf(h: number): void {
    this.orthoHalf = h;
    this.orthoCam.top = h;
    this.orthoCam.bottom = -h;
    this.orthoCam.left = -h * this.aspect;
    this.orthoCam.right = h * this.aspect;
    this.orthoCam.updateProjectionMatrix();
  }

  /** Switch to the orthographic camera (or back), keeping the view direction and the size of the target. */
  private useOrtho(on: boolean): void {
    const c = this.controls;
    if (!c) return;
    const tan = Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    if (on && this.camera === this.persp) {
      this.orthoCam.position.copy(this.persp.position);
      this.setOrthoHalf(this.persp.position.distanceTo(c.target) * tan);
      this.orthoCam.zoom = 1;
      this.camera = this.orthoCam;
    } else if (!on && this.camera === this.orthoCam) {
      const dir = this.orthoCam.position.clone().sub(c.target).normalize();
      const half = this.orthoHalf / this.orthoCam.zoom;
      this.persp.position.copy(c.target).addScaledVector(dir, half / tan);
      this.camera = this.persp;
    } else return;
    this.camera.updateProjectionMatrix();
    c.object = this.camera;
    c.update();
    this.render();
  }

  private resize(): void {
    if (!this.renderer) return;
    const { width, height } = this.host.nativeElement.getBoundingClientRect();
    if (width === 0 || height === 0) return;
    this.renderer.setSize(width, height, false);
    this.aspect = width / height;
    this.persp.aspect = this.aspect;
    this.persp.updateProjectionMatrix();
    this.setOrthoHalf(this.orthoHalf);
    this.render();
  }

  private render(): void {
    const r = this.renderer;
    if (!r) return;
    if (this.cloud) {
      const m = this.cloud.material as THREE.PointsMaterial;
      const base = POINT_SIZE_M * this.pointSize();
      if (this.camera === this.orthoCam) {
        // no size attenuation on an orthographic camera: the size is in CSS px; match the
        // perspective look (world size = base · tan(fov / 2))
        const tan = Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
        const cssHeight = r.getSize(new THREE.Vector2()).y;
        m.size = base * tan * cssHeight / ((2 * this.orthoHalf) / this.orthoCam.zoom);
      } else {
        m.size = base;
      }
    }
    r.render(this.scene, this.camera);
  }

  // --- export -------------------------------------------------------------------------------------

  cssSize(): { w: number; h: number } {
    const r = this.host.nativeElement.getBoundingClientRect();
    return { w: Math.floor(r.width), h: Math.floor(r.height) };
  }

  maxSide(): number {
    const gl = this.renderer?.getContext();
    if (!gl) return 4096;
    const dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    return Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number, dims[0], dims[1]);
  }

  /**
   * Render at `scale` × the CSS size with the export's look, copy the picture to a 2D canvas in the
   * same task (the WebGL buffer is not kept after that), then go back to the screen.
   */
  snapshot(scale: number, o: SnapshotOptions): HTMLCanvasElement {
    const r = this.renderer;
    if (!r) throw new Error('3D view not ready');
    const { w, h } = this.cssSize();
    const W = Math.round(w * scale);
    const H = Math.round(h * scale);
    const ratio = r.getPixelRatio();
    const look: Look = { pal: o.palette, table: o.table, transparent: o.transparent, grid: o.grid };
    const out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    try {
      this.applyColors(look);
      this.buildOverlay(look.pal);
      this.buildGrid(look);
      r.setPixelRatio(1);
      r.setSize(W, H, false);
      this.render();
      const ctx = out.getContext('2d');
      if (!ctx) throw new Error('no canvas');
      ctx.drawImage(r.domElement, 0, 0);
    } finally {
      r.setPixelRatio(ratio);
      r.setSize(w, h, false);
      const screen = this.look();
      this.applyColors(screen);
      this.buildOverlay(screen.pal);
      this.buildGrid(screen);
      this.render();
      this.renderSoon();
    }
    return out;
  }
}
