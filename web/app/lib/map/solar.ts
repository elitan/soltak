// Solar potential of a roof: gathers the inputs (laser surface around the building, terrain horizon out to
// 20 km, SMHI STRÅNG irradiance for three years) and runs the calculation in a worker (solar.worker.ts).

import { LocalProjection, pip, segDist, type Poly } from './geo';
import { fetchTerrarium, type Elevation, type Surface, type TMGrid } from './sources';
import type { SolarInput, SolarOutput } from './solar.worker';

export type { Facet, SolarOutput } from './solar.worker';
export type SolarCtx = { P: LocalProjection; elev: Elevation | null; surface: Surface | null };
export type RoofCell = { corners: [number, number, number][]; kwh: number; hours: number; facet: number };
export type SolarResult = SolarOutput & {
  /** Roof cells as quads in local map metres [x, y, height above ground], for drawing. */
  quads: RoofCell[];
  years: [number, number];
  lat: number;
  lon: number;
};


const SHADE_RADIUS = 150; // m of houses and trees around the building that can cast shadows
const HORIZON_KM = 20;

// ---------- SMHI STRÅNG ----------

const STRANG = 'https://opendata-download-metanalys.smhi.se/api/category/strang1g/version/1/geotype/point';
const strangCache = new Map<string, Promise<SolarInput['years']>>();

/** Hourly direct normal (118) and diffuse (122) irradiance and sunshine minutes (119), per year, indexed by
 * hour of a 366-day year. Values are instantaneous at the full hour (UTC). */
