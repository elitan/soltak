// What a chosen set of panels on a roof gives: production, value and payback. One calculation, shared by
// the result panel, the labels on the roof, the presets and the saved report.

import type { PanelLayout } from './engine';
import { PANEL, PANEL_AREA } from './panels';
import { PANEL_TIERS, computeEconomics, meanSpotOre, type EconomicsResult, type PanelTierId, type PriceZone } from './prices';

export type Settings = { zone: PriceZone; tierId: PanelTierId; consumptionKwh: number; /** Home battery, kWh (0: none). */ batteryKwh: number };

export type Estimate = {
  activePanels: number;
  annualKwh: number;
  monthlyKwh: number[];
  /** Panels switched on and their yearly kWh, per roof side id. */
  perSide: Map<number, { panels: number; kwh: number }>;
  econ: EconomicsResult;
  /** Payback in years if the electricity is worth 15 % more or less than estimated; null without panels. */
  paybackRange: [number, number] | null;
};

/** How far the yearly value can reasonably be off: electricity prices and weather vary between years. */
const VALUE_SPREAD = 0.15;

export function estimate(layout: PanelLayout | null, disabled: ReadonlySet<number>, s: Settings): Estimate {
  const tier = PANEL_TIERS.find(t => t.id === s.tierId) ?? PANEL_TIERS[0];
  const monthlyKwh = new Array<number>(12).fill(0), monthlySpot = new Array<number>(12).fill(0);
  const perSide = new Map<number, { panels: number; kwh: number }>();
  let activePanels = 0, annualKwh = 0, spotSum = 0;
  for (const sd of layout?.sides ?? []) {
    const mSum = sd.monthlyKwhM2.reduce((a, b) => a + b, 0), cap = sd.captureOre[s.zone] ?? meanSpotOre(s.zone);
    const side = { panels: 0, kwh: 0 };
    for (const p of sd.panels) {
      if (disabled.has(p.id)) continue;
      const kwh = p.irradiance * PANEL_AREA * tier.efficiency * (1 - PANEL.losses);
      side.panels++; side.kwh += kwh;
      spotSum += kwh * cap;
      for (let m = 0; m < 12; m++) {
        const mk = kwh * (mSum > 0 ? sd.monthlyKwhM2[m] / mSum : 1 / 12);
        monthlyKwh[m] += mk;
        monthlySpot[m] += mk * (sd.monthlyCaptureOre[s.zone]?.[m] ?? cap);
      }
    }
    activePanels += side.panels; annualKwh += side.kwh;
    perSide.set(sd.id, side);
  }
  const captureSpotOre = annualKwh > 0 ? spotSum / annualKwh : meanSpotOre(s.zone);
  const econ = computeEconomics({
    zone: s.zone, tier, panels: activePanels, annualKwh, monthlyKwh, captureSpotOre,
    monthlyCaptureOre: monthlyKwh.map((mk, m) => (mk > 0 ? monthlySpot[m] / mk : captureSpotOre)),
    consumptionKwh: s.consumptionKwh, batteryKwh: s.batteryKwh,
  });
  const paybackRange: Estimate['paybackRange'] = econ.annualValueSek > 0
    ? [econ.netCostSek / (econ.annualValueSek * (1 + VALUE_SPREAD)), econ.netCostSek / (econ.annualValueSek * (1 - VALUE_SPREAD))]
    : null;
  return { activePanels, annualKwh, monthlyKwh, perSide, econ, paybackRange };
}

// ---------- ready-made layouts ----------

export type PresetId = 'recommended' | 'max' | 'economy' | 'best-side';
export const PRESETS: { id: PresetId; label: string; hint: string }[] = [
  { id: 'recommended', label: 'Rekommenderad', hint: 'Alla platser med bra sol och utan hinder' },
  { id: 'economy', label: 'Bäst ekonomi', hint: 'Bara de paneler som ger högst vinst på 25 år' },
  { id: 'max', label: 'Max produktion', hint: 'Alla platser som får plats, även de med skugga' },
  { id: 'best-side', label: 'Bästa sidan', hint: 'Bara takets soligaste sida' },
];

/** The panels a preset switches off. */
export function presetDisabled(layout: PanelLayout, id: PresetId, s: Settings): Set<number> {
  const all = layout.panels;
  if (id === 'max') return new Set(all.filter(p => p.blocked === 'obstacle').map(p => p.id));
  if (id === 'best-side') {
    const best = layout.sides.find(sd => sd.panels.some(p => !p.blocked));
    return new Set(all.filter(p => p.blocked || p.sideId !== best?.id).map(p => p.id));
  }
  if (id === 'economy') {
    // sunniest panels first; keep adding while the 25-year profit grows
    const good = all.filter(p => !p.blocked).sort((a, b) => b.irradiance - a.irradiance);
    const off = new Set(all.map(p => p.id));
    let best = new Set(off), bestProfit = -Infinity;
    for (const p of good) {
      off.delete(p.id);
      const profit = estimate(layout, off, s).econ.profit25ySek;
      if (profit > bestProfit) { bestProfit = profit; best = new Set(off); }
    }
    return best;
  }
  return new Set(layout.defaultDisabled);
}

export const sameSet = (a: ReadonlySet<number>, b: ReadonlySet<number>) => a.size === b.size && [...a].every(v => b.has(v));

// ---------- the short answer ----------

export type Verdict = { level: 'great' | 'good' | 'ok' | 'poor'; title: string; text: string };

/** How good the roof is for solar panels: its best side against an ideally placed panel at the same place. */
export function verdict(layout: PanelLayout | null, ideal: number): Verdict {
  const best = layout?.sides.find(sd => sd.panels.length > 0);
  if (!best) return { level: 'poor', title: 'Svårt tak för solceller', text: 'Ingen taksida får tillräckligt med sol för att paneler ska löna sig.' };
  const q = best.kwhM2 / ideal, pct = Math.round(Math.min(1, q) * 100);
  const shade = best.shade > 0.12 ? ` Träd eller grannhus skuggar bort ungefär ${Math.round(best.shade * 100)} % av solen.` : '';
  if (q >= 0.9) return { level: 'great', title: 'Utmärkt solläge', text: `Bästa taksidan får ${pct} % av vad en perfekt placerad panel får här.${shade}` };
  if (q >= 0.8) return { level: 'good', title: 'Bra solläge', text: `Bästa taksidan får ${pct} % av vad en perfekt placerad panel får här.${shade}` };
  if (q >= 0.68) return { level: 'ok', title: 'Okej solläge', text: `Bästa taksidan får ${pct} % av vad en perfekt placerad panel får här.${shade}` };
  return { level: 'poor', title: 'Svagt solläge', text: `Bästa taksidan får bara ${pct} % av vad en perfekt placerad panel får här.${shade}` };
}
