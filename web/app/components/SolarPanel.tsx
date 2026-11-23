import { HEAT_STOPS, heat, type SolarResult } from '../lib/map/solar';
import { PANEL } from '../lib/map/panels';
import type { PanelLayout } from '../lib/map/engine';

export type SolarState =
  | { state: 'pick' }
  | { state: 'busy'; name: string; step: string; f?: number }
  | { state: 'done'; name: string; result: SolarResult; layout: PanelLayout | null }
  | { state: 'error'; name: string; error: string };

const n0 = (v: number) => Math.round(v).toLocaleString('en-US');
const rgb = (k: number) => `rgb(${heat(k).map(c => Math.round(c * 255)).join(',')})`;
const DIRS = ['North', 'North-east', 'East', 'South-east', 'South', 'South-west', 'West', 'North-west'];
const dir = (az: number) => DIRS[Math.round(az / 45) % 8];

const Sun = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
    <circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
  </svg>
);

export function SolarPanel({ s, onClose }: { s: SolarState; onClose: () => void }) {
  if (s.state === 'pick') {
    return (
      <section id="solar" className="glass pick" aria-live="polite">
        <span className="sun"><Sun /></span>
        <div>
          <b>Click a roof</b>
          <span>to see its sunlight over a year</span>
        </div>
        <button className="close" onClick={onClose} aria-label="Close sun mode" title="Close (Esc)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </section>
    );
  }
  return (
    <section id="solar" className="glass" aria-live="polite">
      <header>
        <span className="eyebrow"><Sun /> Solar potential</span>
        <button className="close" onClick={onClose} aria-label="Close sun mode" title="Close (Esc)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </header>
      <h2>{s.name}</h2>
      {s.state === 'busy' && (
        <div className="busy">
          <div className="skeleton" />
          <div className="bar"><i style={{ width: `${Math.max(4, Math.round((s.f ?? 0) * 100))}%` }} /></div>
          <span className="step">{s.step}…</span>
        </div>
      )}
      {s.state === 'error' && (
        <div className="error">
          <p>{s.error}.</p>
          <span>Try another roof.</span>
        </div>
      )}
      {s.state === 'done' && <Result r={s.result} layout={s.layout} />}
    </section>
  );
}

function Result({ r, layout }: { r: SolarResult; layout: PanelLayout | null }) {
  const p = layout ?? { panels: 0, kwp: 0, kwh: 0 };
  const sides = r.facets.filter(f => f.cells > 0 && f.area >= 3).sort((a, b) => b.kwhM2 - a.kwhM2);
  const best = sides[0];
  const quality = best ? Math.min(1, best.kwhM2 / r.ideal) : 0;
  return (
    <>
      <div className="hero">
        {p.kwh > 0
          ? <><b>{n0(Math.round(p.kwh / 100) * 100)}</b><span>kWh a year</span></>
          : <><b className="small">Little sun</b></>}
      </div>
      <p className="lede">
        {p.kwh > 0
          ? <>from <b>{p.panels} panels</b> · {p.kwp.toFixed(1)} kWp · best side gets {Math.round(quality * 100)}% of an ideal roof here</>
          : <>No part of the roof with room for a panel gets {Math.round(PANEL.minShare * 100)}% of the sun an ideal panel gets here.</>}
      </p>

      <ul className="sides">
        {sides.slice(0, 5).map((f, i) => (
          <li key={i}>
            <div className="row">
              <span className="name"><i style={{ background: rgb(f.kwhM2) }} />{f.tilt < 6 ? 'Flat' : dir(f.azimuth)}</span>
              <span className="meta">{f.tilt >= 6 && `${Math.round(f.tilt)}° · `}{n0(f.area)} m²</span>
              <span className="val">{n0(f.kwhM2)}</span>
            </div>
            <div className="track"><i style={{ width: `${Math.min(100, (f.kwhM2 / r.ideal) * 100)}%`, background: rgb(f.kwhM2) }} /></div>
          </li>
        ))}
      </ul>

      <div className="facts">
        <span><b>{n0(best?.sunHours ?? 0)}</b> sun hours a year</span>
        <span><b>{Math.round((best?.shade ?? 0) * 100)}%</b> lost to shade</span>
      </div>

      <div className="legend">
        <div className="ramp" style={{ background: `linear-gradient(90deg, ${HEAT_STOPS.map(rgb).join(',')})` }} />
        <div className="ticks"><span>{HEAT_STOPS[0]}</span><span>kWh/m² a year</span><span>{HEAT_STOPS[HEAT_STOPS.length - 1]}+</span></div>
      </div>

      <details>
        <summary>How this is calculated</summary>
        <p>
          The roof, and every house and tree around it, comes from Lantmäteriet's laser scan. The sun is followed
          hour by hour through the year, with shadows from the surroundings and hills up to 20 km away. Sunlight and
          clouds come from SMHI STRÅNG for {r.years[0]}–{r.years[1]} ({n0(r.placeSunHours)} sun hours a year here).
          Panels are standard {PANEL.long.toFixed(2)} × {PANEL.short.toFixed(2)} m modules of {PANEL.watts} W
          ({Math.round(PANEL.efficiency * 100)}% efficient, {Math.round(PANEL.losses * 100)}% system losses), {PANEL.margin} m from the roof edges,
          only where the roof gets at least {Math.round(PANEL.minShare * 100)}% of what an ideal panel gets here ({n0(r.ideal)} kWh/m² a year).
          An estimate, not a quote.
        </p>
      </details>
    </>
  );
}
