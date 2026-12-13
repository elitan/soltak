// Clean architectural wall and roof textures for 3D buildings (no procedural chimneys or fake windows).
import * as THREE from 'three';
import type { OBB, RoofSpec } from './roofs';

function canvasTexture(draw: (ctx: CanvasRenderingContext2D, S: number) => void, S = 256) {
  const cv = document.createElement('canvas'); cv.width = cv.height = S;
  const ctx = cv.getContext('2d')!;
  draw(ctx, S);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Subtle vertical board panelling, 2 m tile. */
export function wallTexture() {
  const t = canvasTexture((ctx, S) => {
    ctx.fillStyle = '#f2f2f2'; ctx.fillRect(0, 0, S, S);
    const boards = 14, w = S / boards;
    for (let i = 0; i < boards; i++) {
      const l = 232 + Math.round(Math.random() * 18);
      ctx.fillStyle = `rgb(${l},${l},${l})`; ctx.fillRect(i * w, 0, w, S);
      ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.fillRect(i * w, 0, 1.4, S);
      ctx.fillStyle = 'rgba(255,255,255,0.3)'; ctx.fillRect(i * w + 1.4, 0, 1, S);
    }
  });
  t.repeat.set(0.5, 0.5);
  return t;
}

/** Roof tile rows (v runs up the slope), 2 m tile. */
export function roofTexture() {
  const t = canvasTexture((ctx, S) => {
    ctx.fillStyle = '#d9d9d9'; ctx.fillRect(0, 0, S, S);
    const rows = 6, rh = S / rows, cols = 7, cw = S / cols;
    for (let r = 0; r < rows; r++) {
      const g = ctx.createLinearGradient(0, r * rh, 0, (r + 1) * rh);
      g.addColorStop(0, 'rgba(255,255,255,0.22)'); g.addColorStop(0.75, 'rgba(0,0,0,0.05)'); g.addColorStop(1, 'rgba(0,0,0,0.32)');
      ctx.fillStyle = g; ctx.fillRect(0, r * rh, S, rh);
      for (let c = 0; c <= cols; c++) {
        const x = c * cw + (r % 2 ? cw / 2 : 0);
        ctx.fillStyle = 'rgba(0,0,0,0.16)'; ctx.fillRect(x, r * rh, 1.4, rh);
      }
    }
  });
  t.repeat.set(0.5, 0.5);
  return t;
}

/** UVs for a pitched roof: u along the ridge, v up the slope (meters). */
export function roofUVs(g: THREE.BufferGeometry, box: OBB, spec: RoofSpec) {
  const p = g.attributes.position, uv = new Float32Array(p.count * 2);
  const c = Math.cos(box.angle), s = Math.sin(box.angle), cosP = Math.cos(spec.pitch * Math.PI / 180);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i) - box.cx, y = -p.getZ(i) - box.cy;
    const u = x * c + y * s, v = -x * s + y * c;
    uv[i * 2] = u; uv[i * 2 + 1] = (box.short / 2 - Math.abs(v)) / cosP;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/** Height of the stone plinth the walls stand on. */
export const PLINTH = 0.45;
