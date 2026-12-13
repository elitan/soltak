/// <reference lib="webworker" />
// Solar potential of one roof, from Lantmäteriet's 1 m laser surface and SMHI STRÅNG irradiance.
//
// 1. Roof facets: a plane is fitted around every roof cell, cells with the same orientation are grown into
//    facets, and each facet gets one clean plane (tilt + direction).
// 2. Shadows: for every hour of the year with the sun up, a ray from each roof cell towards the sun is
//    marched through the surrounding surface (houses, trees) and checked against the far horizon (hills).
// 3. Energy: direct light (only when lit) + diffuse sky light (reduced by what hides the sky) + light
//    reflected from the ground, from SMHI's hourly values for several years, averaged per year.

import { sunPosition } from './sun';
import { MONTHLY_SPOT_ORE, spotPriceOre, type PriceZone } from './prices';

const ZONE_LIST: readonly PriceZone[] = ['SE1', 'SE2', 'SE3', 'SE4'];

export type SolarInput = {
  lat: number; lon: number;
  /** Grid azimuth of true north in degrees (SWEREF 99 TM meridian convergence). */
  northAz: number;
  /** The window around the building, 1 m cells, row 0 = north: absolute surface and ground heights (m). */
  W: number; H: number; dsm: Float32Array; ground: Float32Array;
  /** 1 for cells on this building's roof. */
  roof: Uint8Array;
  /** Elevation angle (degrees) of the terrain beyond the window, per 1° of true azimuth. */
  horizon: Float32Array;
  /** Per year, per hour of a 366-day year (UTC): direct normal and diffuse irradiance (W/m²), sunshine minutes. */
  years: { dni: Float32Array; dhi: Float32Array; sun: Float32Array }[];
  refYear: number;
};

export type Facet = {
  cells: number; area: number; tilt: number; azimuth: number;
  /** kWh/m² per year on the facet, mean of its cells */
  kwhM2: number; sunHours: number;
  /** Share of the direct light lost to shadows. */
  shade: number;
  /** Monthly kWh/m² on this facet (Jan–Dec). */
  monthlyKwhM2: number[];
  /** Hourly-weighted spot price (öre/kWh) captured by this facet per Swedish price zone. */
  captureOre: Record<PriceZone, number>;
  /** Monthly hourly-weighted spot price (öre/kWh, Jan–Dec) per zone. */
  monthlyCaptureOre: Record<PriceZone, number[]>;
  /** z = a + b·(i − i0) + c·(j0 − j) in metres, around cell (i0, j0) */
  plane: { a: number; b: number; c: number; i0: number; j0: number };
};

export type SolarOutput = {
  /** Window cell index, kWh/m² per year, sun hours per year, facet index, for every roof cell. */
  cell: Int32Array; kwh: Float32Array; hours: Float32Array; facet: Int32Array;
  facets: Facet[];
  /** kWh/m² per year on an unshaded panel facing south at 40°, for comparison. */
  ideal: number;
  /** Sunshine hours per year at this place (SMHI). */
  placeSunHours: number;
};

const RAD = Math.PI / 180, ALBEDO = 0.2, MARCH = 150;

