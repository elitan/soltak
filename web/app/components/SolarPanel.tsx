import { useMemo, useState } from 'react';
import { HEAT_STOPS, heat, type SolarResult } from '../lib/map/solar';
import { PANEL, PANEL_AREA } from '../lib/map/panels';
import { clock } from '../lib/map/sun';
import type { PanelLayout, RoofSideLayout } from '../lib/map/engine';
import {
  MONTHS_SV,
  PANEL_TIERS,
  ZONES,
  computeEconomics,
  meanSpotOre,
  type PanelTierId,
  type PriceZone,
} from '../lib/map/prices';
import { Segmented } from './Segmented';

export type SolarState =
  | { state: 'pick'; ready: boolean }
  | { state: 'busy'; name: string; step: string; f?: number }
  | { state: 'done'; name: string; result: SolarResult; layout: PanelLayout | null }
  | { state: 'error'; name: string; error: string };

type Tab = 'overview' | 'economy' | 'sides';

const n0 = (v: number) => Math.round(v).toLocaleString('sv-SE');
const n1 = (v: number) => v.toLocaleString('sv-SE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const rgb = (k: number) => `rgb(${heat(k).map(c => Math.round(c * 255)).join(',')})`;
const DIRS = ['Norr', 'Nordost', 'Öst', 'Sydost', 'Syd', 'Sydväst', 'Väst', 'Nordväst'];
const dir = (az: number) => DIRS[Math.round(az / 45) % 8];

const SunIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
    <circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
  </svg>
);

type Props = {
  s: SolarState;
  zone: PriceZone;
  onZone: (z: PriceZone) => void;
  tierId: PanelTierId;
  onTier: (id: PanelTierId) => void;
  consumptionKwh: number;
  onConsumption: (v: number) => void;
  battery: boolean;
  onBattery: (on: boolean) => void;
  sunHour: number;
  onSunHour: (h: number) => void;
  disabledPanels: Set<number>;
  onToggleSide: (side: RoofSideLayout) => void;
  onResetPanels: () => void;
  onClear: () => void;
};

export function SolarPanel(props: Props) {
  const { s, onClear } = props;

  if (s.state === 'pick') {
    return (
      <section id="solar" className="glass pick" aria-live="polite">
        <span className="sun"><SunIcon /></span>
        <div>
          <b>{s.ready ? 'Klicka på ett tak' : 'Laddar laserdata…'}</b>
          <span>{s.ready ? 'för att analysera sol, paneler & ekonomi' : 'Hämtar 1 m laserdata från Lantmäteriet'}</span>
        </div>
      </section>
    );
  }

  return (
    <section id="solar" className="glass" aria-live="polite">
      <header>
        <span className="eyebrow"><SunIcon /> Solanalys</span>
        <div className="head-actions">
          {s.state === 'done' && (
            <button className="icon-sm" onClick={() => window.print()} aria-label="Skriv ut eller spara som PDF" title="Skriv ut / PDF">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M6 9V2h12v7" /><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" /><rect x="6" y="14" width="12" height="8" />
              </svg>
            </button>
          )}
          <button className="close" onClick={onClear} aria-label="Välj annat tak" title="Välj annat tak (Esc)">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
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
          <span>Klicka på ett annat tak i kartan.</span>
        </div>
      )}

      {s.state === 'done' && <Result {...props} r={s.result} layout={s.layout} />}
    </section>
  );
}