function strang(lat: number, lon: number, from: number, to: number) {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)},${from}`;
  let p = strangCache.get(key);
  if (!p) {
    p = (async () => {
      const get = async (param: number) => {
        const r = await fetch(`${STRANG}/lon/${lon.toFixed(3)}/lat/${lat.toFixed(3)}/parameter/${param}/data.json?from=${from}010100&to=${to}123123&interval=hourly`);
        if (!r.ok) throw new Error(r.status === 404 ? 'SMHI saknar soldata här (STRÅNG täcker Norden)' : 'SMHI ' + r.status);
        return (await r.json()) as { date_time: string; value: number }[];
      };
      const [dni, dhi, sun] = await Promise.all([get(118), get(122), get(119)]);
      const years: SolarInput['years'] = [];
      for (let y = from; y <= to; y++) years.push({ dni: new Float32Array(8784).fill(NaN), dhi: new Float32Array(8784).fill(NaN), sun: new Float32Array(8784).fill(NaN) });
      const put = (rows: typeof dni, k: 'dni' | 'dhi' | 'sun') => {
        for (const { date_time, value } of rows) {
          const t = Date.parse(date_time), d = new Date(t), y = d.getUTCFullYear() - from;
          if (y < 0 || y >= years.length || !(value >= 0)) continue;
          years[y][k][Math.floor((t - Date.UTC(d.getUTCFullYear(), 0, 1)) / 3600_000)] = value;
        }
      };
      put(dni, 'dni'); put(dhi, 'dhi'); put(sun, 'sun');
      // an hour only counts when all three values are there
      for (const y of years) for (let h = 0; h < 8784; h++) if (!(y.dhi[h] >= 0 && y.sun[h] >= 0)) y.dni[h] = NaN;
      return years;
    })();
    p.catch(() => strangCache.delete(key));
    strangCache.set(key, p);
  }
  return p;
}

// ---------- far horizon ----------

const farCache = new Map<string, Promise<Elevation>>();

/** Coarse terrain (~100 m) for 20 km around a place, for hills and mountains on the horizon. */
function farTerrain(lat: number, lon: number) {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  let p = farCache.get(key);
  if (!p) {
    p = fetchTerrarium(new LocalProjection(lat, lon).bbox(HORIZON_KM * 1000 + 2000), 10);
    p.catch(() => farCache.delete(key));
    farCache.set(key, p);
  }
  return p;
}

const bilinear = (g: TMGrid<Float32Array>, E: number, N: number) => {
  const fx = (E - g.minE) / g.res - 0.5, fy = (g.maxN - N) / g.res - 0.5;
  if (fx < 0 || fy < 0 || fx > g.W - 1 || fy > g.H - 1) return NaN;
  const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, d = g.data, W = g.W;
  const i1 = Math.min(i + 1, g.W - 1), j1 = Math.min(j + 1, g.H - 1);
  return (d[j * W + i] * (1 - u) + d[j * W + i1] * u) * (1 - v) + (d[j1 * W + i] * (1 - u) + d[j1 * W + i1] * u) * v;
};

// ---------- the roof ----------

/** Analyse the roof of the building with footprint `p` (local map metres). */
export async function analyseRoof(ctx: SolarCtx, p: Poly, onProgress: (step: string, f?: number) => void): Promise<SolarResult> {
  const { P, elev, surface } = ctx;
  if (!surface || !elev?.tm) throw new Error('Kräver Lantmäteriets laserdata (Sverige)');
  const sg = surface.grid, dtm = elev.tm, toTM = surface.toTM;
  let cx = 0, cy = 0;
  for (const [x, y] of p.outer) { cx += x; cy += y; }
  cx /= p.outer.length; cy /= p.outer.length;
  const [lat, lon] = P.unproj(cx, cy);

  const thisYear = new Date().getUTCFullYear(), from = thisYear - 3, to = thisYear - 1;
  onProgress('Hämtar soldata från SMHI');
  const yearsP = strang(lat, lon, from, to);
  const farP = farTerrain(lat, lon).catch(() => null);

  // footprint and the window around it, in SWEREF 99 TM, snapped to the laser grid
  const tm = (x: number, y: number) => { const [la, lo] = P.unproj(x, y); return toTM([lo, la]); };
  const outer = p.outer.map(([x, y]) => tm(x, y)), holes = p.holes.map(h => h.map(([x, y]) => tm(x, y)));
  const Es = outer.map(q => q[0]), Ns = outer.map(q => q[1]);
  const i0 = Math.max(0, Math.floor((Math.min(...Es) - SHADE_RADIUS - sg.minE) / sg.res));
  const i1 = Math.min(sg.W, Math.ceil((Math.max(...Es) + SHADE_RADIUS - sg.minE) / sg.res));
  const j0 = Math.max(0, Math.floor((sg.maxN - Math.max(...Ns) - SHADE_RADIUS) / sg.res));
  const j1 = Math.min(sg.H, Math.ceil((sg.maxN - Math.min(...Ns) + SHADE_RADIUS) / sg.res));
  const W = i1 - i0, H = j1 - j0;
  if (W <= 0 || H <= 0) throw new Error('Byggnaden ligger utanför laserdatan');
  const dsm = new Float32Array(W * H), ground = new Float32Array(W * H), above = new Float32Array(W * H);
  const inside = (E: number, N: number) => pip(E, N, outer) && !holes.some(h => pip(E, N, h));
  const cE = (i: number) => sg.minE + (i0 + i + 0.5) * sg.res, cN = (j: number) => sg.maxN - (j0 + j + 0.5) * sg.res;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i, g = bilinear(dtm, cE(i), cN(j));
    ground[k] = Number.isFinite(g) ? g : 0;
    above[k] = sg.data[(j0 + j) * sg.W + i0 + i] / 100;
  }
  const { roof, shift } = findRoof(above, W, H, cE, cN, inside, (E, N) => segDist(E, N, outer));
  let roofCells = 0, zRoof = 0;
  for (let k = 0; k < W * H; k++) {
    dsm[k] = ground[k] + above[k];
    if (roof[k]) { roofCells++; zRoof += dsm[k]; }
  }
  if (roofCells < 10) throw new Error('För få laserpunkter på det här taket');
  zRoof /= roofCells;

  // grid azimuth of true north (meridian convergence)
  const [e1, n1] = toTM([lon, lat]), [e2, n2] = toTM([lon, lat + 0.01]);
  const northAz = Math.atan2(e2 - e1, n2 - n1) * 180 / Math.PI;

  // horizon beyond the window: Lantmäteriet terrain inside the map area, coarse terrain further out
  onProgress('Mäter horisonten');
  const far = await farP;
  const here = new LocalProjection(lat, lon), horizon = new Float32Array(360);
  for (let a = 0; a < 360; a++) {
    const s = Math.sin(a * Math.PI / 180), c = Math.cos(a * Math.PI / 180);
    let best = -90;
    for (let d = SHADE_RADIUS; d < HORIZON_KM * 1000; d *= 1.03) {
      const [la, lo] = here.unproj(d * s, d * c);
      let z = NaN;
      if (d < 3000) { const [E, N] = toTM([lo, la]); z = bilinear(dtm, E, N); }
      if (!Number.isFinite(z) && far) z = far.at(la, lo);
      if (!Number.isFinite(z)) continue;
      const drop = d * d / (2 * 6371000) * 0.87; // earth curvature, less refraction
      best = Math.max(best, Math.atan2(z - drop - zRoof, d) * 180 / Math.PI);
    }
    horizon[a] = best;
  }

  const years = await yearsP;
  onProgress('Simulerar sol & skuggor timme för timme', 0);
  const input: SolarInput = { lat, lon, northAz, W, H, dsm, ground, roof, horizon, years, refYear: 2024 };
  const out = await new Promise<SolarOutput>((resolve, reject) => {
    const w = new Worker(new URL('./solar.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<{ progress?: number; result?: SolarOutput; error?: string }>) => {
      if (e.data.progress !== undefined) onProgress('Simulerar sol & skuggor timme för timme', e.data.progress);
      if (e.data.result) { resolve(e.data.result); w.terminate(); }
      if (e.data.error) { reject(new Error(e.data.error)); w.terminate(); }
    };
    w.onerror = e => { reject(new Error(e.message || 'Solberäkningen misslyckades')); w.terminate(); };
    w.postMessage(input);
  });

  // quads for drawing: window cell corners -> local map metres, height above ground on the facet plane
  const toLocal = affineToLocal(P, toTM, cx, cy);
  const quads: RoofCell[] = [];
  for (let u = 0; u < out.cell.length; u++) {
    const k = out.cell[u], i = k % W, j = Math.floor(k / W), f = out.facets[out.facet[u]], pl = f.plane;
    const g = ground[k];
    // drawn where the map's footprint is: the laser roof moved by the offset between the two
    if (!inside(cE(i) - shift[0], cN(j) - shift[1]) && segDist(cE(i) - shift[0], cN(j) - shift[1], outer) > 0.6) continue;
    const corner = (di: number, dj: number): [number, number, number] => {
      const E = sg.minE + (i0 + i + di) * sg.res - shift[0], N = sg.maxN - (j0 + j + dj) * sg.res - shift[1];
      const z = pl.a + pl.b * (i + di - 0.5 - pl.i0) + pl.c * (pl.j0 - (j + dj - 0.5));
      const [x, y] = toLocal(E, N);
      return [x, y, z - g];
    };
    quads.push({ corners: [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)], kwh: out.kwh[u], hours: out.hours[u], facet: out.facet[u] });
  }
  return { ...out, quads, years: [from, to], lat, lon };
}

/**
 * The roof in the laser data: a map footprint is often a few metres off, and sparse laser data leaves empty
 * cells. Raised cells near the footprint, holes filled from their neighbours, grown from inside the footprint
 * over cells at a similar height. Returns the roof cells and the offset [dE, dN] of the laser roof from the
 * footprint (for drawing it on the map's building).
 */
function findRoof(above: Float32Array, W: number, H: number, cE: (i: number) => number, cN: (j: number) => number,
  inside: (E: number, N: number) => boolean, dist: (E: number, N: number) => number) {
  const NEAR = 6, n = W * H;
  const near = new Uint8Array(n), inFoot = new Uint8Array(n);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i, E = cE(i), N = cN(j);
    if (inside(E, N)) { inFoot[k] = near[k] = 1; } else if (dist(E, N) < NEAR) near[k] = 1;
  }
  const raised = (v: number) => v > 1.8 && v < 60;
  const N8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  // fill holes: an empty cell surrounded by roof gets the median of its raised neighbours (twice, for 2 m gaps)
  for (let pass = 0; pass < 2; pass++) {
    const fill: [number, number][] = [];
    for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
      const k = j * W + i;
      if (!near[k] || raised(above[k])) continue;
      const hs = N8.map(([di, dj]) => above[k + dj * W + di]).filter(raised).sort((a, b) => a - b);
      if (hs.length >= 5) fill.push([k, hs[hs.length >> 1]]);
    }
    for (const [k, v] of fill) above[k] = v;
  }
  // grow from the raised cells inside the footprint, over neighbours less than 1.2 m higher or lower
  const roof = new Uint8Array(n), queue: number[] = [];
  for (let k = 0; k < n; k++) if (inFoot[k] && raised(above[k])) { roof[k] = 1; queue.push(k); }
  while (queue.length) {
    const k = queue.pop()!, i = k % W, j = (k / W) | 0;
    for (const [di, dj] of N8) {
      const i2 = i + di, j2 = j + dj, k2 = j2 * W + i2;
      if (i2 < 0 || j2 < 0 || i2 >= W || j2 >= H || roof[k2] || !near[k2] || !raised(above[k2])) continue;
      if (Math.abs(above[k2] - above[k]) > 1.2) continue;
      roof[k2] = 1; queue.push(k2);
    }
  }
  // the offset that lays the laser roof best over the footprint
  let best = -1, shift: [number, number] = [0, 0];
  for (let sj = -5; sj <= 5; sj++) for (let si = -5; si <= 5; si++) {
    let hit = 0;
    for (let j = Math.max(0, -sj); j < Math.min(H, H - sj); j++) for (let i = Math.max(0, -si); i < Math.min(W, W - si); i++) {
      if (inFoot[j * W + i] && roof[(j + sj) * W + i + si]) hit++;
    }
    const score = hit - 0.01 * Math.hypot(si, sj); // ties: the smallest move
    if (score > best) { best = score; shift = [si, -sj]; }
  }
  return { roof, shift: [shift[0] * (cE(1) - cE(0)), shift[1] * (cE(1) - cE(0))] as [number, number] };
}

/** SWEREF 99 TM -> local map metres, linear around a point (exact to millimetres over a few hundred metres). */
function affineToLocal(P: LocalProjection, toTM: Surface['toTM'], cx: number, cy: number) {
  const at = (x: number, y: number) => { const [la, lo] = P.unproj(x, y); return toTM([lo, la]); };
  const [E0, N0] = at(cx, cy), [Ex, Nx] = at(cx + 100, cy), [Ey, Ny] = at(cx, cy + 100);
  const a = (Ex - E0) / 100, b = (Ey - E0) / 100, c = (Nx - N0) / 100, d = (Ny - N0) / 100, det = a * d - b * c;
  return (E: number, N: number): [number, number] => {
    const dE = E - E0, dN = N - N0;
    return [cx + (d * dE - b * dN) / det, cy + (-c * dE + a * dN) / det];
  };
}

/** Colour for kWh/m² per year: dark blue (little) -> purple -> red -> orange -> yellow (a lot). */
export function heat(kwh: number): [number, number, number] {
  const stops: [number, [number, number, number]][] = [[350, [0.13, 0.17, 0.45]], [600, [0.45, 0.2, 0.55]], [800, [0.8, 0.22, 0.25]], [950, [0.96, 0.55, 0.1]], [1100, [1, 0.92, 0.35]]];
  if (kwh <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) if (kwh <= stops[i][0]) {
    const [k0, c0] = stops[i - 1], [k1, c1] = stops[i], t = (kwh - k0) / (k1 - k0);
    return [c0[0] + (c1[0] - c0[0]) * t, c0[1] + (c1[1] - c0[1]) * t, c0[2] + (c1[2] - c0[2]) * t];
  }
  return stops[stops.length - 1][1];
}
export const HEAT_STOPS = [350, 600, 800, 950, 1100];
