// The answer for one roof: the verdict first, then the roof, the shadows, the year and the money.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { HEAT_STOPS, heat, type SolarResult } from '../lib/map/solar';
import { clock, instantAt, sunPosition } from '../lib/map/sun';
import type { PanelLayout, RoofSideLayout } from '../lib/map/engine';
import { BATTERY_SIZES, MONTHS_SV, PANEL_TIERS, ZONES, batteryCostSek } from '../lib/map/prices';
import { PRESETS, verdict, type Estimate, type PresetId, type Settings } from '../lib/map/estimate';
import { Segmented } from './Segmented';
import { SunMark } from './Landing';

export type LaserState = 'loading' | 'ready' | 'missing';
export type SolarState =
  | { state: 'pick' }
  | { state: 'busy'; name: string; step: string; f?: number }
  | { state: 'done'; name: string; result: SolarResult; layout: PanelLayout | null }
  | { state: 'error'; name: string; error: string };
export type RoofView = 'panels' | 'heat';
export type SunTime = { month: number; hour: number };
export type Sheet = 'peek' | 'half' | 'full';
export type ShareState = { state: 'idle' | 'busy' | 'error' } | { state: 'done'; link: string; copied: boolean };

const n0 = (v: number) => Math.round(v).toLocaleString('sv-SE');
const n1 = (v: number) => v.toLocaleString('sv-SE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const signed = (v: number, fmt: (v: number) => string = n0) => (v > 0 ? '+' : v < 0 ? '−' : '±') + fmt(Math.abs(v));
const rgb = (k: number) => `rgb(${heat(k).map(c => Math.round(c * 255)).join(',')})`;
const DIRS = ['Norr', 'Nordost', 'Öst', 'Sydost', 'Syd', 'Sydväst', 'Väst', 'Nordväst'];
export const sideName = (sd: { tilt: number; azimuth: number }) => (sd.tilt < 6 ? 'Platt tak' : `${DIRS[Math.round(sd.azimuth / 45) % 8]}sidan`);
const MONTHS_LONG = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];

/** "8–11 år", or "ca 9 år" when the span rounds to one number. */
export function paybackText(range: Estimate['paybackRange']) {
  if (!range) return '—';
  const lo = Math.round(range[0]), hi = Math.round(range[1]);
  if (hi > 40) return 'över 40 år';
  return lo === hi ? `ca ${lo} år` : `${lo}–${hi} år`;
}

type Props = {
  s: SolarState;
  laser: LaserState;
  est: Estimate;
  settings: Settings;
  onSettings: (patch: Partial<Settings>) => void;
  onToggleSide: (side: RoofSideLayout) => void;
  activePreset: PresetId | null;
  onPreset: (id: PresetId) => void;
  view: RoofView;
  onView: (v: RoofView) => void;
  sun: SunTime;
  onSun: (t: SunTime) => void;
  hoverSide: number | null;
  onHoverSide: (id: number | null) => void;
  /** The house was chosen for the visitor (closest to the address) and not confirmed yet. */
  autoPicked: boolean;
  onConfirm: () => void;
  canUndo: boolean;
  onUndo: () => void;
  share: ShareState;
  onShare: () => void;
  onCopyLink: () => void;
  onPrint: () => void;
  onClear: () => void;
  onNewSearch: () => void;
  sheet: Sheet;
  onSheet: (s: Sheet) => void;
};

