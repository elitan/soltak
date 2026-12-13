// What is remembered: a saved analysis behind a link (/rapport/<id>, stored on the server), the place in
// the URL hash, and the visitor's own settings in the browser.

import { BATTERY_SIZES, PANEL_TIERS, ZONES, type PanelTierId, type PriceZone } from './map/prices';
import type { Settings } from './map/estimate';

/** A searched place. Without coordinates it is looked up by its text. */
export type Place = { label: string; lat?: number; lon?: number };

/** Key numbers of an analysis when it was saved, shown while it is being worked out again. */
export type ReportSummary = { panels: number; kwp: number; annualKwh: number; annualValueSek: number; paybackYears: number };

/** The `config` of a saved report. */
export type ReportConfig = Settings & {
  v: 1;
  /** A point inside the analysed building, WGS84. */
  building: [lat: number, lon: number];
  /** Panel ids switched off. */
  disabled: number[];
  summary: ReportSummary;
};

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A stored config, or null if it is not one this version understands. */
export function parseConfig(v: unknown): ReportConfig | null {
  const c = v as Partial<ReportConfig> | null;
  if (!c || typeof c !== 'object' || c.v !== 1) return null;
  if (!Array.isArray(c.building) || !c.building.every(isNum) || c.building.length !== 2) return null;
  if (!Array.isArray(c.disabled) || !c.disabled.every(isNum)) return null;
  const settings = parseSettings(c);
  const s = c.summary;
  if (!settings || !s || ![s.panels, s.kwp, s.annualKwh, s.annualValueSek, s.paybackYears].every(isNum)) return null;
  return { v: 1, building: c.building, disabled: c.disabled, summary: s, ...settings };
}

/** Settings as stored. Older ones have `battery: true` for the 10 kWh battery that was the only choice then. */
function parseSettings(c: (Partial<Settings> & { battery?: boolean }) | null): Settings | null {
  if (!c || !ZONES.some(z => z.v === c.zone) || !PANEL_TIERS.some(t => t.id === c.tierId)) return null;
  const batteryKwh = c.batteryKwh ?? (c.battery === true ? 10 : 0);
  if (!isNum(c.consumptionKwh) || !BATTERY_SIZES.some(k => k === batteryKwh)) return null;
  return { zone: c.zone as PriceZone, tierId: c.tierId as PanelTierId, consumptionKwh: c.consumptionKwh, batteryKwh };
}

// ---------- the place in the URL hash: "#Storgatan 1, Lund@55.7047,13.1910" ----------

export function placeToHash(p: Place) {
  const at = p.lat !== undefined && p.lon !== undefined ? `@${p.lat.toFixed(5)},${p.lon.toFixed(5)}` : '';
  return '#' + encodeURIComponent(p.label) + at;
}

export function placeFromHash(hash: string): Place | null {
  let raw = hash.replace(/^#/, '');
  try { raw = decodeURIComponent(raw); } catch { /* a stray %: use it as typed */ }
  const m = raw.match(/^(.*)@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
  if (m && m[1].trim()) return { label: m[1].trim(), lat: +m[2], lon: +m[3] };
  return raw.trim() ? { label: raw.trim() } : null;
}

// ---------- remembered in this browser ----------

const PREFS = 'soltak.prefs', LAST = 'soltak.last';

function read<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null; } catch { return null; }
}
function write(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode: nothing is remembered */ }
}

/** The household settings chosen last time (the price zone follows the address instead). */
export function loadPrefs(): Omit<Settings, 'zone'> {
  const p = read<Partial<Settings>>(PREFS), ok = parseSettings({ zone: 'SE3', ...p });
  return ok ? { tierId: ok.tierId, consumptionKwh: ok.consumptionKwh, batteryKwh: ok.batteryKwh } : { tierId: 'standard', consumptionKwh: 15000, batteryKwh: 0 };
}
export function savePrefs(s: Settings) { write(PREFS, { tierId: s.tierId, consumptionKwh: s.consumptionKwh, batteryKwh: s.batteryKwh }); }

export function loadLastPlace(): Place | null {
  const p = read<Place>(LAST);
  return p && typeof p.label === 'string' && p.label ? p : null;
}
export function saveLastPlace(p: Place) { write(LAST, p); }
