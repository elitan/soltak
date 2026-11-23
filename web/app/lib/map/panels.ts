// Solar panels laid out on one roof side, the way an installer would: standard modules in straight rows,
// kept back from the eaves, ridge and gable edges, rows lined up in columns.

/** A standard house panel today (108 half-cut cells) and how they are mounted. */
export const PANEL = {
  long: 1.722, short: 1.134, watts: 430, efficiency: 0.22, losses: 0.14,
  gap: 0.02, margin: 0.4,
  /** Panels only where the roof gets at least this share of what an ideal panel gets at the place. */
  minShare: 0.7,
};
export const PANEL_AREA = PANEL.long * PANEL.short;

/** Panel rectangle in the side's plane: lower corner (u, v), size w × h (metres). */
export type Rect = { u: number; v: number; w: number; h: number };

/** Triangle [u0, v0, u1, v1, u2, v2] in the side's plane. */
type Tri = number[];

function inTri(u: number, v: number, t: Tri) {
  const d1 = (u - t[2]) * (t[1] - t[3]) - (t[0] - t[2]) * (v - t[3]);
  const d2 = (u - t[4]) * (t[3] - t[5]) - (t[2] - t[4]) * (v - t[5]);
  const d3 = (u - t[0]) * (t[5] - t[1]) - (t[4] - t[0]) * (v - t[1]);
  const neg = d1 < -1e-9 || d2 < -1e-9 || d3 < -1e-9, pos = d1 > 1e-9 || d2 > 1e-9 || d3 > 1e-9;
  return !(neg && pos);
}

/**
 * As many panels as fit on a roof side (its triangles in plane coordinates), upright or on their side.
 * `ok` can reject a spot (hidden under another part of the roof, too little sun).
 */
export function layoutPanels(tris: Tri[], ok: (r: Rect) => boolean): Rect[] {
  if (!tris.length) return [];
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const t of tris) for (let i = 0; i < 6; i += 2) {
    minU = Math.min(minU, t[i]); maxU = Math.max(maxU, t[i]); minV = Math.min(minV, t[i + 1]); maxV = Math.max(maxV, t[i + 1]);
  }
  const inside = (u: number, v: number) => tris.some(t => inTri(u, v, t));
  const m = PANEL.margin;
  // the panel plus the margin around it must lie on this side
  const fits = (r: Rect) => {
    for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
      if (!inside(r.u - m + (r.w + 2 * m) * i / 4, r.v - m + (r.h + 2 * m) * j / 4)) return false;
    }
    return ok(r);
  };
  // one grid for the whole side, so rows line up in columns; the offset that fits the most panels wins
  let best: Rect[] = [];
  for (const [w, h] of [[PANEL.short, PANEL.long], [PANEL.long, PANEL.short]]) {
    const pu = w + PANEL.gap, pv = h + PANEL.gap;
    for (let ku = 0; ku < 8; ku++) for (let kv = 0; kv < 6; kv++) {
      const rects: Rect[] = [];
      for (let v = minV + m + (pv * kv) / 6; v + h <= maxV - m + 1e-6; v += pv)
        for (let u = minU + m + (pu * ku) / 8; u + w <= maxU - m + 1e-6; u += pu) {
          const r = { u, v, w, h };
          if (fits(r)) rects.push(r);
        }
      if (rects.length > best.length) best = rects;
    }
  }
  return best;
}
