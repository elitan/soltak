// Swedish electricity price areas (SE1–SE4), historical Nord Pool hourly/monthly spot profiles,
// panel tiers, and homeowner/installer solar ROI & capture-price calculations.

export type PriceZone = 'SE1' | 'SE2' | 'SE3' | 'SE4';

export const ZONES: { v: PriceZone; label: string; region: string }[] = [
  { v: 'SE1', label: 'SE1', region: 'Luleå / Norr' },
  { v: 'SE2', label: 'SE2', region: 'Sundsvall / Mellannorr' },
  { v: 'SE3', label: 'SE3', region: 'Stockholm / Mellansverige' },
  { v: 'SE4', label: 'SE4', region: 'Malmö / Sydsverige' },
];

export const MONTHS_SV = ['Jan', 'Feb', 'Mar', 'Apr', 'Maj', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dec'] as const;

/** Approximate Swedish elområde from WGS84 latitude. */
export function zoneFromLat(lat: number): PriceZone {
  if (lat < 57.15) return 'SE4';
  if (lat < 60.65) return 'SE3';
  if (lat < 64.15) return 'SE2';
  return 'SE1';
}

/**
 * Historical average monthly spot prices (öre/kWh, excl. VAT) for SE1–SE4,
 * calibrated to Nord Pool Sweden 2023–2025 averages.
 */
export const MONTHLY_SPOT_ORE: Record<PriceZone, readonly number[]> = {
  SE1: [58, 49, 44, 38, 28, 26, 22, 24, 30, 36, 46, 54],
  SE2: [59, 50, 45, 39, 29, 27, 23, 25, 31, 37, 48, 56],
  SE3: [82, 68, 62, 54, 42, 41, 36, 44, 52, 58, 76, 86],
  SE4: [96, 82, 76, 66, 56, 55, 49, 62, 72, 78, 94, 102],
};

/**
 * Diurnal (00–23 local time) spot price multipliers in Sweden:
 * - Warm half-year (Apr–Sep): clear midday solar dip (11–15) and morning/evening peaks (07–09, 18–21).
 * - Cold half-year (Oct–Mar): high daytime/evening demand, flat midday, low night.
 */
const DIURNAL_WARM: readonly number[] = [
  0.76, 0.72, 0.70, 0.70, 0.74, 0.84, 1.04, 1.24,
  1.26, 1.12, 0.94, 0.78, 0.70, 0.68, 0.72, 0.82,
  0.98, 1.18, 1.38, 1.46, 1.40, 1.22, 1.02, 0.86,
];

const DIURNAL_COLD: readonly number[] = [
  0.72, 0.68, 0.66, 0.66, 0.70, 0.82, 1.02, 1.22,
  1.28, 1.22, 1.16, 1.12, 1.08, 1.06, 1.08, 1.16,
  1.28, 1.36, 1.34, 1.22, 1.08, 0.96, 0.86, 0.78,
];

/** Historical spot price (öre/kWh, excl. VAT) for a given zone, month (0–11) and local hour (0–23). */
export function spotPriceOre(zone: PriceZone, month: number, localHour: number): number {
  const m = ((month % 12) + 12) % 12;
  const h = ((Math.floor(localHour) % 24) + 24) % 24;
  const base = MONTHLY_SPOT_ORE[zone][m];
  const warm = m >= 3 && m <= 8;
  const mult = warm ? DIURNAL_WARM[h] : DIURNAL_COLD[h];
  // SE3/SE4 have stronger intraday volatility than hydro-heavy SE1/SE2
  const swing = zone === 'SE4' ? 1.15 : zone === 'SE3' ? 1.0 : 0.65;
  return Math.max(5, base * (1 + (mult - 1) * swing));
}

/** Annual unweighted mean spot price (öre/kWh, excl. VAT) for a zone. */
export function meanSpotOre(zone: PriceZone): number {
  const arr = MONTHLY_SPOT_ORE[zone];
  return arr.reduce((s, v) => s + v, 0) / arr.length;
}

export type PanelTierId = 'standard' | 'allblack' | 'premium';

export type PanelTier = {
  id: PanelTierId;
  name: string;
  watts: number;
  efficiency: number;
  /** Installed turnkey cost per kWp before Grön Teknik (SEK). */
  sekPerKwp: number;
  note: string;
};

/**
 * Turnkey prices are estimates set against Swedish price guides for 2026 (a 10 kW system is usually quoted
 * at 120 000–200 000 kr, about 150 000 kr): 5 kW ≈ 92 500 kr, 10 kW ≈ 150 000 kr, 15 kW ≈ 207 500 kr for the
 * standard panel. Not from real quotes.
 */
const SOLAR_BASE_SEK = 35000;      // fast del: växelriktare, ställning, el, projektering

export const PANEL_TIERS: readonly PanelTier[] = [
  { id: 'standard', name: 'Standard 430 W', watts: 430, efficiency: 0.220, sekPerKwp: 11500, note: 'Prisvärd standardmodul' },
  { id: 'allblack', name: 'Helsvart 440 W', watts: 440, efficiency: 0.225, sekPerKwp: 12500, note: 'Snygg helsvart design' },
  { id: 'premium', name: 'Högeffekt 460 W', watts: 460, efficiency: 0.236, sekPerKwp: 14000, note: 'Maximal effekt per m²' },
];

export type EconomicsInput = {
  zone: PriceZone;
  tier: PanelTier;
  panels: number;
  /** Total annual production (kWh/yr) for the currently active panels. */
  annualKwh: number;
  /** Monthly production (12 values, kWh) for the currently active panels. */
  monthlyKwh: number[];
  /** Hourly-weighted spot price (öre/kWh, excl. VAT) captured by this roof's active panels. */
  captureSpotOre: number;
  /** Monthly capture spot prices (12 values, öre/kWh, excl. VAT). */
  monthlyCaptureOre: number[];
  /** Household annual electricity consumption (kWh/yr). */
  consumptionKwh: number;
  /** Home battery size in kWh (0: none). */
  batteryKwh: number;
};

export type EconomicsResult = {
  kwp: number;
  /** Turnkey cost before Grön Teknik (SEK). */
  grossCostSek: number;
  /** Net cost after Swedish Grön Teknik deduction (15% solar, 50% battery). */
  netCostSek: number;
  gronTeknikSek: number;
  /** Share of produced electricity consumed directly in the home (0..1). */
  selfConsumption: number;
  selfKwh: number;
  exportKwh: number;
  /** Avoided electricity cost for self-consumed kWh (SEK/yr). */
  selfSavingsSek: number;
  /** Revenue from exported surplus (SEK/yr). */
  exportRevenueSek: number;
  /** Total first-year value (SEK/yr). */
  annualValueSek: number;
  /** Monthly value (12 values, SEK). */
  monthlyValueSek: number[];
  /** Simple payback in years (netCost / annualValue). */
  paybackYears: number;
  /** Estimated 25-year net profit (SEK, accounting for 0.4%/yr degradation & inverter replacement). */
  profit25ySek: number;
  /** Capture price vs. zone average spot price (ratio, e.g. 0.84 = 84%). */
  captureRatio: number;
  zoneAvgSpotOre: number;
  captureSpotOre: number;
  /** Estimated annual CO2 reduction (kg/yr, Nordic/EU marginal mix ~100 g/kWh). */
  co2KgPerYear: number;
};

// Swedish grid & tax constants (kr/kWh)
const VAT = 1.25;
const GRID_TRANSFER_KR = 0.34;     // rörlig elöverföring inkl. moms
const ENERGY_TAX_KR = 0.54;        // energiskatt inkl. moms
const GRID_BENEFIT_KR = 0.07;      // nätnytta ersättning vid försäljning
const GRON_TEKNIK_SOLAR = 0.15;    // 15% skattereduktion för solceller (fr.o.m. juli 2025)
const GRON_TEKNIK_BATTERY = 0.50;  // 50% skattereduktion för batteri
// hemmabatteri inkl. installation: 10 kWh ≈ 100 000 kr (prisguider 2026: 70 000–170 000 kr); större blir billigare per kWh
const BATTERY_BASE_SEK = 40000;
const BATTERY_SEK_PER_KWH = 6000;

/** Home battery sizes to choose from (kWh; 0: none). */
export const BATTERY_SIZES = [0, 5, 10, 15, 20] as const;

/** Installed price of a home battery before the tax deduction (SEK). An estimate, not from real quotes. */
export const batteryCostSek = (kwh: number) => (kwh > 0 ? BATTERY_BASE_SEK + kwh * BATTERY_SEK_PER_KWH : 0);

/** Compute Swedish homeowner & installer economics from hourly-weighted solar production. */
export function computeEconomics(inp: EconomicsInput): EconomicsResult {
  const kwp = (inp.panels * inp.tier.watts) / 1000;
  const zoneAvgSpotOre = meanSpotOre(inp.zone);
  const captureSpotOre = inp.captureSpotOre > 0 ? inp.captureSpotOre : zoneAvgSpotOre;
  const captureRatio = zoneAvgSpotOre > 0 ? captureSpotOre / zoneAvgSpotOre : 1;

  if (inp.panels <= 0 || inp.annualKwh <= 0) {
    return {
      kwp: 0, grossCostSek: 0, netCostSek: 0, gronTeknikSek: 0,
      selfConsumption: 0, selfKwh: 0, exportKwh: 0,
      selfSavingsSek: 0, exportRevenueSek: 0, annualValueSek: 0,
      monthlyValueSek: new Array(12).fill(0),
      paybackYears: 0, profit25ySek: 0,
      captureRatio, zoneAvgSpotOre, captureSpotOre, co2KgPerYear: 0,
    };
  }

  // Fixed installation base + per-kWp turnkey cost (smaller systems cost more per kWp)
  const solarGross = SOLAR_BASE_SEK + kwp * inp.tier.sekPerKwp;
  const batteryGross = batteryCostSek(inp.batteryKwh);
  const grossCostSek = solarGross + batteryGross;
  // Grön Teknik applies to 97% of turnkey invoice (Schablonregel Skatteverket)
  const gronTeknikSek = Math.min(
    50000,
    solarGross * 0.97 * GRON_TEKNIK_SOLAR + batteryGross * 0.97 * GRON_TEKNIK_BATTERY,
  );
  const netCostSek = grossCostSek - gronTeknikSek;

  // Realistic Swedish self-consumption ratio based on production/consumption ratio
  const ratio = inp.annualKwh / Math.max(2000, inp.consumptionKwh);
  // Base curve: ~50% at ratio=0.4, ~33% at ratio=0.8, ~24% at ratio=1.2
  let selfConsumption = Math.min(0.75, Math.max(0.14, 0.62 / (1 + 0.95 * ratio)));
  if (inp.batteryKwh > 0) {
    // a 10 kWh battery typically lifts self-consumption by about 25 percentage points; each extra kWh
    // adds less (5 kWh ≈ +16, 15 ≈ +30, 20 ≈ +33), capped at 85 %
    selfConsumption = Math.min(0.85, selfConsumption + 0.38 * (1 - Math.exp(-inp.batteryKwh / 9.4)));
  }

  // Monthly breakdown (winter months have higher self-consumption, summer months lower)
  const monthlyValueSek: number[] = [];
  let selfKwh = 0, exportKwh = 0, selfSavingsSek = 0, exportRevenueSek = 0;

  // Weight self-consumption slightly higher in low-production months
  const rawMonthlySelf = inp.monthlyKwh.map((kwh, m) => {
    const seasonalDemand = (m <= 2 || m >= 9) ? 1.35 : 0.72;
    const monthCons = (inp.consumptionKwh / 12) * seasonalDemand;
    const sc = Math.min(0.95, Math.max(0.12, selfConsumption * Math.min(1.8, (monthCons / Math.max(1, kwh)) ** 0.35)));
    return kwh * sc;
  });
  const rawSelfSum = rawMonthlySelf.reduce((a, b) => a + b, 0);
  const scale = rawSelfSum > 0 ? (inp.annualKwh * selfConsumption) / rawSelfSum : 1;

  for (let m = 0; m < 12; m++) {
    const kwh = inp.monthlyKwh[m] ?? 0;
    const sKwh = Math.min(kwh, rawMonthlySelf[m] * scale);
    const eKwh = Math.max(0, kwh - sKwh);
    const spotKr = (inp.monthlyCaptureOre[m] ?? captureSpotOre) / 100;
    // Battery also shifts ~35% of stored energy into peak evening hours (+20% spot value)
    const selfPriceKr = spotKr * (1 + 0.12 * Math.min(1, inp.batteryKwh / 10)) * VAT + GRID_TRANSFER_KR + ENERGY_TAX_KR;
    const exportPriceKr = spotKr + GRID_BENEFIT_KR;
    const sVal = sKwh * selfPriceKr;
    const eVal = eKwh * exportPriceKr;
    selfKwh += sKwh;
    exportKwh += eKwh;
    selfSavingsSek += sVal;
    exportRevenueSek += eVal;
    monthlyValueSek.push(sVal + eVal);
  }

  const annualValueSek = selfSavingsSek + exportRevenueSek;
  const paybackYears = annualValueSek > 0 ? netCostSek / annualValueSek : 0;

  // 25-year net profit: 0.4%/yr panel degradation, one inverter replacement (~18 000 kr) at year 13
  let cum25 = 0;
  for (let y = 0; y < 25; y++) cum25 += annualValueSek * Math.pow(0.996, y);
  const inverterCost = 14000 + kwp * 450;
  const profit25ySek = cum25 - netCostSek - inverterCost;

  return {
    kwp,
    grossCostSek: Math.round(grossCostSek),
    netCostSek: Math.round(netCostSek),
    gronTeknikSek: Math.round(gronTeknikSek),
    selfConsumption,
    selfKwh: Math.round(selfKwh),
    exportKwh: Math.round(exportKwh),
    selfSavingsSek: Math.round(selfSavingsSek),
    exportRevenueSek: Math.round(exportRevenueSek),
    annualValueSek: Math.round(annualValueSek),
    monthlyValueSek: monthlyValueSek.map(v => Math.round(v)),
    paybackYears,
    profit25ySek: Math.round(profit25ySek),
    captureRatio,
    zoneAvgSpotOre,
    captureSpotOre,
    co2KgPerYear: Math.round(inp.annualKwh * 0.10),
  };
}
