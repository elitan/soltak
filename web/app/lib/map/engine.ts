// Three.js map engine: terrain + draped map texture, buildings, trees, labels, hover names, camera.
import * as THREE from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LocalProjection, inPoly, pick, polygons, rand, segDist, toXY, type OsmData, type Poly, type XY } from './geo';
import type { Elevation, Imagery, LaserTrees, Surface } from './sources';
import { measureRoof, obb, polyArea, roofGeometry, roofSpec } from './roofs';
import { Post, SkyDome, fitShadow, groundMaterial, skyDirection } from './look';
import { instantAt, sunPosition } from './sun';
import { heat, type Facet, type SolarCtx, type SolarResult } from './solar';
import { PANEL, layoutPanels, type Rect } from './panels';
import { Forest, type TreeSpec } from './forest';
import { PLINTH, roofTexture, roofUVs, wallTexture } from './houses';
import { cleanPhoto } from './photo';
import {
  FIELDS, GROUND, LAND, LAND_ORDER, ROAD, ROOFS, UNPAVED, WALLS, WATER, buildingHeight, pretty,
} from './styles';
import type { PriceZone } from './prices';

const UP = new THREE.Vector3(0, 1, 0);

export type BuildInput = { P: LocalProjection; data: OsmData; elev: Elevation | null; img: Imagery | null; laser: LaserTrees | null; surface?: Surface | null; R: number };
export type BuildStats = { buildings: number; roofsMeasured: number; trees: number; treeSource?: 'laser' | 'estimated'; elevMin: number | null; elevMax: number | null };
type Named = { name: string; kind: string };
type Sample = (x: number, y: number, r?: number) => THREE.Color | null;

export type EngineDom = { container: HTMLElement; compass: HTMLElement };

function paint(g: THREE.BufferGeometry, hex: THREE.ColorRepresentation, roofHex?: THREE.ColorRepresentation) {
  const c = new THREE.Color(hex), r = roofHex !== undefined ? new THREE.Color(roofHex) : c;
  const n = g.attributes.position.count, nrm = g.attributes.normal, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const col = roofHex !== undefined && nrm.getY(i) > 0.5 ? r : c;
    a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
/** Split a building into wall faces and roof faces (by facing), dropping hidden floors. Keeps uv + colour. */
function splitFacing(g: THREE.BufferGeometry) {
  const geo = g.index ? g.toNonIndexed() : g;
  const names = ['position', 'normal', 'uv', 'color'] as const;
  const walls: Record<string, number[]> = {}, roofs: Record<string, number[]> = {};
  for (const n of names) { walls[n] = []; roofs[n] = []; }
  const pos = geo.attributes.position, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); c.fromBufferAttribute(pos, i + 2);
    const ny = c.clone().sub(b).cross(a.clone().sub(b)).normalize().y;
    const out = ny > 0.25 ? roofs : ny > -0.5 ? walls : null;
    if (!out) continue;
    for (const n of names) {
      const attr = geo.attributes[n], k = attr.itemSize;
      for (let j = 0; j < 3; j++) for (let q = 0; q < k; q++) out[n].push(attr.array[(i + j) * k + q]);
    }
  }
  const mk = (d: Record<string, number[]>) => {
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(d.position, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(d.normal, 3));
    out.setAttribute('uv', new THREE.Float32BufferAttribute(d.uv, 2));
    out.setAttribute('color', new THREE.Float32BufferAttribute(d.color, 3));
    return out;
  };
  return { walls: mk(walls), roofs: mk(roofs) };
}
function clean(ring: XY[]) {
  const r = ring.slice();
  if (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r.pop();
  return r.map(([x, y]) => new THREE.Vector2(x, y));
}
function shape(poly: Poly) {
  const s = new THREE.Shape(clean(poly.outer));
  for (const h of poly.holes) s.holes.push(new THREE.Path(clean(h)));
  return s;
}

/**
 * Typical roof colour from the photo: sample a grid inside the footprint (away from its edges),
 * drop vegetation-coloured pixels (overhanging trees, misaligned lawn) and take the per-channel median.
 */
function roofColor(p: Poly, sample: Sample): THREE.Color | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of p.outer) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const step = Math.max(0.8, Math.min(x1 - x0, y1 - y0) / 8), m = 1.2;
  const rs: number[] = [], gs: number[] = [], bs: number[] = [], hsl = { h: 0, s: 0, l: 0 };
  for (let x = x0 + step / 2; x < x1; x += step) for (let y = y0 + step / 2; y < y1; y += step) {
    if (![[0, 0], [m, 0], [-m, 0], [0, m], [0, -m]].every(([dx, dy]) => inPoly(x + dx, y + dy, p))) continue;
    const c = sample(x, y, 0);
    if (!c) continue;
    c.getHSL(hsl);
    if (hsl.h > 0.16 && hsl.h < 0.45 && hsl.s > 0.12) continue; // looks like vegetation
    rs.push(c.r); gs.push(c.g); bs.push(c.b);
  }
  if (rs.length < 3) return null;
  const med = (a: number[]) => a.sort((u, v) => u - v)[a.length >> 1];
  return new THREE.Color(med(rs), med(gs), med(bs));
}

/** Wall colour guess from the real roof colour: tile roofs sit on light render/brick, dark roofs often on falu-red wood. */
function wallFor(roof: THREE.Color | null, kind: 'house' | 'barn' | 'church', area = 100) {
  if (kind === 'church') return '#f6f3ec';
  if (kind === 'barn') return pick(['#9c3a26', '#a8452e', '#8f3524']);
  // falu red is a small-house (and barn) thing; big city buildings get rendered/plastered tones
  if (area > 260) return pick(['#e9dfcc', '#efe6d2', '#ddd2bd', '#e6d6b8', '#d9cfc2', '#f0ece4']);
  if (!roof) return pick(WALLS);
  const { h, s } = roof.getHSL({ h: 0, s: 0, l: 0 });
  const tile = s > 0.22 && (h < 0.09 || h > 0.94);
  return tile ? pick(['#f4f1ea', '#efe3bf', '#f2e6c9', '#e9d9a6', '#ddd6c8'])
              : pick(['#a8452e', '#9c3a26', '#f4f1ea', '#ddd6c8', '#efe3bf']);
}

export type RoofPanelItem = {
  id: number;
  sideId: number;
  /** Annual solar irradiance (kWh/m²/yr) at this panel's exact position on the roof. */
  irradiance: number;
  /** True when shaded (< 70% of ideal) or obstructed by a real LiDAR protrusion (chimney/vent/branch). */
  blocked?: 'shade' | 'obstacle';
};

export type RoofSideLayout = {
  id: number;
  tilt: number;
  azimuth: number;
  area: number;
  kwhM2: number;
  sunHours: number;
  shade: number;
  monthlyKwhM2: number[];
  captureOre: Record<PriceZone, number>;
  monthlyCaptureOre: Record<PriceZone, number[]>;
  panels: RoofPanelItem[];
};

export type PanelLayout = {
  sides: RoofSideLayout[];
  panels: RoofPanelItem[];
  /** Panel IDs disabled by default (shaded or obstructed), still clickable by the user. */
  defaultDisabled: number[];
  /** Number of panels active by default. */
  defaultCount: number;
  /** Number of roof obstacle/shaded spots detected from LiDAR. */
  blockedCount: number;
};

let panelTexBlue: THREE.Texture | null = null;
let panelTexBlack: THREE.Texture | null = null;
/** A solar panel's face: blue or all-black cells in a 6 × 10 grid. */
function panelTexture(allBlack = false) {
  if (allBlack && panelTexBlack) return panelTexBlack;
  if (!allBlack && panelTexBlue) return panelTexBlue;
  const W = 120, H = 182, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!;
  g.fillStyle = allBlack ? '#22262c' : '#c9ced4'; g.fillRect(0, 0, W, H);
  g.fillStyle = allBlack ? '#12151a' : '#16233f'; g.fillRect(4, 4, W - 8, H - 8);
  g.strokeStyle = allBlack ? 'rgba(255,255,255,.10)' : 'rgba(160,180,215,.35)'; g.lineWidth = 1;
  for (let i = 1; i < 6; i++) { const x = 4 + (W - 8) * i / 6; g.beginPath(); g.moveTo(x, 4); g.lineTo(x, H - 4); g.stroke(); }
  for (let j = 1; j < 10; j++) { const y = 4 + (H - 8) * j / 10; g.beginPath(); g.moveTo(4, y); g.lineTo(W - 4, y); g.stroke(); }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  if (allBlack) panelTexBlack = tex; else panelTexBlue = tex;
  return tex;
}