const Icon = ({ d, size = 15 }: { d: ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{d}</svg>
);

export function SolarPanel(props: Props) {
  const { s, laser, onClear, sheet, onSheet } = props;

  if (s.state === 'pick') {
    if (laser === 'missing') {
      return (
        <section id="solar" className="surface notice" aria-live="polite">
          <h2>Här saknas laserdata</h2>
          <p>Soltak mäter taket med Lantmäteriets laserdata och fungerar därför bara för adresser i Sverige. Kontrollera adressen eller prova en annan.</p>
          <button type="button" className="btn" onClick={props.onNewSearch}>Sök en annan adress</button>
        </section>
      );
    }
    return (
      <section id="solar" className="surface pick" aria-live="polite">
        <span className="sun"><SunMark size={16} /></span>
        <div>
          <b>{laser === 'ready' ? 'Klicka på ditt tak' : 'Hämtar laserdata…'}</b>
          <span>{laser === 'ready' ? 'så räknar vi sol, paneler och ekonomi' : 'Mäter tak och träd — tar några sekunder första gången'}</span>
        </div>
      </section>
    );
  }

  return (
    <section id="solar" className="surface panel" data-sheet={sheet} aria-live="polite">
      <SheetHandle sheet={sheet} onSheet={onSheet} />
      <header>
        <div className="title">
          <span className="eyebrow"><SunMark size={13} /> Solanalys</span>
          <h2>{s.name}</h2>
          {s.state === 'done' && props.est.activePanels > 0 && (
            <span className="peek-line">
              {n0(Math.round(props.est.annualKwh / 50) * 50)} kWh/år · {n0(Math.round(props.est.econ.annualValueSek / 100) * 100)} kr/år · {paybackText(props.est.paybackRange)}
            </span>
          )}
        </div>
        <div className="head-actions">
          {s.state === 'done' && (
            <>
              <button className="icon-sm" onClick={props.onUndo} disabled={!props.canUndo} aria-label="Ångra" title="Ångra senaste paneländringen (Ctrl+Z)">
                <Icon d={<><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></>} />
              </button>
              <button className="icon-sm" onClick={props.onPrint} aria-label="Spara som PDF" title="Rapport som PDF">
                <Icon d={<><path d="M6 9V2h12v7" /><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" /><rect x="6" y="14" width="12" height="8" /></>} />
              </button>
              <button className="btn small" onClick={props.onShare} disabled={props.share.state === 'busy'}>
                <Icon size={13} d={<><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7" /><path d="M12 15V3" /><path d="m7 8 5-5 5 5" /></>} />
                Dela
              </button>
            </>
          )}
          <button className="icon-sm" onClick={onClear} aria-label="Välj annat tak" title="Välj annat tak (Esc)">
            <Icon d={<path d="M6 6l12 12M18 6 6 18" />} />
          </button>
        </div>
      </header>

      <div className="scroll">
        {props.share.state === 'done' && (
          <div className="share-row">
            <span>{props.share.copied ? 'Länken är kopierad' : 'Länk till den här analysen'}</span>
            <div>
              <input readOnly value={props.share.link} onFocus={e => e.target.select()} aria-label="Länk till analysen" />
              <button type="button" className="btn ghost" onClick={props.onCopyLink}>Kopiera</button>
            </div>
          </div>
        )}
        {props.share.state === 'error' && <div className="share-row err"><span>Det gick inte att spara analysen. Försök igen.</span></div>}

        {s.state === 'busy' && (
          <div className="busy">
            <div className="skeleton" />
            <div className="skeleton short" />
            <div className="bar"><i style={{ width: `${Math.max(4, Math.round((s.f ?? 0) * 100))}%` }} /></div>
            <span className="step">{s.step}…</span>
          </div>
        )}

        {s.state === 'error' && (
          <div className="error">
            <p>{s.error}.</p>
            <span>Klicka på ett annat tak i kartan, eller sök en annan adress.</span>
          </div>
        )}

        {s.state === 'done' && <Result key={s.result.lat + ',' + s.result.lon + s.name} {...props} r={s.result} layout={s.layout} />}
      </div>
    </section>
  );
}

/** Phones: the panel is a sheet from the bottom. Tap or drag the handle between three heights. */
function SheetHandle({ sheet, onSheet }: { sheet: Sheet; onSheet: (s: Sheet) => void }) {
  const start = useRef<number | null>(null);
  const order: Sheet[] = ['peek', 'half', 'full'];
  const step = (d: number) => onSheet(order[Math.max(0, Math.min(2, order.indexOf(sheet) + d))]);
  return (
    <button
      type="button" className="sheet-handle" aria-label="Ändra panelens höjd"
      onPointerDown={e => { start.current = e.clientY; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerUp={e => {
        const dy = start.current === null ? 0 : e.clientY - start.current;
        start.current = null;
        if (dy < -24) step(1); else if (dy > 24) step(-1); else onSheet(sheet === 'full' ? 'half' : sheet === 'half' ? 'full' : 'half');
      }}
    ><i /></button>
  );
}

/** A number that glides to its new value, so a change is seen and not just replaced. */
function Tween({ value, format = n0 }: { value: number; format?: (v: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const a = from.current, t0 = performance.now();
    if (a === value || matchMedia('(prefers-reduced-motion: reduce)').matches) { from.current = value; setShown(value); return; }
    let raf = requestAnimationFrame(function tick(now) {
      const k = Math.min(1, (now - t0) / 420), v = a + (value - a) * (1 - Math.pow(1 - k, 3));
      from.current = v; setShown(v);
      if (k < 1) raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{format(shown)}</>;
}

const Section = ({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) => (
  <section className="block">
    <div className="block-head"><h3>{title}</h3>{aside}</div>
    {children}
  </section>
);

type Delta = { panels: number; kwh: number; years: number | null };

function Result(p: Props & { r: SolarResult; layout: PanelLayout | null }) {
  const { r, layout, est, settings, onSettings } = p;
  const { econ, annualKwh, monthlyKwh, activePanels } = est;
  const sides = layout?.sides ?? [];
  const v = useMemo(() => verdict(layout, r.ideal), [layout, r.ideal]);
  const [hoverMonth, setHoverMonth] = useState<number | null>(null);

  // what the last panel change did, shown for a few seconds
  const cur = { panels: activePanels, kwh: annualKwh, years: econ.paybackYears };
  const [seen, setSeen] = useState(cur);
  const [delta, setDelta] = useState<Delta | null>(null);
  if (seen.panels !== cur.panels) {
    setDelta({ panels: cur.panels - seen.panels, kwh: cur.kwh - seen.kwh, years: seen.years > 0 && cur.years > 0 ? cur.years - seen.years : null });
    setSeen(cur);
  } else if (seen.kwh !== cur.kwh || seen.years !== cur.years) setSeen(cur);
  useEffect(() => {
    if (!delta) return;
    const t = setTimeout(() => setDelta(null), 5000);
    return () => clearTimeout(t);
  }, [delta]);

  const maxMonth = Math.max(1, ...monthlyKwh);
  const activeMonth = hoverMonth ?? monthlyKwh.indexOf(Math.max(...monthlyKwh));
  const share = settings.consumptionKwh > 0 ? annualKwh / settings.consumptionKwh : 0;
  const kwhRound = Math.round(annualKwh / 50) * 50, valueRound = Math.round(econ.annualValueSek / 100) * 100;

  return (
    <>
      {p.autoPicked && (
        <div className="confirm">
          <span><b>Är det här ditt tak?</b> Vi valde huset närmast adressen. Klicka på rätt hus i kartan om det blev fel.</span>
          <button type="button" className="btn ghost" onClick={p.onConfirm}>Ja, det stämmer</button>
        </div>
      )}

      <div className={'hero lvl-' + v.level}><span className="verdict"><i />{v.title}</span></div>

      {/* stays in view while the rest scrolls: the numbers every choice below changes */}
      <div className="hero-sticky">
        {activePanels > 0 ? (
          <p className="answer">
            Taket kan ge <b><Tween value={kwhRound} /> kWh</b> per år, värt cirka <b><Tween value={valueRound} /> kr</b>.
          </p>
        ) : (
          <p className="answer muted">Inga paneler valda. Välj en utläggning nedan eller klicka på taket.</p>
        )}
        <div className="stats">
          <div><b>{paybackText(est.paybackRange)}</b><span>återbetalning</span></div>
          <div><b className={econ.profit25ySek > 0 ? 'pos' : ''}>{activePanels ? signed(Math.round(econ.profit25ySek / 1000) * 1000) + ' kr' : '—'}</b><span>vinst på 25 år</span></div>
          <div><b>{activePanels} paneler</b><span title="Kilowatt-topp: anläggningens högsta effekt i full sol">{n1(econ.kwp)} kWp effekt</span></div>
        </div>
        <div className={'delta' + (delta ? ' show' : '')} role="status">
          {delta && (
            <>
              <b>{signed(delta.panels)} {Math.abs(delta.panels) === 1 ? 'panel' : 'paneler'}</b>
              <span>{signed(Math.round(delta.kwh / 10) * 10)} kWh/år</span>
              {delta.years !== null && Math.abs(delta.years) >= 0.05 && <span>{signed(delta.years, n1)} år återbetalning</span>}
            </>
          )}
        </div>
      </div>

      <p className="verdict-text">
        {v.text}
        {activePanels > 0 && share > 0 && ` Produktionen motsvarar ${Math.round(share * 100)} % av husets elanvändning.`}
      </p>

      <Section
        title="Ditt tak"
        aside={<Segmented options={[{ v: 'panels' as RoofView, label: 'Paneler' }, { v: 'heat' as RoofView, label: 'Solkarta' }]} value={p.view} onChange={p.onView} />}
      >
        {layout && layout.panels.length > 0 && (
          <div className="presets" role="group" aria-label="Utläggning">
            {PRESETS.map(pr => (
              <button key={pr.id} type="button" className={'chip-btn' + (p.activePreset === pr.id ? ' on' : '')} title={pr.hint} onClick={() => p.onPreset(pr.id)}>{pr.label}</button>
            ))}
          </div>
        )}
        <ul className="sides">
          {sides.map(sd => {
            const mine = est.perSide.get(sd.id), has = sd.panels.length > 0, on = (mine?.panels ?? 0) > 0;
            return (
              <li
                key={sd.id} className={(p.hoverSide === sd.id ? 'hot ' : '') + (!on ? 'off' : '')}
                onMouseEnter={() => p.onHoverSide(sd.id)} onMouseLeave={() => p.onHoverSide(null)}
              >
                <label>
                  <input type="checkbox" checked={on} disabled={!has} onChange={() => p.onToggleSide(sd)} aria-label={`Paneler på ${sideName(sd)}`} />
                  <i style={{ background: rgb(sd.kwhM2) }} />
                  <span className="name">{sideName(sd)}<small>{sd.tilt >= 6 && `${Math.round(sd.tilt)}° lutning · `}{n0(sd.area)} m² · {Math.round(sd.shade * 100)} % skugga</small></span>
                </label>
                <span className="val">
                  {has ? <><b>{n0(Math.round((mine?.kwh ?? 0) / 10) * 10)} kWh</b><small>{mine?.panels ?? 0} av {sd.panels.length} paneler</small></>
                       : <small>För lite sol</small>}
                </span>
              </li>
            );
          })}
        </ul>
        {p.view === 'heat' ? (
          <div className="legend">
            <div className="ramp" style={{ background: `linear-gradient(90deg, ${HEAT_STOPS.map(rgb).join(',')})` }} />
            <div className="ticks"><span>Lite sol</span><span>kWh per m² och år</span><span>{HEAT_STOPS[HEAT_STOPS.length - 1]}+</span></div>
          </div>
        ) : (
          <p className="hint">
            Klicka på en panel för att ta bort eller lägga till den — håll nere och dra för flera.
            {(layout?.blockedCount ?? 0) > 0 && ` Röda rutor (${layout!.blockedCount} st) har skugga eller ett hinder som skorsten enligt laserdatan.`}
          </p>
        )}
      </Section>

      <ShadowCheck r={r} sun={p.sun} onSun={p.onSun} />

      {activePanels > 0 && (
        <Section title="Över året" aside={<span className="aside-num"><b>{MONTHS_LONG[activeMonth]}</b> {n0(monthlyKwh[activeMonth])} kWh · {n0(econ.monthlyValueSek[activeMonth])} kr</span>}>
          <div className="month-chart" role="img" aria-label="Produktion per månad, januari till december">
            {monthlyKwh.map((kwh, m) => (
              <div key={m} className={'bar-col' + (activeMonth === m ? ' on' : '')} onMouseEnter={() => setHoverMonth(m)} onMouseLeave={() => setHoverMonth(null)}>
                <div className="bar-wrap"><div className="bar-fill" style={{ height: `${Math.max(3, (kwh / maxMonth) * 100)}%` }} /></div>
                <span>{MONTHS_SV[m].slice(0, 1)}</span>
              </div>
            ))}
          </div>
          <p className="hint">
            {econ.captureRatio >= 0.9
              ? `Panelerna producerar även morgon och kväll när elen är dyrare: snittpriset för din solel blir ${n0(econ.captureSpotOre)} öre/kWh (årsmedel ${n0(econ.zoneAvgSpotOre)} öre).`
              : `Mest produktion mitt på dagen när elen är billigast: snittpriset för din solel blir ${n0(econ.captureSpotOre)} öre/kWh, mot ${n0(econ.zoneAvgSpotOre)} öre i årsmedel.`}
          </p>
        </Section>
      )}

      <Section title="Ekonomi">
        <div className="field">
          <div className="field-row"><label htmlFor="cons">Husets elanvändning</label><b>{n0(settings.consumptionKwh)} kWh/år</b></div>
          <input id="cons" type="range" className="slider" min={3000} max={35000} step={1000} value={settings.consumptionKwh} onChange={e => onSettings({ consumptionKwh: Number(e.target.value) })} />
          <span className="field-note">Står på elräkningen. Villa med värmepump: ofta 12 000–18 000 kWh.</span>
        </div>
        <div className="field">
          <label>Paneler</label>
          <div className="tier-list">
            {PANEL_TIERS.map(t => (
              <button key={t.id} type="button" className={'tier-btn' + (t.id === settings.tierId ? ' on' : '')} onClick={() => onSettings({ tierId: t.id })}>
                <b>{t.name}</b><span>{t.note}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <div className="field-row">
            <label>Hemmabatteri</label>
            <b>{settings.batteryKwh > 0 ? `ca ${n0(batteryCostSek(settings.batteryKwh))} kr` : 'Inget'}</b>
          </div>
          <Segmented options={BATTERY_SIZES.map(k => ({ v: k as number, label: k ? `${k} kWh` : 'Inget' }))} value={settings.batteryKwh} onChange={batteryKwh => onSettings({ batteryKwh })} />
          <span className="field-note">Med batteri använder du mer av din egen el på kvällen. Varje extra kWh gör mindre nytta än den förra.</span>
        </div>
        <div className="field">
          <label title="Sverige har fyra elområden med olika pris. Valt efter adressen.">Elområde</label>
          <Segmented options={ZONES.map(z => ({ v: z.v, label: z.label }))} value={settings.zone} onChange={zone => onSettings({ zone })} />
        </div>

        {activePanels > 0 && (
          <div className="econ-table">
            <div><span>Pris för anläggningen</span><b>{n0(econ.grossCostSek)} kr</b></div>
            <div><span title="Skattereduktion för grön teknik: 15 % på solceller, 50 % på batteri">Skatteavdrag, grön teknik</span><b>−{n0(econ.gronTeknikSek)} kr</b></div>
            <div className="total-row"><span>Du betalar</span><b>{n0(econ.netCostSek)} kr</b></div>
            <div className="gap"><span>El du använder själv ({Math.round(econ.selfConsumption * 100)} %)</span><b>+{n0(econ.selfSavingsSek)} kr/år</b></div>
            <div><span>El du säljer ({n0(econ.exportKwh)} kWh)</span><b>+{n0(econ.exportRevenueSek)} kr/år</b></div>
            <div className="total-row"><span>Värde per år</span><b>{n0(econ.annualValueSek)} kr</b></div>
          </div>
        )}
      </Section>

      <details>
        <summary>Så räknar Soltak</summary>
        <p>
          Takets lutning och väderstreck samt träd och grannhus kommer från Lantmäteriets laserdata med 1 m upplösning.
          Solen följs timme för timme mot SMHI:s mätningar {r.years[0]}–{r.years[1]} ({n0(r.placeSunHours)} soltimmar per år här),
          med skuggor från allt inom 150 m och från terrängen upp till 20 km bort.
        </p>
        <p>
          Värdet räknas mot historiska timpriser i {settings.zone}, plus elöverföring och energiskatt för den el du använder själv.
          Spannet i återbetalningstid visar vad som händer om elen blir 15 % mer eller mindre värd än beräknat.
          Minskar utsläppen med cirka {n0(econ.co2KgPerYear)} kg CO₂ per år. En uppskattning — inte en offert.
        </p>
      </details>
    </>
  );
}

/** Where the shadows fall: pick a month and drag (or play) the day. */
function ShadowCheck({ r, sun, onSun }: { r: SolarResult; sun: SunTime; onSun: (t: SunTime) => void }) {
  const [playing, setPlaying] = useState(false);
  // sunrise and sunset that month, to the quarter hour
  const [rise, set] = useMemo(() => {
    let a = -1, b = -1;
    for (let h = 0; h <= 24; h += 0.25) {
      if (sunPosition(r.lat, r.lon, instantAt(r.lat, r.lon, sun.month, h)).elevation <= 0) continue;
      if (a < 0) a = h;
      b = h;
    }
    if (a < 0) return [12, 12]; // polar night
    return [a, b];
  }, [r.lat, r.lon, sun.month]);
  const up = sunPosition(r.lat, r.lon, instantAt(r.lat, r.lon, sun.month, sun.hour)).elevation > 0;
  const live = useRef(sun);
  live.current = sun;

  useEffect(() => {
    if (!playing) return;
    const from = live.current.hour >= set - 0.3 || live.current.hour < rise ? rise : live.current.hour, t0 = performance.now();
    let raf = requestAnimationFrame(function tick(now) {
      const h = from + (now - t0) / 9000 * (set - rise);
      if (h >= set) { onSun({ month: live.current.month, hour: set }); setPlaying(false); return; }
      if (Math.abs(h - live.current.hour) >= 0.05) onSun({ month: live.current.month, hour: h });
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [playing, rise, set, onSun]);

  return (
    <Section title="Skuggor på taket" aside={<span className="aside-num"><b>{MONTHS_LONG[sun.month - 1]}</b> kl {clock(sun.hour)}{!up && ' · solen är nere'}</span>}>
      <div className="months" role="radiogroup" aria-label="Månad">
        {MONTHS_SV.map((m, i) => (
          <button key={m} type="button" role="radio" aria-checked={sun.month === i + 1} className={sun.month === i + 1 ? 'on' : ''} onClick={() => onSun({ month: i + 1, hour: sun.hour })}>{m.slice(0, 1)}</button>
        ))}
      </div>
      <div className="day">
        <button type="button" className="play" onClick={() => setPlaying(v => !v)} aria-label={playing ? 'Pausa' : 'Spela upp dagen'} title={playing ? 'Pausa' : 'Spela upp dagen'}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden>{playing ? <path d="M6 4h4v16H6zM14 4h4v16h-4z" /> : <path d="M7 4l13 8-13 8z" />}</svg>
        </button>
        <input type="range" className="slider" min={3} max={23} step={0.25} value={sun.hour} aria-label="Klockslag" onChange={e => { setPlaying(false); onSun({ month: sun.month, hour: Number(e.target.value) }); }} />
      </div>
      <p className="hint">Se när träd och grannhus skuggar taket. Solen är uppe {clock(rise)}–{clock(set)} i {MONTHS_LONG[sun.month - 1]}.</p>
    </Section>
  );
}