function Result({
  r, layout, zone, onZone, tierId, onTier, consumptionKwh, onConsumption, battery, onBattery,
  sunHour, onSunHour, disabledPanels, onToggleSide, onResetPanels,
}: Props & { r: SolarResult; layout: PanelLayout | null }) {
  const [tab, setTab] = useState<Tab>('overview');
  const [hoverMonth, setHoverMonth] = useState<number | null>(null);
  const tier = PANEL_TIERS.find(t => t.id === tierId) ?? PANEL_TIERS[0];

  const calc = useMemo(() => {
    const sides = layout?.sides ?? [];
    const monthlyKwh = new Array<number>(12).fill(0);
    const monthlySpotSum = new Array<number>(12).fill(0);
    let activePanels = 0;
    let annualKwh = 0;
    let totalSpotSum = 0;

    for (const sd of sides) {
      const mSum = sd.monthlyKwhM2.reduce((a, b) => a + b, 0);
      for (const p of sd.panels) {
        if (disabledPanels.has(p.id)) continue;
        activePanels++;
        const pKwh = p.irradiance * PANEL_AREA * tier.efficiency * (1 - PANEL.losses);
        annualKwh += pKwh;
        const cap = sd.captureOre[zone] ?? meanSpotOre(zone);
        totalSpotSum += pKwh * cap;
        for (let m = 0; m < 12; m++) {
          const share = mSum > 0 ? sd.monthlyKwhM2[m] / mSum : 1 / 12;
          const mk = pKwh * share;
          monthlyKwh[m] += mk;
          monthlySpotSum[m] += mk * (sd.monthlyCaptureOre[zone]?.[m] ?? cap);
        }
      }
    }

    const captureSpotOre = annualKwh > 0 ? totalSpotSum / annualKwh : meanSpotOre(zone);
    const monthlyCaptureOre = monthlyKwh.map((mk, m) => (mk > 0 ? monthlySpotSum[m] / mk : captureSpotOre));

    const econ = computeEconomics({
      zone, tier, panels: activePanels, annualKwh, monthlyKwh,
      captureSpotOre, monthlyCaptureOre, consumptionKwh, battery,
    });

    return { sides, activePanels, annualKwh, monthlyKwh, econ };
  }, [layout, disabledPanels, tier, zone, consumptionKwh, battery]);

  const { sides, activePanels, annualKwh, monthlyKwh, econ } = calc;
  const best = sides[0];
  const quality = best ? Math.min(1, best.kwhM2 / r.ideal) : 0;
  const maxMonth = Math.max(1, ...monthlyKwh);
  const activeMonth = hoverMonth ?? monthlyKwh.indexOf(Math.max(...monthlyKwh));

  return (
    <>
      <div className="kpi-grid">
        <div className="kpi">
          <span className="kpi-label">Årsproduktion</span>
          <div className="kpi-val">
            {annualKwh > 0 ? <><b>{n0(Math.round(annualKwh / 50) * 50)}</b><small>kWh/år</small></> : <b className="muted-val">0</b>}
          </div>
          <span className="kpi-sub">{activePanels} paneler · {n1(econ.kwp)} kWp</span>
        </div>
        <div className="kpi accent">
          <span className="kpi-label">Beräknat värde ({zone})</span>
          <div className="kpi-val">
            {econ.annualValueSek > 0 ? <><b>{n0(Math.round(econ.annualValueSek / 100) * 100)}</b><small>kr/år</small></> : <b className="muted-val">0 kr</b>}
          </div>
          <span className="kpi-sub">
            {econ.paybackYears > 0 ? `Återbetalning ~${n1(econ.paybackYears)} år` : 'Välj minst en panel'}
          </span>
        </div>
      </div>

      <div className="solar-tabs">
        <Segmented
          options={[
            { v: 'overview' as Tab, label: 'Översikt' },
            { v: 'economy' as Tab, label: 'Ekonomi & Elpris' },
            { v: 'sides' as Tab, label: `Taksidor (${sides.length})` },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>

      {tab === 'overview' && (
        <div className="tab-body">
          {annualKwh > 0 ? (
            <>
              <div className="chart-head">
                <span>Månadsproduktion</span>
                <span className="chart-focus">
                  <b>{MONTHS_SV[activeMonth]}:</b> {n0(monthlyKwh[activeMonth])} kWh · ~{n0(econ.monthlyValueSek[activeMonth])} kr
                </span>
              </div>
              <div className="month-chart" role="img" aria-label="Månadsproduktion januari till december">
                {monthlyKwh.map((kwh, m) => (
                  <div
                    key={m}
                    className={'bar-col' + (activeMonth === m ? ' on' : '')}
                    onMouseEnter={() => setHoverMonth(m)}
                    onMouseLeave={() => setHoverMonth(null)}
                  >
                    <div className="bar-wrap">
                      <div className="bar-fill" style={{ height: `${Math.max(4, (kwh / maxMonth) * 100)}%` }} />
                    </div>
                    <span>{MONTHS_SV[m].slice(0, 1)}</span>
                  </div>
                ))}
              </div>

              <div className="price-insight">
                <div className="pi-row">
                  <span>Fångat spotpris ({zone})</span>
                  <b>{n0(econ.captureSpotOre)} öre/kWh</b>
                </div>
                <div className="pi-sub">
                  {Math.round(econ.captureRatio * 100)}% av årsmedel ({n0(econ.zoneAvgSpotOre)} öre).{' '}
                  {econ.captureRatio >= 0.90
                    ? 'Bra spridning mot morgon- och kvällstimmar med högre elpris.'
                    : 'Mycket produktion mitt på dagen då elpriset ofta är lägre.'}
                </div>
              </div>
            </>
          ) : (
            <p className="lede">
              Inga aktiva paneler valda — slå på en taksida eller klicka på panelplatser på taket.
            </p>
          )}

          <div className="facts">
            <span><b>{n0(best?.sunHours ?? 0)}</b> soltimmar/år</span>
            <span><b>{Math.round((best?.shade ?? 0) * 100)}%</b> skugga</span>
            <span><b>{n0(econ.co2KgPerYear)}</b> kg CO₂/år</span>
          </div>

          <div className="legend">
            <div className="ramp" style={{ background: `linear-gradient(90deg, ${HEAT_STOPS.map(rgb).join(',')})` }} />
            <div className="ticks"><span>{HEAT_STOPS[0]}</span><span>kWh/m² per år (bästa sida {Math.round(quality * 100)}%)</span><span>{HEAT_STOPS[HEAT_STOPS.length - 1]}+</span></div>
          </div>

          <div className="shadow-check">
            <div className="field-row">
              <label htmlFor="sun-hour">Skuggkoll på taket (sommardag)</label>
              <b>kl {clock(sunHour)}</b>
            </div>
            <input
              id="sun-hour"
              type="range"
              className="slider"
              min={5}
              max={21}
              step={0.25}
              value={sunHour}
              onChange={e => onSunHour(Number(e.target.value))}
            />
          </div>

          <p className="tip-line">
            Tips: Klicka på enskilda paneler på 3D-taket för att lägga till eller ta bort.
            {(layout?.blockedCount ?? 0) > 0 && ` Rödmarkerade rutor (${layout!.blockedCount} st) har skugga eller takhinder i laserdatan men går att klicka på manuellt.`}
          </p>
        </div>
      )}

      {tab === 'economy' && (
        <div className="tab-body">
          <div className="field">
            <label>Elområde (historiska timpriser)</label>
            <Segmented options={ZONES.map(z => ({ v: z.v, label: z.label }))} value={zone} onChange={onZone} />
          </div>

          <div className="field">
            <label>Panelpaket</label>
            <div className="tier-list">
              {PANEL_TIERS.map(t => (
                <button
                  key={t.id}
                  type="button"
                  className={'tier-btn' + (t.id === tierId ? ' on' : '')}
                  onClick={() => onTier(t.id)}
                >
                  <b>{t.name}</b>
                  <span>{t.note}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <div className="field-row">
              <label>Husets årsförbrukning</label>
              <b>{n0(consumptionKwh)} kWh/år</b>
            </div>
            <input
              type="range"
              className="slider"
              min={5000}
              max={35000}
              step={1000}
              value={consumptionKwh}
              onChange={e => onConsumption(Number(e.target.value))}
            />
          </div>

          <label className="toggle-row">
            <div>
              <b>Lägg till hemmabatteri (10 kWh)</b>
              <span>Ökar egenanvändningen & kapar kvällstoppar (50% Grön Teknik)</span>
            </div>
            <input type="checkbox" checked={battery} onChange={e => onBattery(e.target.checked)} />
          </label>

          <div className="econ-table">
            <div><span>Investering efter Grön Teknik</span><b>{n0(econ.netCostSek)} kr</b></div>
            <div className="sub-row"><span>varav skatteavdrag Grön Teknik</span><span>−{n0(econ.gronTeknikSek)} kr</span></div>
            <div><span>Egenanvänd el ({Math.round(econ.selfConsumption * 100)}% · {n0(econ.selfKwh)} kWh)</span><b>+{n0(econ.selfSavingsSek)} kr/år</b></div>
            <div><span>Såld överskottsel ({n0(econ.exportKwh)} kWh)</span><b>+{n0(econ.exportRevenueSek)} kr/år</b></div>
            <div className="total-row"><span>Total besparing & intäkt</span><b>{n0(econ.annualValueSek)} kr/år</b></div>
            <div><span>Återbetalningstid</span><b>{econ.paybackYears > 0 ? `${n1(econ.paybackYears)} år` : '—'}</b></div>
            <div><span>Nettovinst på 25 år</span><b className={econ.profit25ySek > 0 ? 'pos' : ''}>{econ.profit25ySek > 0 ? '+' : ''}{n0(econ.profit25ySek)} kr</b></div>
          </div>
        </div>
      )}

      {tab === 'sides' && (
        <div className="tab-body">
          <ul className="sides">
            {sides.map(sd => {
              const activeOnSide = sd.panels.filter(p => !disabledPanels.has(p.id)).length;
              const hasPanels = sd.panels.length > 0;
              const on = activeOnSide > 0;
              return (
                <li key={sd.id} className={!on && hasPanels ? 'muted-side' : ''}>
                  <div className="row">
                    <label className="side-check">
                      {hasPanels && <input type="checkbox" checked={on} onChange={() => onToggleSide(sd)} />}
                      <span className="name">
                        <i style={{ background: rgb(sd.kwhM2) }} />
                        {sd.tilt < 6 ? 'Platt tak' : `${dir(sd.azimuth)} ${Math.round(sd.tilt)}°`}
                      </span>
                    </label>
                    <span className="val">{n0(sd.kwhM2)} <small>kWh/m²</small></span>
                  </div>
                  <div className="side-meta">
                    <span>{n0(sd.area)} m² · {Math.round(sd.shade * 100)}% skugga</span>
                    <span>~{n0(sd.captureOre[zone] ?? 0)} öre/kWh</span>
                    <b>{hasPanels ? `${activeOnSide}/${sd.panels.length} pan.` : 'För lite sol'}</b>
                  </div>
                  <div className="track"><i style={{ width: `${Math.min(100, (sd.kwhM2 / r.ideal) * 100)}%`, background: rgb(sd.kwhM2) }} /></div>
                </li>
              );
            })}
          </ul>
          {layout && disabledPanels.size !== layout.defaultDisabled.length && (
            <button type="button" className="btn ghost full" onClick={onResetPanels}>
              Återställ standardutläggning ({layout.defaultCount} paneler)
            </button>
          )}
        </div>
      )}

      <details>
        <summary>Så räknar Soltak</summary>
        <p>
          Takets lutning, väderstreck samt alla träd och grannhus hämtas från Lantmäteriets 1 m laserdata.
          Solen spåras timme för timme under hela året mot SMHI STRÅNG ({r.years[0]}–{r.years[1]}, {n0(r.placeSunHours)} soltimmar/år här)
          med skuggor från omgivningen (150 m) och terränghorisont (20 km). Elvärdet viktas timme för timme mot historiska
          spotpriser i {zone} (Nord Pool), elöverföring, energiskatt och Grön Teknik (15% solceller / 50% batteri).
          Uppskattning — inte en bindande offert.
        </p>
      </details>
    </>
  );
}