function run(inp: SolarInput, progress: (f: number) => void): SolarOutput {
  const { W, H, dsm, roof } = inp;
  const cells: number[] = [];
  for (let k = 0; k < W * H; k++) if (roof[k]) cells.push(k);
  const n = cells.length;

  // --- 1. a local plane around each cell (5 × 5, only neighbours at a similar height) ---
  const nx = new Float32Array(n), ny = new Float32Array(n), nz = new Float32Array(n), resid = new Float32Array(n);
  const index = new Int32Array(W * H).fill(-1);
  cells.forEach((k, c) => (index[k] = c));
  const fitPlane = (members: number[], i0: number, j0: number) => {
    // least squares z = a + b·x + c·y, x east, y north, around (i0, j0)
    let s = 0, sx = 0, sy = 0, sz = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0;
    for (const k of members) {
      const x = (k % W) - i0, y = j0 - Math.floor(k / W), z = dsm[k];
      s++; sx += x; sy += y; sz += z; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z;
    }
    const mx = sx / s, my = sy / s, mz = sz / s;
    const cxx = sxx / s - mx * mx, cyy = syy / s - my * my, cxy = sxy / s - mx * my, cxz = sxz / s - mx * mz, cyz = syz / s - my * mz;
    const det = cxx * cyy - cxy * cxy;
    const b = det > 1e-9 ? (cxz * cyy - cyz * cxy) / det : 0, c = det > 1e-9 ? (cyz * cxx - cxz * cxy) / det : 0;
    const a = mz - b * mx - c * my;
    let e = 0;
    for (const k of members) { const r = dsm[k] - (a + b * ((k % W) - i0) + c * (j0 - Math.floor(k / W))); e += r * r; }
    return { a, b, c, rmse: Math.sqrt(e / s) };
  };
  for (let c = 0; c < n; c++) {
    const k = cells[c], i = k % W, j = Math.floor(k / W), members: number[] = [];
    for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
      const i2 = i + di, j2 = j + dj;
      if (i2 < 0 || j2 < 0 || i2 >= W || j2 >= H) continue;
      const k2 = j2 * W + i2;
      if (roof[k2] && Math.abs(dsm[k2] - dsm[k]) < 2.5) members.push(k2);
    }
    const p = members.length >= 4 ? fitPlane(members, i, j) : { b: 0, c: 0, rmse: 9 };
    const len = Math.hypot(p.b, p.c, 1);
    nx[c] = -p.b / len; ny[c] = -p.c / len; nz[c] = 1 / len; resid[c] = p.rmse;
  }

  // --- grow facets from the flattest cells: neighbours facing the same way (within 15°) ---
  const facetOf = new Int32Array(n).fill(-1), groups: number[][] = [];
  const order = [...Array(n).keys()].sort((x, y) => resid[x] - resid[y]);
  const cosMax = Math.cos(15 * RAD);
  for (const seed of order) {
    if (facetOf[seed] >= 0) continue;
    const id = groups.length, members = [seed], queue = [seed];
    facetOf[seed] = id;
    let mx = nx[seed], my = ny[seed], mz = nz[seed];
    while (queue.length) {
      const c = queue.pop()!, k = cells[c], i = k % W, j = Math.floor(k / W);
      const len = Math.hypot(mx, my, mz), ux = mx / len, uy = my / len, uz = mz / len;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const i2 = i + di, j2 = j + dj;
        if (i2 < 0 || j2 < 0 || i2 >= W || j2 >= H) continue;
        const c2 = index[j2 * W + i2];
        if (c2 < 0 || facetOf[c2] >= 0) continue;
        if (nx[c2] * ux + ny[c2] * uy + nz[c2] * uz < cosMax || Math.abs(dsm[cells[c2]] - dsm[k]) > 1.5) continue;
        facetOf[c2] = id; members.push(c2); queue.push(c2);
        mx += nx[c2]; my += ny[c2]; mz += nz[c2];
      }
    }
    groups.push(members);
  }
  // small pieces (edges, chimneys, noise) join the neighbouring facet they share the longest border with
  const MIN = 6;
  for (let g = 0; g < groups.length; g++) {
    if (groups[g].length >= MIN || !groups[g].length) continue;
    const border = new Map<number, number>();
    for (const c of groups[g]) {
      const k = cells[c], i = k % W, j = Math.floor(k / W);
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const c2 = index[(j + dj) * W + (i + di)];
        if (c2 >= 0 && facetOf[c2] !== g && groups[facetOf[c2]].length >= MIN) border.set(facetOf[c2], (border.get(facetOf[c2]) ?? 0) + 1);
      }
    }
    const to = [...border].sort((x, y) => y[1] - x[1])[0]?.[0];
    if (to === undefined) continue;
    for (const c of groups[g]) facetOf[c] = to;
    groups[to].push(...groups[g]); groups[g] = [];
  }

  // one plane per facet; facets steeper than 70° are walls or tree edges, not roof
  type F = { members: number[]; plane: Facet['plane']; n: [number, number, number]; tilt: number; azimuth: number };
  const facets: F[] = [];
  const cellFacet = new Int32Array(n).fill(-1);
  for (const members of groups) {
    if (members.length < MIN) continue;
    const ks = members.map(c => cells[c]), k0 = ks[0], i0 = k0 % W, j0 = Math.floor(k0 / W);
    const p = fitPlane(ks, i0, j0), len = Math.hypot(p.b, p.c, 1);
    const v: [number, number, number] = [-p.b / len, -p.c / len, 1 / len];
    const tilt = Math.acos(v[2]) / RAD;
    if (tilt > 70) continue;
    const azimuth = tilt < 3 ? 180 : ((Math.atan2(v[0], v[1]) / RAD - inp.northAz) % 360 + 360) % 360;
    for (const c of members) cellFacet[c] = facets.length;
    facets.push({ members, plane: { a: p.a, b: p.b, c: p.c, i0, j0 }, n: v, tilt, azimuth });
  }
  const used = [...Array(n).keys()].filter(c => cellFacet[c] >= 0), m = used.length;
  const planeZ = (f: F, k: number) => f.plane.a + f.plane.b * ((k % W) - f.plane.i0) + f.plane.c * (f.plane.j0 - Math.floor(k / W));

  // --- sky view: how much of the sky each cell sees (16 directions, 60 m, plus the far horizon) ---
  let zmax = -Infinity;
  for (let k = 0; k < W * H; k++) zmax = Math.max(zmax, dsm[k]);
  const svf = new Float32Array(m), z0 = new Float32Array(m);
  for (let u = 0; u < m; u++) {
    const c = used[u], k = cells[c];
    z0[u] = planeZ(facets[cellFacet[c]], k) + 0.3;
    let sum = 0;
    for (let d = 0; d < 16; d++) {
      const az = d * 22.5, ga = (az + inp.northAz) * RAD, dx = Math.sin(ga), dy = -Math.cos(ga);
      let h = Math.max(0, inp.horizon[Math.round(az) % 360]) * RAD;
      for (let t = 1.5; t < 60; t += 1) {
        const x = Math.floor((k % W) + 0.5 + dx * t), y = Math.floor(Math.floor(k / W) + 0.5 + dy * t);
        if (x < 0 || y < 0 || x >= W || y >= H) break;
        h = Math.max(h, Math.atan2(dsm[y * W + x] - z0[u], t));
      }
      sum += Math.cos(h) ** 2;
    }
    svf[u] = sum / 16;
  }

  // --- the year, hour by hour ---
  const kwh = new Float32Array(m), hours = new Float32Array(m), beamLit = new Float32Array(m), beamAll = new Float32Array(m);
  const ny_ = inp.years.length;
  const nf = facets.length;
  const facetMonthly = Array.from({ length: nf }, () => new Float64Array(12));
  const facetMonthlySpot: Record<PriceZone, Float64Array[]> = {
    SE1: Array.from({ length: nf }, () => new Float64Array(12)),
    SE2: Array.from({ length: nf }, () => new Float64Array(12)),
    SE3: Array.from({ length: nf }, () => new Float64Array(12)),
    SE4: Array.from({ length: nf }, () => new Float64Array(12)),
  };
  const facetHour = new Float64Array(nf);
  const cosF = new Float32Array(nf), skyF = facets.map(f => (1 + f.n[2]) / 2), gndF = facets.map(f => (1 - f.n[2]) / 2);
  const ideal = { n: [0, -Math.sin(40 * RAD), Math.cos(40 * RAD)] }; // south, 40°, in true north frame
  let idealSum = 0, placeSun = 0;
  const lit = new Uint8Array(m);
  const t0 = Date.UTC(inp.refYear, 0, 1);
  for (let ho = 0; ho < 366 * 24; ho++) {
    if (ho % 240 === 0) progress(ho / (366 * 24));
    let dni = 0, dhi = 0, sunMin = 0;
    for (const y of inp.years) { if (y.dni[ho] >= 0) { dni += y.dni[ho]; dhi += y.dhi[ho]; sunMin += y.sun[ho]; } }
    if (dni <= 0 && dhi <= 0) continue;
    placeSun += sunMin / 60;
    const dt = new Date(t0 + ho * 3600_000);
    const month = dt.getUTCMonth();
    const localHour = (dt.getUTCHours() + (month >= 3 && month <= 9 ? 2 : 1)) % 24;
    const { elevation: el, azimuth: az } = sunPosition(inp.lat, inp.lon, dt);
    facetHour.fill(0);
    if (el <= 0) {
      for (let u = 0; u < m; u++) {
        const f = cellFacet[used[u]];
        const v = dhi * svf[u] * skyF[f];
        kwh[u] += v;
        facetHour[f] += v;
      }
    } else {
      const ga = (az + inp.northAz) * RAD, ce = Math.cos(el * RAD), se = Math.sin(el * RAD), te = se / ce;
      const sx = Math.sin(ga) * ce, sy = Math.cos(ga) * ce, ghi = dni * se + dhi;
      facets.forEach((f, i) => (cosF[i] = f.n[0] * sx + f.n[1] * sy + f.n[2] * se));
      const ta = az * RAD, idealCos = Math.max(0, ideal.n[1] * Math.cos(ta) * ce + ideal.n[2] * se);
      idealSum += dni * idealCos + dhi * (1 + ideal.n[2]) / 2 + ghi * ALBEDO * (1 - ideal.n[2]) / 2;
      const far = el < inp.horizon[Math.round(az) % 360];
      const dx = Math.sin(ga), dy = -Math.cos(ga);
      for (let u = 0; u < m; u++) {
        const c = used[u], f = cellFacet[c], cos = cosF[f];
        let beam = 0;
        lit[u] = 0;
        if (cos > 0 && dni > 0) {
          beamAll[u] += dni * cos;
          if (!far) {
            const k = cells[c], x0 = (k % W) + 0.5, y0 = Math.floor(k / W) + 0.5;
            let blocked = false;
            for (let t = 1; t < MARCH; t += 0.7) {
              const zr = z0[u] + t * te;
              if (zr > zmax) break;
              const x = Math.floor(x0 + dx * t), y = Math.floor(y0 + dy * t);
              if (x < 0 || y < 0 || x >= W || y >= H) break;
              if (dsm[y * W + x] > zr) { blocked = true; break; }
            }
            if (!blocked) { beam = dni * cos; lit[u] = 1; beamLit[u] += beam; hours[u] += sunMin / 60; }
          }
        }
        const v = beam + dhi * svf[u] * skyF[f] + ghi * ALBEDO * gndF[f];
        kwh[u] += v;
        facetHour[f] += v;
      }
    }
    for (let i = 0; i < nf; i++) {
      const fh = facetHour[i];
      if (fh <= 0) continue;
      facetMonthly[i][month] += fh;
      for (const z of ZONE_LIST) {
        facetMonthlySpot[z][i][month] += fh * spotPriceOre(z, month, localHour);
      }
    }
  }

  // --- per year, per facet ---
  const per = 1 / (ny_ * 1000);
  const out: SolarOutput = {
    cell: Int32Array.from(used, c => cells[c]), kwh: kwh.map(v => v * per), hours: hours.map(v => v / ny_),
    facet: Int32Array.from(used, c => cellFacet[c]),
    facets: facets.map((f, i) => {
      let s = 0, h = 0, cnt = 0, lb = 0, ab = 0;
      for (let u = 0; u < m; u++) if (cellFacet[used[u]] === i) { s += kwh[u] * per; h += hours[u] / ny_; cnt++; lb += beamLit[u]; ab += beamAll[u]; }
      const monthlyKwhM2 = Array.from(facetMonthly[i], v => (cnt ? (v * per) / cnt : 0));
      const totalRaw = facetMonthly[i].reduce((a, b) => a + b, 0);
      const captureOre = {} as Record<PriceZone, number>;
      const monthlyCaptureOre = {} as Record<PriceZone, number[]>;
      for (const z of ZONE_LIST) {
        let weighted = 0;
        monthlyCaptureOre[z] = Array.from({ length: 12 }, (_, mo) => {
          const raw = facetMonthly[i][mo];
          const sp = facetMonthlySpot[z][i][mo];
          weighted += sp;
          return raw > 0 ? sp / raw : MONTHLY_SPOT_ORE[z][mo];
        });
        captureOre[z] = totalRaw > 0 ? weighted / totalRaw : MONTHLY_SPOT_ORE[z][5];
      }
      return {
        cells: cnt, area: cnt / Math.cos(f.tilt * RAD), tilt: f.tilt, azimuth: f.azimuth,
        kwhM2: cnt ? s / cnt : 0, sunHours: cnt ? h / cnt : 0, shade: ab ? 1 - lb / ab : 0,
        monthlyKwhM2, captureOre, monthlyCaptureOre, plane: f.plane,
      };
    }),
    ideal: idealSum * per, placeSunHours: placeSun / ny_,
  };
  progress(1);
  return out;
}

self.onmessage = (e: MessageEvent<SolarInput>) => {
  try {
    const out = run(e.data, f => self.postMessage({ progress: f }));
    self.postMessage({ result: out }, [out.cell.buffer, out.kwh.buffer, out.hours.buffer, out.facet.buffer]);
  } catch (err) {
    self.postMessage({ error: (err as Error).message });
  }
};