/** One individual clickable panel mesh, slightly above the roof. */
function makeSinglePanelMesh(
  corners: THREE.Vector3[], n: THREE.Vector3, sideways: boolean, panelId: number, sideId: number,
  mat: THREE.Material,
) {
  const lift = 0.14;
  const q = corners.map(v => v.clone().addScaledVector(n, lift));
  const t = sideways ? [[0, 1], [0, 0], [1, 0], [1, 1]] : [[0, 0], [1, 0], [1, 1], [0, 1]];
  const pos: number[] = [], uv: number[] = [];
  for (const i of [0, 1, 2, 0, 2, 3]) { pos.push(q[i].x, q[i].y, q[i].z); uv.push(t[i][0], t[i][1]); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true;
  m.renderOrder = 6;
  m.userData.panelId = panelId;
  m.userData.sideId = sideId;
  return m;
}

export class MapEngine {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: MapControls;
  private sun = new THREE.DirectionalLight(0xffeccc, 2.6);
  private world: THREE.Group | null = null;
  private fly: { from: THREE.Vector3; fromT: THREE.Vector3; pos: THREE.Vector3; target: THREE.Vector3; t0: number; ms: number } | null = null;
  private H: (x: number, y: number) => number = () => 0;
  private R = 1000;
  private named = { buildings: [] as (Named & { p: Poly; hi: number })[] };
  private homeView: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;
  private tipRaf = 0;
  private disposed = false;
  onUserInteract?: () => void;
  /** Clicking a building selects it for solar analysis. */
  onSolarPick?: (b: { p: Poly; name: string; kind: string }) => void;
  /**
   * A panel on the active roof was clicked (`first`) or dragged over while the mouse is held: it should be
   * turned `on` or off. A drag turns every panel it crosses the way the first one went.
   */
  onPanelPaint?: (panelId: number, on: boolean, first: boolean) => void;
  /** The roof side of the active roof under the pointer changed (null: none). */
  onSideHover?: (sideId: number | null) => void;
  private solarMode = true;
  private solarMesh: THREE.Group | null = null;
  private panelMeshes = new Map<number, THREE.Mesh>();
  private blockedPanels = new Set<number>();
  private disabled = new Set<number>();
  private panelsVisible = true;
  private paint: { on: boolean; seen: Set<number> } | null = null;
  private paintDone = false;
  private sideMeshes = new Map<number, THREE.Mesh>();
  private sideAnchors = new Map<number, { at: THREE.Vector3; n: THREE.Vector3 }>();
  private sideGlow: THREE.Mesh | null = null;
  private hoverSide: number | null = null;
  private insets: [number, number] = [0, 0];
  private activePanelMat: THREE.MeshStandardMaterial | null = null;
  private offPanelMat: THREE.MeshBasicMaterial | null = null;
  private blockedPanelMat: THREE.MeshBasicMaterial | null = null;
  private hover: { p: Poly; group: THREE.Group } | null = null;
  private buildingMeshes: THREE.Mesh[] = [];
  private roofMesh: THREE.Mesh | null = null;
  private roofRanges = new Map<Poly, [number, number][]>();
  /** What the roof calculation needs from the last build. */
  solarCtx: SolarCtx | null = null;
  private lastNow = 0;
  private frameNo = 0;
  private downAt: [number, number] | null = null;

  constructor(private dom: EngineDom) {
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.setSize(dom.container.clientWidth, dom.container.clientHeight);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap; // PCFSoftShadowMap was removed in recent three.js
    r.shadowMap.autoUpdate = false; // refreshed every other frame in tick()
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.75;
    dom.container.appendChild(r.domElement);

    // haze toward the horizon, matched to the sky colour near the horizon
    this.scene.fog = new THREE.Fog(0xc4d3de, 2600, 6500);
    this.sky = new SkyDome(r, this.scene);
    this.camera = new THREE.PerspectiveCamera(45, dom.container.clientWidth / dom.container.clientHeight, 1, 14000);
    this.camera.position.set(0, 2000, 600);
    const c = this.controls = new MapControls(this.camera, r.domElement);
    c.enableDamping = true; c.dampingFactor = 0.08;
    c.maxPolarAngle = Math.PI * 0.46; c.minDistance = 25; c.maxDistance = 5000;
    c.zoomToCursor = false; // scroll zooms straight in/out at the screen centre (no sideways drift)
    // city-builder style: left-drag grabs the ground (handled below), right/middle-drag rotates and tilts
    c.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.ROTATE } as unknown as typeof c.mouseButtons;
    c.rotateSpeed = 0.6;
    c.addEventListener('start', () => { this.fly = null; this.onUserInteract?.(); });

    this.scene.add(this.hemi); // sky light mostly comes from the environment map
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.bias = -0.0002;
    this.sun.shadow.normalBias = 0.15;
    this.scene.add(this.sun, this.sun.target);

    addEventListener('resize', this.onResize);
    r.domElement.addEventListener('pointermove', this.onPointerMove);
    r.domElement.addEventListener('pointerdown', this.onDown);
    r.domElement.addEventListener('pointermove', this.onDrag);
    r.domElement.addEventListener('pointerup', this.onDragEnd);
    r.domElement.addEventListener('pointercancel', this.onDragEnd);
    r.domElement.addEventListener('pointerup', this.onClick);
    addEventListener('keydown', this.onKey);
    addEventListener('keyup', this.onKeyUp);
    addEventListener('blur', this.onBlur);
    // touch: twisting two fingers rotates the map (MapControls does one-finger pan, pinch and two-finger drag)
    r.domElement.addEventListener('pointerdown', this.onTouch);
    r.domElement.addEventListener('pointermove', this.onTouch);
    r.domElement.addEventListener('pointerup', this.onTouchEnd);
    r.domElement.addEventListener('pointercancel', this.onTouchEnd);
    this.post = new Post(r, this.scene, this.camera, dom.container.clientWidth, dom.container.clientHeight);
    this.applyLight();
    r.setAnimationLoop(this.tick);
  }
  private post: Post;
  private sky: SkyDome;
  private hemi = new THREE.HemisphereLight(0xdfeaf5, 0x6b7a52, 0.35);
  private lightDir = new THREE.Vector3(0, 1, 0);
  private place: [number, number] = [56, 14];
  private sunHour = 13;
  private sunMonth = 6;
  private lightDirty = false;
  private lastSky = new THREE.Vector3(9, 9, 9);

  /** Month (1–12) and local clock hour the scene is lit for: where the shadows fall on the roof then. */
  setSunTime(month: number, hour: number) {
    this.sunMonth = month;
    this.sunHour = hour;
    this.lightDirty = true;
  }

  /**
   * Screen space covered by the UI on the right and at the bottom (px): the view centre moves to the middle
   * of what is left, so a roof flown to is not hidden behind the panel.
   */
  setInsets(right: number, bottom: number) {
    this.insets = [right, bottom];
    this.applyInsets();
  }
  private applyInsets(on = true) {
    const { clientWidth: w, clientHeight: h } = this.dom.container, [r, b] = this.insets;
    if (on && (r || b)) this.camera.setViewOffset(w, h, r / 2, b / 2, w, h); else this.camera.clearViewOffset();
  }

  /** Clear daylight sun, sky, ambient light and haze for the current place and hour. */
  private applyLight() {
    this.lightDirty = false;
    const [lat, lon] = this.place;
    const { elevation: e, azimuth: az } = sunPosition(lat, lon, instantAt(lat, lon, this.sunMonth, this.sunHour));
    const ss = THREE.MathUtils.smoothstep;
    const day = ss(e, -4, 10);
    this.lightDir.copy(skyDirection(Math.max(e, 5), az));
    this.sun.intensity = 3.2 * Math.max(0.25, ss(e, -2, 8));
    this.sun.color.set(0xffb470).lerp(new THREE.Color(0xfff4e4), ss(e, 4, 28));
    this.post.setGlow(0);
    this.hemi.intensity = 0.22 + 0.16 * day;
    this.hemi.color.set(0x8aa4c4).lerp(new THREE.Color(0xdfeaf5), day);
    this.hemi.groundColor.set(0x4a5442).lerp(new THREE.Color(0x6b7a52), day);
    this.renderer.toneMappingExposure = 0.8;
    this.scene.environmentIntensity = 0.22 + 0.2 * (1 - ss(e, 8, 30)); // a low sun leaves most in shadow: more sky light
    const fog = (this.scene.fog as THREE.Fog).color;
    fog.set(0xc4d3de).lerp(new THREE.Color(0xd8b89a), (1 - ss(e, 4, 16)) * day);
    const skyDir = skyDirection(Math.max(e, 2), az);
    if (skyDir.distanceTo(this.lastSky) > 0.004) { this.sky.update(skyDir, 1 - ss(e, -2, 6), 0); this.lastSky.copy(skyDir); }
  }

  dispose() {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    removeEventListener('resize', this.onResize);
    removeEventListener('keydown', this.onKey);
    removeEventListener('keyup', this.onKeyUp);
    removeEventListener('blur', this.onBlur);
    this.clearWorld();
    this.controls.dispose();
    this.post.dispose();
    this.sky.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // ---------- loop / camera ----------

  private onResize = () => {
    const { clientWidth: w, clientHeight: h } = this.dom.container;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.applyInsets();
    this.renderer.setSize(w, h);
    this.post.setSize(w, h);
  };

  private tick = (now: number) => {
    const dt = this.lastNow ? (now - this.lastNow) / 1000 : 0;
    this.lastNow = now;
    this.forest?.update(this.camera.position, now);
    this.applyKeys(dt);
    this.applyGlide(dt);
    if (this.fly) {
      const f = this.fly, k = Math.min(1, (now - f.t0) / f.ms), e = 1 - Math.pow(1 - k, 3);
      this.camera.position.lerpVectors(f.from, f.pos, e);
      this.controls.target.lerpVectors(f.fromT, f.target, e);
      if (k >= 1) this.fly = null;
    }
    this.controls.update();
    const center = this.controls.target;
    if (this.lightDirty) this.applyLight();
    fitShadow(this.sun, this.lightDir, center, this.camera.position.distanceTo(center), this.R * 1.35);
    if ((this.frameNo++ & 1) === 0) this.renderer.shadowMap.needsUpdate = true;
    this.post.render();
    this.dom.compass.style.transform = `rotate(${THREE.MathUtils.radToDeg(this.controls.getAzimuthalAngle())}deg)`;
  };

  private flyTo(pos: THREE.Vector3, target: THREE.Vector3, ms = 1600) {
    this.fly = { from: this.camera.position.clone(), fromT: this.controls.target.clone(), pos, target, t0: performance.now(), ms };
  }

  resetNorth() {
    const off = this.camera.position.clone().sub(this.controls.target);
    const sph = new THREE.Spherical().setFromVector3(off); sph.theta = 0;
    this.flyTo(this.controls.target.clone().add(new THREE.Vector3().setFromSpherical(sph)), this.controls.target.clone(), 700);
  }
  zoom(f: number) {
    const off = this.camera.position.clone().sub(this.controls.target).multiplyScalar(f);
    const len = THREE.MathUtils.clamp(off.length(), this.controls.minDistance, this.controls.maxDistance);
    this.flyTo(this.controls.target.clone().add(off.setLength(len)), this.controls.target.clone(), 350);
  }
  home() { if (this.homeView) this.flyTo(this.homeView.pos.clone(), this.homeView.target.clone(), 1200); }
  /** The current view as an image, centred in the whole window (as if no UI covered it). */
  screenshot(type: 'image/png' | 'image/jpeg' = 'image/png') {
    this.applyInsets(false);
    this.post.render();
    const url = this.renderer.domElement.toDataURL(type, 0.9);
    this.applyInsets();
    return url;
  }

  // ---------- build ----------

  private clearWorld() {
    if (!this.world) return;
    this.clearSolar();
    this.world.traverse(o => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mats = (Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) as THREE.MeshStandardMaterial[];
      for (const mat of mats) { mat.map?.dispose(); mat.dispose(); }
    });
    this.scene.remove(this.world);
    this.world = null;
    this.hover = null;
    this.buildingMeshes = [];
    this.roofMesh = null;
    this.roofRanges = new Map();
    this.forest?.dispose();
    this.forest = null;
    this.treeCtx = null;
  }

  build({ P, data, elev, img, laser, surface, R }: BuildInput, animate: boolean): BuildStats {
    if (this.disposed) return { buildings: 0, roofsMeasured: 0, trees: 0, elevMin: null, elevMax: null };
    this.clearWorld();
    const world = this.world = new THREE.Group();
    this.scene.add(world);

    // terrain height in local meters, lowest point in the area ≈ 0 (true 1:1 elevation)
    const hiRes = elev?.source === 'lantmateriet';
    const seg = Math.min(hiRes ? 500 : 300, Math.round(2 * R / (hiRes ? 4 : 8)));
    let base = Infinity, top = -Infinity;
    if (elev) for (let i = 0; i <= 24; i++) for (let j = 0; j <= 24; j++) {
      const h = elev.at(...P.unproj(-R + i * R / 12, -R + j * R / 12)); base = Math.min(base, h); top = Math.max(top, h);
    }
    const H = this.H = elev ? (x: number, y: number) => elev.at(...P.unproj(x, y)) - base : () => 0;
    this.R = R;
    this.place = P.unproj(0, 0) as [number, number];
    this.solarCtx = { P, elev, surface: surface ?? null };
    this.lightDirty = true;

    const { tex, forests, sample, roofTints } = this.drawMapTexture(P, data, R, img, laser);
    const g = new THREE.PlaneGeometry(2 * R, 2 * R, seg, seg).rotateX(-Math.PI / 2);
    const pos = g.attributes.position;
    let minY = Infinity;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), yy = -pos.getZ(i), y = H(x, yy);
      pos.setY(i, y); minY = Math.min(minY, y);
    }
    g.computeVertexNormals();
    const groundMat = groundMaterial(tex, R);
    const ground = new THREE.Mesh(g, groundMat);
    ground.receiveShadow = true;
    world.add(ground);
    world.add(this.skirt(H, R, seg, minY - 30));

    // buildings (clean architectural volumes measured from LiDAR, no fake chimneys or windows)
    const roofOwner: Poly[] = [];
    const wallGeos: THREE.BufferGeometry[] = [], plinthGeos: THREE.BufferGeometry[] = [], roofGeos: THREE.BufferGeometry[] = [], treePts: XY[] = [];
    const named: typeof this.named = { buildings: [] };
    let buildingCount = 0, roofsMeasured = 0;
    const heightAt = surface ? (x: number, y: number) => surface.at(...P.unproj(x, y)) : null;

    const inside = ([x, y]: XY) => Math.abs(x) < R && Math.abs(y) < R;
    for (const el of data.elements) {
      const t = el.tags || {};
      if (el.type === 'node') {
        if (t.natural === 'tree') treePts.push(P.proj(el.lat!, el.lon!));
        continue;
      }
      if (t.building) {
        for (const p of polygons(P, el)) {
          if (!p.outer.some(inside)) continue;
          let cx = 0, cy = 0;
          for (const [x, y] of p.outer) { cx += x; cy += y; }
          cx /= p.outer.length; cy /= p.outer.length;
          const hs = [...p.outer, [cx, cy] as XY].map(([x, y]) => H(x, y));
          const lo = Math.min(...hs) - 1.5, hi = Math.max(...hs);
          try {
            let box = obb(p.outer);
            let spec = roofSpec(t, box, polyArea(p) / Math.max(1, box.long * box.short));
            const measured = heightAt && !t.height && !t['roof:shape'] ? measureRoof(p, box, heightAt) : null;
            if (measured) { box = measured.box; spec = measured.spec; roofsMeasured++; }
            const walls = spec.type === 'flat' ? (measured ? spec.eave : buildingHeight(t)) : spec.eave;
            const geo = new THREE.ExtrudeGeometry(shape(p), { depth: walls + (hi - lo), bevelEnabled: false });
            geo.rotateX(-Math.PI / 2).translate(0, lo, 0);
            const barn = /barn|farm_auxiliary|shed/.test(t.building);
            const real = roofTints.get(p) ?? null;
            const roof: THREE.ColorRepresentation = real ? real.clone().multiplyScalar(1.1) : pick(ROOFS);
            const wall = wallFor(real, barn ? 'barn' : 'house', polyArea(p));
            const wallBox = paint(geo, wall, roof);
            const spWall = splitFacing(wallBox);
            wallGeos.push(spWall.walls);
            if (spec.type === 'flat') {
              roofGeos.push(spWall.roofs); roofOwner.push(p);
            } else {
              spWall.roofs.dispose(); // hidden attic cap under a pitched roof — don't treat it as a roof facet
              const pitched = paint(roofUVs(roofGeometry(box, spec, hi + walls), box, spec), wall, roof);
              const spRoof = splitFacing(pitched);
              wallGeos.push(spRoof.walls);
              roofGeos.push(spRoof.roofs); roofOwner.push(p);
              pitched.dispose();
            }
            wallBox.dispose();
            const plinth = new THREE.ExtrudeGeometry(shape(p), { depth: hi + PLINTH - lo, bevelEnabled: false });
            const grow = 1 + 0.06 / Math.max(1.5, box.short / 2);
            plinth.rotateX(-Math.PI / 2).translate(-cx, lo, cy).scale(grow, 1, grow).translate(cx, 0, -cy);
            plinthGeos.push(plinth);
            buildingCount++;
          } catch { /* degenerate footprint */ }
          named.buildings.push({
            p, hi, name: t.name || (t['addr:street'] ? `${t['addr:street']} ${t['addr:housenumber'] || ''}`.trim() : ''),
            kind: t.building === 'yes' ? (t.amenity ? pretty(t.amenity) : 'Byggnad') : pretty(t.building),
          });
        }
      }
    }
    this.named = named;
    const addBuildingMesh = (geos: THREE.BufferGeometry[], map: THREE.Texture, roughness: number) => {
      if (!geos.length) return;
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, map, roughness });
      const m = new THREE.Mesh(mergeGeometries(geos), mat);
      m.castShadow = m.receiveShadow = true;
      world.add(m);
      this.buildingMeshes.push(m);
    };
    this.buildingMeshes = [];
    addBuildingMesh(wallGeos, wallTexture(), 0.85);
    this.roofRanges = new Map();
    for (let i = 0, at = 0; i < roofGeos.length; i++) {
      const n = roofGeos[i].attributes.position.count, own = roofOwner[i];
      if (!this.roofRanges.has(own)) this.roofRanges.set(own, []);
      this.roofRanges.get(own)!.push([at, at + n]);
      at += n;
    }
    addBuildingMesh(roofGeos, roofTexture(), 0.75);
    this.roofMesh = this.buildingMeshes[this.buildingMeshes.length - 1] ?? null;
    if (plinthGeos.length) {
      const m = new THREE.Mesh(mergeGeometries(plinthGeos.map(g => { g.deleteAttribute('uv'); return g; })), new THREE.MeshStandardMaterial({ color: '#77736c', roughness: 0.95 }));
      m.castShadow = m.receiveShadow = true;
      world.add(m);
      plinthGeos.forEach(g => g.dispose());
    }

    // trees: real laser-measured trees when available, otherwise scatter in forest polygons + mapped trees
    this.treeCtx = { world, P, R, H, sample, buildings: named.buildings.map(b => b.p) };
    const stats = { buildings: buildingCount, roofsMeasured, elevMin: elev ? Math.round(base) : null, elevMax: elev ? Math.round(top) : null };
    if (laser?.trees.length) {
      const n = this.setLaserTrees(laser);
      this.frame(R, H(0, 0), animate);
      return { ...stats, trees: n, treeSource: 'laser' };
    }
    const MAX = 26000, spacing = 110;
    for (const f of forests) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of f.outer) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      x0 = Math.max(x0, -R); x1 = Math.min(x1, R); y0 = Math.max(y0, -R); y1 = Math.min(y1, R);
      if (x0 >= x1 || y0 >= y1) continue;
      const tries = (x1 - x0) * (y1 - y0) / spacing;
      for (let i = 0; i < tries && treePts.length < MAX; i++) {
        const x = rand(x0, x1), y = rand(y0, y1);
        if (inPoly(x, y, f)) treePts.push([x, y]);
      }
    }
    const trees = treePts.filter(inside).map(([x, y]) => ({ x, y, h: rand(8, 13), r: rand(2, 3.2) }));
    this.replaceTrees(trees);
    this.frame(R, H(0, 0), animate);
    return { ...stats, trees: trees.length, treeSource: 'estimated' };
  }

  private treeCtx: { world: THREE.Group; P: LocalProjection; R: number; H: (x: number, y: number) => number; sample: Sample | null; buildings: Poly[] } | null = null;
  private forest: Forest | null = null;

  /** Swap the current trees (estimated or real) for a new set, keeping the rest of the scene. */
  private replaceTrees(trees: TreeSpec[]) {
    const ctx = this.treeCtx;
    if (!ctx) return;
    this.forest?.dispose();
    this.forest = new Forest(trees, ctx.H, ctx.sample);
    ctx.world.add(this.forest.group);
    this.forest.update(this.camera.position, performance.now() + 1e6);
  }


  /** Replace the trees with laser-measured ones (can arrive after the map is already shown). Returns the count. */
  setLaserTrees(laser: LaserTrees) {
    const ctx = this.treeCtx;
    if (!ctx || this.disposed) return 0;
    const blocked = this.buildingMask(ctx.buildings, ctx.R);
    const real: TreeSpec[] = [];
    for (const [lon, lat, h, r] of laser.trees) {
      const [x, y] = ctx.P.proj(lat, lon);
      if (Math.abs(x) < ctx.R && Math.abs(y) < ctx.R && !blocked(x, y)) real.push({ x, y, h, r });
    }
    if (real.length > 60000) real.sort((a, b) => b.h - a.h).length = 60000; // keep the biggest if there are very many
    this.replaceTrees(real);
    return real.length;
  }

  /** 1 m raster of building footprints (+1.5 m margin) so laser "trees" on roofs are dropped. */
  private buildingMask(polys: Poly[], R: number) {
    const S = Math.ceil(2 * R), cv = document.createElement('canvas'); cv.width = cv.height = S;
    const ctx = cv.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = ctx.strokeStyle = '#000'; ctx.lineWidth = 3; ctx.lineJoin = ctx.lineCap = 'round';
    for (const p of polys) {
      ctx.beginPath();
      p.outer.forEach(([x, y], i) => { const a = x + R, b = R - y; if (i) ctx.lineTo(a, b); else ctx.moveTo(a, b); });
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    const d = ctx.getImageData(0, 0, S, S).data;
    return (x: number, y: number) => {
      const px = Math.floor(x + R), py = Math.floor(R - y);
      return px >= 0 && py >= 0 && px < S && py < S && d[(py * S + px) * 4 + 3] > 0;
    };
  }

  private skirt(H: (x: number, y: number) => number, R: number, seg: number, bottom: number) {
    const sp: number[] = [], sc: number[] = [], si: number[] = [];
    const soilTop = new THREE.Color('#7a5c43'), soilBot = new THREE.Color('#3f2f24');
    const edges: [XY, XY][] = [[[-R, R], [R, R]], [[R, R], [R, -R]], [[R, -R], [-R, -R]], [[-R, -R], [-R, R]]];
    for (const [[ax, ay], [bx, by]] of edges) {
      const off = sp.length / 3;
      for (let t = 0; t <= seg; t++) {
        const x = ax + (bx - ax) * t / seg, y = ay + (by - ay) * t / seg;
        sp.push(x, H(x, y), -y, x, bottom, -y);
        sc.push(soilTop.r, soilTop.g, soilTop.b, soilBot.r, soilBot.g, soilBot.b);
        if (t) { const q = off + (t - 1) * 2; si.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(sc, 3));
    g.setIndex(si); g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide }));
  }

  private frame(R: number, mid: number, animate: boolean) {
    const cl = R + 0.5;
    this.renderer.clippingPlanes = [
      new THREE.Plane(new THREE.Vector3(1, 0, 0), cl), new THREE.Plane(new THREE.Vector3(-1, 0, 0), cl),
      new THREE.Plane(new THREE.Vector3(0, 0, 1), cl), new THREE.Plane(new THREE.Vector3(0, 0, -1), cl),
    ];
    const fog = this.scene.fog as THREE.Fog;
    fog.near = R * 2.2; fog.far = R * 5.5;
    const fit = this.camera.aspect < 1 ? 1 / Math.sqrt(this.camera.aspect) : 1; // portrait screens stand further back
    this.homeView = { pos: new THREE.Vector3(0, mid + R * 0.95 * fit, R * 1.45 * fit), target: new THREE.Vector3(0, mid, 0) };
    if (animate) {
      this.camera.position.set(R * 0.1, mid + R * 3, R * 0.4);
      this.controls.target.set(0, mid, 0);
      this.flyTo(this.homeView.pos.clone(), this.homeView.target.clone(), 2200);
    } else {
      // keep the current view, just re-seat the target on the new terrain
      const t = this.controls.target, dy = this.H(t.x, -t.z) - t.y;
      t.y += dy; this.camera.position.y += dy;
    }
  }

  // ---------- map texture (2D layers draped over terrain) ----------

  private drawMapTexture(P: LocalProjection, data: OsmData, R: number, img: Imagery | null, laser: LaserTrees | null) {
    const S = Math.min(4096, this.renderer.capabilities.maxTextureSize);
    const cv = document.createElement('canvas'); cv.width = cv.height = S;
    const ctx = cv.getContext('2d')!;
    const k = S / (2 * R);
    const px = ([x, y]: XY) => [(x + R) * k, (R - y) * k] as const;
    const trace = (ring: XY[]) => ring.forEach((p, i) => { const [a, b] = px(p); if (i) ctx.lineTo(a, b); else ctx.moveTo(a, b); });
    const fill = (polys: Poly[], color: string) => {
      ctx.beginPath();
      for (const p of polys) { trace(p.outer); ctx.closePath(); for (const h of p.holes) { trace(h); ctx.closePath(); } }
      ctx.fillStyle = color; ctx.fill('evenodd');
    };
    const stroke = (pts: XY[], w: number, color: string) => {
      ctx.beginPath(); trace(pts);
      ctx.lineWidth = Math.max(w * k, 1); ctx.strokeStyle = color; ctx.lineCap = ctx.lineJoin = 'round'; ctx.stroke();
    };

    const land: { polys: Poly[]; color: string; order: number }[] = [], waterPolys: Poly[] = [], waterLines: { pts: XY[]; w: number }[] = [];
    const roads: { pts: XY[]; w: number; c: string; paved: boolean }[] = [], forests: Poly[] = [], footprints: Poly[] = [];
    for (const el of data.elements) {
      const t = el.tags || {};
      if (t.building) { footprints.push(...polygons(P, el)); continue; }
      if (t.highway && el.type === 'way' && el.geometry && t.area !== 'yes') {
        const [w, c] = ROAD[t.highway] || [3, '#8a8a8a'];
        roads.push({ pts: toXY(P, el.geometry), w, c, paved: !UNPAVED.has(t.highway) });
      } else if (t.waterway && el.type === 'way' && el.geometry && t.waterway !== 'riverbank') {
        const widths: Record<string, number> = { river: 10, canal: 8, stream: 2.5, ditch: 1.5, drain: 1.5 };
        waterLines.push({ pts: toXY(P, el.geometry), w: widths[t.waterway] ?? 2 });
      } else if (t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir' || t.landuse === 'basin') {
        waterPolys.push(...polygons(P, el));
      } else {
        const kind = t.landuse || t.natural || t.leisure;
        const color = kind === 'farmland' ? pick(FIELDS) : LAND[kind];
        if (!color) continue;
        const polys = polygons(P, el);
        land.push({ polys, color, order: LAND_ORDER[kind] ?? 2 });
        if (kind === 'forest' || kind === 'wood') forests.push(...polys);
      }
    }

    const photo = !!img;
    let sample: Sample | null = null;
    const roofTints = new Map<Poly, THREE.Color>();
    if (photo && img) {
      const [ax, ay] = img.px(...P.unproj(-R, R)), [bx, by] = img.px(...P.unproj(R, -R));
      ctx.imageSmoothingQuality = 'high';
      ctx.filter = 'saturate(1.12) contrast(1.06) brightness(1.04)';
      ctx.drawImage(img.cv, ax, ay, bx - ax, by - ay, 0, 0, S, S);
      ctx.filter = 'none';
      sample = this.makeSampler(cv, R);
      for (const p of footprints) { const c = roofColor(p, sample); if (c) roofTints.set(p, c); }
      const crowns = laser ? laser.trees.map(([lon, lat, h, r]) => { const [x, y] = P.proj(lat, lon); return { x, y, h, r }; }) : [];
      cleanPhoto(cv, R, footprints, crowns);
    } else {
      ctx.fillStyle = GROUND; ctx.fillRect(0, 0, S, S);
      land.sort((a, b) => a.order - b.order).forEach(l => fill(l.polys, l.color));
    }

    ctx.globalAlpha = photo ? 0.85 : 1;
    if (waterPolys.length) fill(waterPolys, WATER);
    waterLines.forEach(l => stroke(l.pts, l.w, WATER));
    roads.sort((a, b) => a.w - b.w);
    roads.filter(r => r.paved).forEach(r => stroke(r.pts, r.w + 1.4, '#4d4a45'));
    roads.forEach(r => stroke(r.pts, r.w, r.c));
    ctx.globalAlpha = 1;

    // contact shadow under every building so houses feel planted, not floating
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 2.5 * k;
    fill(footprints, 'rgba(40,36,30,.75)');
    ctx.restore();

    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    return { tex, forests, sample, roofTints };
  }

  /** Low-res copy of the photo texture for sampling roof and tree colors. */
  private makeSampler(cv: HTMLCanvasElement, R: number): Sample {
    const SS = 2048, sc = document.createElement('canvas'); sc.width = sc.height = SS;
    const sctx = sc.getContext('2d', { willReadFrequently: true })!;
    sctx.drawImage(cv, 0, 0, SS, SS);
    const sd = sctx.getImageData(0, 0, SS, SS).data, sk = SS / (2 * R);
    return (x, y, r = 1) => {
      const cx = Math.round((x + R) * sk), cy = Math.round((R - y) * sk);
      let rr = 0, gg = 0, bb = 0, n = 0;
      for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
        const qx = cx + i, qy = cy + j;
        if (qx < 0 || qy < 0 || qx >= SS || qy >= SS) continue;
        const o = (qy * SS + qx) * 4; rr += sd[o]; gg += sd[o + 1]; bb += sd[o + 2]; n++;
      }
      return n ? new THREE.Color().setRGB(rr / n / 255, gg / n / 255, bb / n / 255, THREE.SRGBColorSpace) : null;
    };
  }



  // ---------- raycasting ----------

  private ray = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private hit = new THREE.Vector3();
  private groundAt(e: PointerEvent): XY | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set((e.clientX - rect.left) / rect.width * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    const r = this.ray.ray;
    if (r.direction.y > -1e-3) return null;
    let h = this.controls.target.y;
    for (let i = 0; i < 6; i++) { r.at((h - r.origin.y) / r.direction.y, this.hit); h = this.H(this.hit.x, -this.hit.z); }
    const x = this.hit.x, y = -this.hit.z;
    return Math.abs(x) < this.R && Math.abs(y) < this.R ? [x, y] : null;
  }
  // ---------- roof & panel clicking ----------

  /** The building at a point (local map metres), or the closest one within `maxDist` m: the house at a searched address. */
  pickBuildingNear(x: number, y: number, maxDist = 28): { p: Poly; name: string; kind: string } | null {
    for (const b of this.named.buildings) {
      if (inPoly(x, y, b.p)) return { p: b.p, name: b.name, kind: b.kind };
    }
    let best: (typeof this.named.buildings)[number] | null = null, bd = maxDist;
    for (const b of this.named.buildings) {
      const d = segDist(x, y, b.p.outer);
      if (d < bd) { bd = d; best = b; }
    }
    return best ? { p: best.p, name: best.name, kind: best.kind } : null;
  }

  /** The roof side of the selected roof under the pointer (its heat-map face or a panel on it). */
  private sideAt(e: PointerEvent): number | null {
    if (!this.sideMeshes.size) return null;
    this.rayAt(e);
    const hit = this.ray.intersectObjects([...this.sideMeshes.values()], false)[0];
    return hit && typeof hit.object.userData.sideId === 'number' ? hit.object.userData.sideId : null;
  }

  /** Hit-test rendered solar panels on the currently selected roof. */
  private panelAt(e: PointerEvent): number | null {
    if (!this.panelMeshes.size || !this.panelsVisible) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set((e.clientX - rect.left) / rect.width * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    const hit = this.ray.intersectObjects([...this.panelMeshes.values()], false)[0];
    return hit && typeof hit.object.userData.panelId === 'number' ? hit.object.userData.panelId : null;
  }

  private onClick = (e: PointerEvent) => {
    const d = this.downAt; this.downAt = null;
    if (this.paintDone) { this.paintDone = false; return; } // the press already switched panels (onDown)
    if (!d || e.button !== 0 || Math.hypot(e.clientX - d[0], e.clientY - d[1]) > 6) return;
    const pid = this.panelAt(e);
    if (pid !== null) {
      this.onPanelPaint?.(pid, this.disabled.has(pid), true);
      return;
    }
    if (this.solarMode && this.solarCtx?.surface) {
      const b = this.buildingAt(e);
      if (b) { this.setHover(null); this.flyToBuilding(b.p); this.onSolarPick?.({ p: b.p, name: b.name, kind: b.kind }); }
    }
  };

  // ---------- sun on roofs ----------

  /** Sun mode: clicks pick buildings (crosshair cursor) instead of following traffic. */
  setSolarMode(on: boolean) {
    this.solarMode = on;
    this.renderer.domElement.style.cursor = on ? 'crosshair' : '';
    if (!on) { this.clearSolar(); this.setHover(null); }
  }

  /** The roof faces of one building (scene coordinates, 9 numbers per triangle). */
  private ownRoof(p: Poly) {
    const tris: number[] = [], pa = this.roofMesh?.geometry.attributes.position;
    if (!pa) return tris;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
    for (const [from, to] of this.roofRanges.get(p) ?? []) for (let i = from; i + 2 < to; i += 3) {
      a.fromBufferAttribute(pa, i); b.fromBufferAttribute(pa, i + 1); c.fromBufferAttribute(pa, i + 2);
      if (e1.subVectors(c, b).cross(e2.subVectors(a, b)).normalize().y < 0.15) continue;
      tris.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    }
    return tris;
  }

  /** In sun mode, the roof under the pointer lights up. */
  private setHover(p: Poly | null) {
    if (this.hover?.p === p) return;
    if (this.hover) {
      this.hover.group.removeFromParent();
      this.hover.group.traverse(o => { const m = o as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material | undefined)?.dispose(); });
      this.hover = null;
    }
    if (!p || !this.world) return;
    const tris = this.ownRoof(p);
    if (!tris.length) return;
    const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(tris, 3));
    geo.computeVertexNormals(); // the ambient-occlusion pass needs normals
    const n = geo.attributes.normal, pa = geo.attributes.position;
    for (let i = 0; i < pa.count; i++) pa.setXYZ(i, pa.getX(i) + n.getX(i) * 0.08, pa.getY(i) + n.getY(i) * 0.08, pa.getZ(i) + n.getZ(i) * 0.08);
    const glow = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: '#ffd24a', side: THREE.DoubleSide, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
    glow.renderOrder = 6;
    const group = new THREE.Group().add(glow);
    this.world.add(group);
    this.hover = { p, group };
  }

  /** Bring a building into view from above, keeping the direction the camera looks from. */
  flyToBuilding(p: Poly) {
    const xs = p.outer.map(q => q[0]), ys = p.outer.map(q => q[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const b = this.named.buildings.find(x => x.p === p), target = new THREE.Vector3(cx, (b?.hi ?? this.H(cx, cy)) + 4, -cy);
    const sph = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
    sph.radius = THREE.MathUtils.clamp(size * 2.6, 38, 160);
    sph.phi = THREE.MathUtils.clamp(sph.phi, 0.45, 0.95); // look down on the roof: 35–65° above the horizon
    this.flyTo(target.clone().add(new THREE.Vector3().setFromSpherical(sph)), target, 1100);
  }

  /** The building under the pointer: the first wall or roof hit, else the footprint under the ground point. */
  private buildingAt(e: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set((e.clientX - rect.left) / rect.width * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    const hit = this.ray.intersectObjects(this.buildingMeshes, false)[0];
    const xy: XY | null = hit ? [hit.point.x, -hit.point.z] : this.groundAt(e);
    if (!xy) return null;
    const [x, y] = xy;
    let best: (typeof this.named.buildings)[number] | null = null, bd = hit ? 1.5 : 0.01;
    for (const b of this.named.buildings) {
      if (inPoly(x, y, b.p)) return b;
      const d = segDist(x, y, b.p.outer);
      if (d < bd) { bd = d; best = b; }
    }
    return best;
  }

  /**
   * Paint the modelled roof by yearly sunlight (kWh/m²): each roof side of the drawn building gets one colour,
   * the mean of the laser cells that land on it. The map's footprint and roof model can differ from the real
   * roof (offset, turned), so per-cell colours would cut across the drawn sides; one colour per side reads clearly.
   */
  showSolar(r: SolarResult, p: Poly, allBlack = false): PanelLayout | null {
    this.clearSolar();
    if (!this.world) return null;
    const tris = this.ownRoof(p);
    if (!tris.length) return null;
    // roof sides: faces in the same plane
    const nT = tris.length / 9, side = new Int32Array(nT), sides: { n: THREE.Vector3; d: number; sum: number; cnt: number }[] = [];
    const a = new THREE.Vector3(), b2 = new THREE.Vector3(), c = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
    for (let t = 0; t < nT; t++) {
      a.fromArray(tris, t * 9); b2.fromArray(tris, t * 9 + 3); c.fromArray(tris, t * 9 + 6);
      const nrm = e1.subVectors(c, b2).cross(e2.subVectors(a, b2)).normalize().clone();
      if (nrm.y < 0) nrm.negate();
      const d = nrm.dot(a);
      let k = sides.findIndex(sd => sd.n.dot(nrm) > 0.995 && Math.abs(sd.d - d) < 0.4);
      if (k < 0) { k = sides.length; sides.push({ n: nrm, d, sum: 0, cnt: 0 }); }
      side[t] = k;
    }
    // which side each laser cell lands on, from straight above
    const shell = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(tris, 3)), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const down = new THREE.Raycaster(), from = new THREE.Vector3(), DOWN = new THREE.Vector3(0, -1, 0);
    const sideFacetCounts = sides.map(() => new Map<number, number>());
    for (const q of r.quads) {
      const x = q.corners.reduce((s, v) => s + v[0], 0) / 4, y = q.corners.reduce((s, v) => s + v[1], 0) / 4;
      from.set(x, 1e4, -y); down.set(from, DOWN);
      const hit = down.intersectObject(shell, false)[0];
      if (hit?.faceIndex == null) continue;
      const sk = side[hit.faceIndex];
      const sd = sides[sk];
      sd.sum += q.kwh; sd.cnt++;
      sideFacetCounts[sk].set(q.facet, (sideFacetCounts[sk].get(q.facet) ?? 0) + 1);
    }
    // match each drawn side to its closest real LiDAR facet (for monthly irradiance & hourly capture prices)
    const facetN = r.facets.map(f => {
      const az = f.azimuth * Math.PI / 180, ti = f.tilt * Math.PI / 180;
      return new THREE.Vector3(Math.sin(az) * Math.sin(ti), Math.cos(ti), -Math.cos(az) * Math.sin(ti));
    });
    const matchedFacet: (Facet | null)[] = sides.map((sd, sk) => {
      const counts = sideFacetCounts[sk];
      if (counts.size) {
        let bestF = -1, bestC = 0;
        for (const [fi, cnt] of counts) if (cnt > bestC && r.facets[fi]?.cells > 0) { bestC = cnt; bestF = fi; }
        if (bestF >= 0) return r.facets[bestF];
      }
      let best = -2, picked: Facet | null = null;
      r.facets.forEach((f, i) => { const dot = facetN[i].dot(sd.n); if (f.cells > 0 && dot > best) { best = dot; picked = f; } });
      return picked;
    });
    const kwhOf = sides.map((sd, sk) => (sd.cnt >= 3 ? sd.sum / sd.cnt : (matchedFacet[sk]?.kwhM2 ?? NaN)));

    // one mesh per side, plain heatmap colour
    const group = new THREE.Group(), lift = 0.1;
    sides.forEach((sd, k) => {
      const pos: number[] = [];
      for (let t = 0; t < nT; t++) if (side[t] === k) for (let v = 0; v < 9; v += 3) {
        pos.push(tris[t * 9 + v] + sd.n.x * lift, tris[t * 9 + v + 1] + sd.n.y * lift, tris[t * 9 + v + 2] + sd.n.z * lift);
      }
      const kwh = kwhOf[k], [r0, g0, b0] = Number.isFinite(kwh) ? heat(kwh) : [0.6, 0.6, 0.6], shade = 0.8 + 0.2 * sd.n.y;
      const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: new THREE.Color(r0 * shade, g0 * shade, b0 * shade), side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
      mesh.renderOrder = 5;
      mesh.userData.sideId = k;
      group.add(mesh);
      this.sideMeshes.set(k, mesh);
      const mid = new THREE.Vector3();
      for (let i = 0; i < pos.length; i += 3) mid.add(a.set(pos[i], pos[i + 1], pos[i + 2]));
      this.sideAnchors.set(k, { at: mid.multiplyScalar(3 / pos.length).addScaledVector(sd.n, 0.6), n: sd.n.clone() });
    });

    // solar panels on each side, where they fit and get enough sun
    const cells = new Map<string, number[]>(); // 1 m buckets of laser cell centres: [x, y, kWh, ...]
    for (const q of r.quads) {
      const x = q.corners.reduce((s, v) => s + v[0], 0) / 4, y = q.corners.reduce((s, v) => s + v[1], 0) / 4, key = `${Math.floor(x)},${Math.floor(y)}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key)!.push(x, y, q.kwh);
    }
    const kwhAt = (x: number, y: number) => {
      let best = NaN, bd = 0.75;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        const list = cells.get(`${Math.floor(x) + i},${Math.floor(y) + j}`);
        if (list) for (let k = 0; k < list.length; k += 3) { const d = Math.hypot(list[k] - x, list[k + 1] - y); if (d < bd) { bd = d; best = list[k + 2]; } }
      }
      return best;
    };
    let along = new THREE.Vector3(1, 0, 0), longest = 0;
    for (let i = 0; i < p.outer.length; i++) {
      const [x0, y0] = p.outer[i], [x1, y1] = p.outer[(i + 1) % p.outer.length], l = Math.hypot(x1 - x0, y1 - y0);
      if (l > longest) { longest = l; along = new THREE.Vector3(x1 - x0, 0, -(y1 - y0)).normalize(); }
    }

    const activeMat = this.activePanelMat = new THREE.MeshStandardMaterial({
      map: panelTexture(allBlack), metalness: 0.35, roughness: 0.28, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
    });
    this.offPanelMat = new THREE.MeshBasicMaterial({
      color: '#ffffff', transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5,
    });
    const blockedMat = this.blockedPanelMat = new THREE.MeshBasicMaterial({
      color: '#ff5a36', transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5,
    });

    const allPanels: RoofPanelItem[] = [];
    const defaultDisabled: number[] = [];
    const layoutSides: RoofSideLayout[] = [];
    let nextPanelId = 0;
    let blockedCount = 0;
    const surf = this.solarCtx?.surface ?? null;
    const proj = this.solarCtx?.P ?? null;

    sides.forEach((sd, k) => {
      const V = UP.clone().addScaledVector(sd.n, -sd.n.dot(UP));
      if (V.length() < 0.05) V.copy(along).addScaledVector(sd.n, -sd.n.dot(along));
      V.normalize();
      const U = new THREE.Vector3().crossVectors(V, sd.n).normalize();
      const O = new THREE.Vector3();
      const flat: number[][] = [];
      let sideArea = 0;
      for (let t = 0; t < nT; t++) if (side[t] === k) {
        if (!flat.length) O.fromArray(tris, t * 9);
        const tri: number[] = [];
        for (let v = 0; v < 9; v += 3) { a.fromArray(tris, t * 9 + v).sub(O); tri.push(a.dot(U), a.dot(V)); }
        flat.push(tri);
        sideArea += Math.abs((tri[2] - tri[0]) * (tri[5] - tri[1]) - (tri[4] - tri[0]) * (tri[3] - tri[1])) / 2;
      }
      const at = (u: number, v: number) => O.clone().addScaledVector(U, u).addScaledVector(V, v);
      const yieldOf = (rc: Rect) => {
        let sum = 0, cnt = 0;
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
          const q = at(rc.u + rc.w * (i + 0.5) / 3, rc.v + rc.h * (j + 0.5) / 3), kw = kwhAt(q.x, -q.z);
          if (Number.isFinite(kw)) { sum += kw; cnt++; }
        }
        return cnt >= 3 ? sum / cnt : kwhOf[k];
      };
      // Geometry-only fit: every physically valid slot on a sunlit side becomes clickable
      const fitsGeom = (rc: Rect) => {
        const c3 = at(rc.u + rc.w / 2, rc.v + rc.h / 2);
        from.set(c3.x, 1e4, c3.z); down.set(from, DOWN);
        const hit = down.intersectObject(shell, false)[0];
        return !(hit?.faceIndex == null || side[hit.faceIndex] !== k || Math.abs(hit.point.y - c3.y) > 0.3);
      };

      const sideSunOk = Number.isFinite(kwhOf[k]) && kwhOf[k] >= PANEL.minShare * r.ideal * 0.85;
      const rects = sideSunOk ? layoutPanels(flat, fitsGeom) : [];

      // Baseline height delta between LiDAR surface and modelled roof on this side, to detect real protrusions (chimneys/vents/branches)
      let baseDelta = 0;
      if (surf && proj && rects.length) {
        const deltas: number[] = [];
        for (const rc of rects) {
          const c3 = at(rc.u + rc.w / 2, rc.v + rc.h / 2);
          const lh = surf.at(...proj.unproj(c3.x, -c3.z));
          if (lh > 1.5) deltas.push(lh - (c3.y - this.H(c3.x, -c3.z)));
        }
        if (deltas.length) { deltas.sort((x, y) => x - y); baseDelta = deltas[deltas.length >> 1]; }
      }
      const isObstructed = (rc: Rect) => {
        if (!surf || !proj) return false;
        let maxProtrusion = 0;
        for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
          const q = at(rc.u + rc.w * (i + 0.5) / 2, rc.v + rc.h * (j + 0.5) / 2);
          const lh = surf.at(...proj.unproj(q.x, -q.z));
          if (lh > 1.5) maxProtrusion = Math.max(maxProtrusion, (lh - (q.y - this.H(q.x, -q.z))) - baseDelta);
        }
        return maxProtrusion > 0.75;
      };

      const sidePanels: RoofPanelItem[] = [];
      for (const rc of rects) {
        const pid = nextPanelId++;
        const irr = yieldOf(rc);
        const validIrr = Number.isFinite(irr) ? irr : 0;
        const obs = isObstructed(rc);
        const lowSun = validIrr < PANEL.minShare * r.ideal;
        const blocked: RoofPanelItem['blocked'] = obs ? 'obstacle' : lowSun ? 'shade' : undefined;
        const item: RoofPanelItem = { id: pid, sideId: k, irradiance: validIrr, blocked };
        sidePanels.push(item);
        allPanels.push(item);
        if (blocked) {
          defaultDisabled.push(pid);
          this.blockedPanels.add(pid);
          blockedCount++;
        }
        const mesh = makeSinglePanelMesh(
          [at(rc.u, rc.v), at(rc.u + rc.w, rc.v), at(rc.u + rc.w, rc.v + rc.h), at(rc.u, rc.v + rc.h)],
          sd.n, rc.w > rc.h, pid, k, blocked ? blockedMat : activeMat,
        );
        if (blocked) mesh.castShadow = false;
        this.panelMeshes.set(pid, mesh);
        group.add(mesh);
      }
      const mf = matchedFacet[k];
      const tilt = Math.acos(THREE.MathUtils.clamp(sd.n.y, -1, 1)) * 180 / Math.PI;
      const azimuth = tilt < 3 ? 180 : ((Math.atan2(sd.n.x, -sd.n.z) * 180 / Math.PI) % 360 + 360) % 360;
      if (sideArea >= 3 && mf) {
        layoutSides.push({
          id: k,
          tilt,
          azimuth,
          area: sideArea,
          kwhM2: Number.isFinite(kwhOf[k]) ? kwhOf[k] : mf.kwhM2,
          sunHours: mf.sunHours,
          shade: mf.shade,
          monthlyKwhM2: mf.monthlyKwhM2,
          captureOre: mf.captureOre,
          monthlyCaptureOre: mf.monthlyCaptureOre,
          panels: sidePanels,
        });
      }
    });
    shell.geometry.dispose(); (shell.material as THREE.Material).dispose();
    this.world.add(group);
    this.solarMesh = group;
    this.disabled = new Set(defaultDisabled);
    this.panelsVisible = true;
    layoutSides.sort((x, y) => y.kwhM2 - x.kwhM2);
    return {
      sides: layoutSides,
      panels: allPanels,
      defaultDisabled,
      defaultCount: allPanels.length - defaultDisabled.length,
      blockedCount,
    };
  }

  /** Update 3D appearance of panels when the user toggles panels/sides or changes panel tier. */
  updatePanels(disabled: Set<number>, allBlack: boolean) {
    if (!this.activePanelMat || !this.offPanelMat || !this.blockedPanelMat) return;
    const tex = panelTexture(allBlack);
    if (this.activePanelMat.map !== tex) {
      this.activePanelMat.map = tex;
      this.activePanelMat.needsUpdate = true;
    }
    this.disabled = new Set(disabled);
    for (const [id, mesh] of this.panelMeshes) {
      const off = disabled.has(id);
      mesh.material = off ? (this.blockedPanels.has(id) ? this.blockedPanelMat : this.offPanelMat) : this.activePanelMat;
      mesh.castShadow = !off;
    }
  }

  /** Show the panels (default) or hide them so the sun map on the roof is seen whole. */
  setPanelsVisible(on: boolean) {
    this.panelsVisible = on;
    for (const m of this.panelMeshes.values()) m.visible = on;
  }

  /** Light up one side of the selected roof (the one pointed at in the list or on the roof). */
  highlightSide(id: number | null) {
    if (this.sideGlow) {
      this.sideGlow.removeFromParent();
      (this.sideGlow.material as THREE.Material).dispose();
      this.sideGlow = null;
    }
    const mesh = id === null ? null : this.sideMeshes.get(id);
    if (!mesh || !this.solarMesh) return;
    const glow = this.sideGlow = new THREE.Mesh(mesh.geometry, new THREE.MeshBasicMaterial({
      color: '#fff3c4', transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8,
    }));
    glow.renderOrder = 7;
    this.solarMesh.add(glow);
  }

  /**
   * Where a side of the selected roof is on screen (CSS px in the window), for a label on it. Null when it
   * faces away, is off screen or the camera is too far for a label to make sense.
   */
  sideScreen(id: number): { x: number; y: number } | null {
    const s = this.sideAnchors.get(id);
    if (!s) return null;
    const toCam = this.camera.position.clone().sub(s.at), dist = toCam.length();
    if (dist > 260 || toCam.dot(s.n) / dist < 0.12) return null;
    const v = s.at.clone().project(this.camera);
    if (v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    return { x: rect.left + (v.x + 1) / 2 * rect.width, y: rect.top + (1 - v.y) / 2 * rect.height };
  }

  clearSolar() {
    if (!this.solarMesh) return;
    this.highlightSide(null);
    this.sideMeshes.clear();
    this.sideAnchors.clear();
    this.disabled.clear();
    if (this.hoverSide !== null) { this.hoverSide = null; this.onSideHover?.(null); }
    this.solarMesh.removeFromParent();
    this.solarMesh.traverse(o => { const m = o as THREE.Mesh; m.geometry?.dispose(); });
    this.activePanelMat?.dispose();
    this.offPanelMat?.dispose();
    this.blockedPanelMat?.dispose();
    this.activePanelMat = null;
    this.offPanelMat = null;
    this.blockedPanelMat = null;
    this.panelMeshes.clear();
    this.blockedPanels.clear();
    this.solarMesh = null;
  }

  // ---------- touch twist ----------

  private fingers = new Map<number, [number, number]>();
  private twist: number | null = null;
  private fingerAngle() {
    const [[ax, ay], [bx, by]] = [...this.fingers.values()];
    return Math.atan2(by - ay, bx - ax);
  }
  private onTouch = (e: PointerEvent) => {
    if (e.pointerType !== 'touch' || (e.type === 'pointermove' && !this.fingers.has(e.pointerId))) return;
    this.fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (this.fingers.size !== 2) return void (this.twist = null);
    const a = this.fingerAngle();
    if (this.twist !== null && e.type === 'pointermove') {
      let d = a - this.twist;
      d = Math.atan2(Math.sin(d), Math.cos(d)); // shortest way round
      // turn the camera about the view centre so the ground turns with the fingers
      const t = this.controls.target, off = this.camera.position.clone().sub(t).applyAxisAngle(UP, d);
      this.camera.position.copy(t).add(off);
      this.camera.lookAt(t);
    }
    this.twist = a;
  };
  private onTouchEnd = (e: PointerEvent) => {
    if (!this.fingers.delete(e.pointerId)) return;
    this.twist = this.fingers.size === 2 ? this.fingerAngle() : null;
  };

  // ---------- grab-the-ground drag ----------

  /** The world point grabbed on mouse down; while dragging it is kept under the cursor. */
  private grab: { p: THREE.Vector3; id: number; moved: boolean; last: number; trail: { t: number; x: number; z: number }[] } | null = null;
  private glide = new THREE.Vector3();
  private plane = new THREE.Plane(new THREE.Vector3(0, 1, 0));

  private rayAt(e: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set((e.clientX - rect.left) / rect.width * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    return this.ray.ray;
  }

  private onDown = (e: PointerEvent) => {
    this.downAt = [e.clientX, e.clientY];
    if (e.button !== 0 || e.pointerType === 'touch') return;
    this.glide.set(0, 0, 0);
    // pressing a panel switches it; dragging on switches every panel crossed the same way
    const pid = this.panelAt(e);
    if (pid !== null) {
      this.paint = { on: this.disabled.has(pid), seen: new Set([pid]) };
      this.onPanelPaint?.(pid, this.paint.on, true);
      this.renderer.domElement.setPointerCapture(e.pointerId);
      return;
    }
    let p: THREE.Vector3 | null = null;
    if (this.groundAt(e)) p = this.hit.clone();
    else {
      // aiming above the horizon or off the map: grab a plane at the view centre's height
      this.plane.constant = -this.controls.target.y;
      const r = this.rayAt(e);
      if (r.direction.y < -0.02) p = r.intersectPlane(this.plane, new THREE.Vector3());
    }
    if (!p) return;
    this.grab = { p, id: e.pointerId, moved: false, last: performance.now(), trail: [] };
    this.renderer.domElement.setPointerCapture(e.pointerId);
  };

  private onDrag = (e: PointerEvent) => {
    if (this.paint) {
      const pid = this.panelAt(e);
      if (pid !== null && !this.paint.seen.has(pid)) { this.paint.seen.add(pid); this.onPanelPaint?.(pid, this.paint.on, false); }
      return;
    }
    const g = this.grab;
    if (!g || e.pointerId !== g.id) return;
    if (!g.moved) {
      if (!this.downAt || Math.hypot(e.clientX - this.downAt[0], e.clientY - this.downAt[1]) < 4) return;
      g.moved = true;
      this.fly = null; this.onUserInteract?.();
      this.renderer.domElement.style.cursor = 'grabbing';
    }
    this.plane.constant = -g.p.y;
    const r = this.rayAt(e);
    // flatten very shallow rays so dragging near the horizon can't fling the camera across the map
    if (r.direction.y > -0.03) r.direction.setY(-0.03).normalize();
    const now = r.intersectPlane(this.plane, new THREE.Vector3());
    if (!now) return;
    const move = g.p.clone().sub(now).setY(0);
    const max = Math.max(50, this.camera.position.distanceTo(this.controls.target) * 0.6);
    if (move.length() > max) move.setLength(max);
    this.shiftView(move);
    // remember where the view was over the last moments, for the release velocity
    const t = performance.now(), tg = this.controls.target;
    g.trail.push({ t, x: tg.x, z: tg.z });
    while (g.trail.length > 2 && t - g.trail[0].t > 100) g.trail.shift();
    g.last = t;
  };

  private onDragEnd = (e: PointerEvent) => {
    if (this.paint) {
      this.paint = null;
      this.paintDone = e.type === 'pointerup';
      if (this.renderer.domElement.hasPointerCapture(e.pointerId)) this.renderer.domElement.releasePointerCapture(e.pointerId);
      return;
    }
    const g = this.grab;
    if (!g || e.pointerId !== g.id) return;
    this.grab = null;
    this.renderer.domElement.style.cursor = '';
    if (this.renderer.domElement.hasPointerCapture(e.pointerId)) this.renderer.domElement.releasePointerCapture(e.pointerId);
    // glide on with the speed of the last ~100 ms, if the mouse was still moving when released
    const a = g.trail[0], b = g.trail[g.trail.length - 1], span = b && (b.t - a.t) / 1000;
    if (!g.moved || !span || span < 0.03 || performance.now() - g.last > 60) return void this.glide.set(0, 0, 0);
    this.glide.set((b.x - a.x) / span, 0, (b.z - a.z) / span);
    const cap = this.camera.position.distanceTo(this.controls.target) * 2.5;
    if (this.glide.length() > cap) this.glide.setLength(cap);
  };

  /** Move target and camera together across the ground (clamped to the map); returns the move applied. */
  private shiftView(move: THREE.Vector3) {
    const target = this.controls.target, lim = this.R;
    move.x = THREE.MathUtils.clamp(target.x + move.x, -lim, lim) - target.x;
    move.z = THREE.MathUtils.clamp(target.z + move.z, -lim, lim) - target.z;
    target.add(move); this.camera.position.add(move);
    return move.clone();
  }

  private applyGlide(dt: number) {
    if (this.grab || this.glide.lengthSq() < 0.25) {
      if (!this.grab) this.glide.set(0, 0, 0);
      // settle the view centre back onto the terrain once the map is let go
      if (!this.grab && !this.fly) this.seatTarget(dt);
      return;
    }
    this.shiftView(this.glide.clone().multiplyScalar(dt));
    this.glide.multiplyScalar(Math.exp(-6 * dt));
    this.seatTarget(dt);
  }

  /** Ease the orbit centre's height toward the terrain under it, so rotating pivots on the ground. */
  private seatTarget(dt: number) {
    const target = this.controls.target, cam = this.camera.position;
    const dy = this.H(target.x, -target.z) - target.y;
    if (Math.abs(dy) < 0.01) return;
    const k = dy * Math.min(1, dt * 6);
    target.y += k; cam.y += k;
  }

  // ---------- keyboard ----------

  private held = new Set<string>();
  private static MOVE_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', '+', '=', '-', '_',
    'w', 'a', 's', 'd', 'q', 'e', 'r', 'f', 'PageUp', 'PageDown']);
  private static keyOf = (e: KeyboardEvent) => e.key.length === 1 ? e.key.toLowerCase() : e.key;

  private onKey = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement | null;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
    const k = MapEngine.keyOf(e);
    if (!MapEngine.MOVE_KEYS.has(k) || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const fresh = !this.held.has(k);
    this.held.add(k);
    this.shift = e.shiftKey;
    this.fly = null;
    this.onUserInteract?.();
    if (fresh) this.applyKeys(0.08);
  };
  private onKeyUp = (e: KeyboardEvent) => { this.held.delete(MapEngine.keyOf(e)); this.shift = e.shiftKey; };
  private onBlur = () => this.held.clear();
  private shift = false;

  /**
   * Smooth movement while keys are held: arrows pan along the ground (speed scales with zoom),
   * Shift+arrows orbit / tilt, +/- zoom.
   */
  private applyKeys(dt: number) {
    if (!this.held.size) return;
    const h = this.held, target = this.controls.target, cam = this.camera.position;
    const offset = cam.clone().sub(target), dist = offset.length();
    const ax = (h.has('ArrowRight') ? 1 : 0) - (h.has('ArrowLeft') ? 1 : 0);
    const ay = (h.has('ArrowUp') ? 1 : 0) - (h.has('ArrowDown') ? 1 : 0);
    const z = (h.has('+') || h.has('=') || h.has('PageUp') ? 1 : 0) - (h.has('-') || h.has('_') || h.has('PageDown') ? 1 : 0);
    // Shift+arrows (or Q/E, R/F) orbit and tilt; arrows and WASD move
    let rot = (h.has('e') ? 1 : 0) - (h.has('q') ? 1 : 0), tilt = (h.has('f') ? 1 : 0) - (h.has('r') ? 1 : 0);
    let x = (h.has('d') ? 1 : 0) - (h.has('a') ? 1 : 0), y = (h.has('w') ? 1 : 0) - (h.has('s') ? 1 : 0);
    if (this.shift) { rot += ax; tilt += ay; } else { x += ax; y += ay; }
    x = Math.sign(x); y = Math.sign(y); rot = Math.sign(rot); tilt = Math.sign(tilt);
    if (rot || tilt) {
      const sph = new THREE.Spherical().setFromVector3(offset);
      sph.theta -= rot * 1.6 * dt;
      sph.phi = THREE.MathUtils.clamp(sph.phi + tilt * 0.9 * dt, 0.15, this.controls.maxPolarAngle); // F / Shift+Up tilts toward the horizon
      cam.copy(target).add(offset.setFromSpherical(sph));
      offset.subVectors(cam, target);
    }
    if (x || y) {
      const fwd = new THREE.Vector3(-offset.x, 0, -offset.z).normalize(), right = new THREE.Vector3(-fwd.z, 0, fwd.x);
      const step = Math.max(10, dist * 0.5) * dt;
      const move = fwd.multiplyScalar(y * step).addScaledVector(right, x * step);
      // stay inside the map
      const lim = this.R;
      move.x = THREE.MathUtils.clamp(target.x + move.x, -lim, lim) - target.x;
      move.z = THREE.MathUtils.clamp(target.z + move.z, -lim, lim) - target.z;
      target.add(move); cam.add(move);
      // keep the target on the terrain so the view doesn't sink into hills
      const dy = this.H(target.x, -target.z) - target.y;
      target.y += dy; cam.y += dy;
    }
    if (z) {
      const len = THREE.MathUtils.clamp(dist * Math.exp(-z * 1.4 * dt), this.controls.minDistance, this.controls.maxDistance);
      cam.copy(target).add(offset.setLength(len));
    }
  }

  private onPointerMove = (e: PointerEvent) => {
    if (e.buttons || e.pointerType === 'touch') return;
    if (this.solarMode && this.solarCtx?.surface) {
      cancelAnimationFrame(this.tipRaf);
      this.tipRaf = requestAnimationFrame(() => {
        const pid = this.panelAt(e);
        const sid = pid !== null ? (this.panelMeshes.get(pid)?.userData.sideId as number ?? null) : this.sideAt(e);
        if (sid !== this.hoverSide) { this.hoverSide = sid; this.onSideHover?.(sid); }
        if (pid !== null || sid !== null) {
          this.setHover(null);
          this.renderer.domElement.style.cursor = pid !== null ? 'pointer' : '';
          return;
        }
        const b = this.buildingAt(e);
        this.setHover(b?.p ?? null);
        this.renderer.domElement.style.cursor = b ? 'pointer' : '';
      });
    }
  };
}
