// The analysis as one printed page (or PDF): the roof, the key numbers, the year and the assumptions.
// Hidden on screen; the print stylesheet shows only this.
import type { SolarResult } from '../lib/map/solar';
import type { PanelLayout } from '../lib/map/engine';
import { MONTHS_SV, PANEL_TIERS } from '../lib/map/prices';
import { verdict, type Estimate, type Settings } from '../lib/map/estimate';
import { paybackText, sideName } from './SolarPanel';

const n0 = (v: number) => Math.round(v).toLocaleString('sv-SE');
const n1 = (v: number) => v.toLocaleString('sv-SE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

type Props = { name: string; place: string; shot: string | null; link: string | null; r: SolarResult; layout: PanelLayout | null; est: Estimate; settings: Settings };

export function PrintReport({ name, place, shot, link, r, layout, est, settings }: Props) {
  const { econ } = est, v = verdict(layout, r.ideal);
  const tier = PANEL_TIERS.find(t => t.id === settings.tierId) ?? PANEL_TIERS[0];
  const maxMonth = Math.max(1, ...est.monthlyKwh);
  const sides = (layout?.sides ?? []).filter(sd => (est.perSide.get(sd.id)?.panels ?? 0) > 0);
  return (
    <article id="print-report">
      <header>
        <div className="pr-brand">Soltak <small>Solanalys</small></div>
        <div className="pr-meta">{new Date().toLocaleDateString('sv-SE', { year: 'numeric', month: 'long', day: 'numeric' })}</div>
      </header>
      <h1>{name}</h1>
      {place !== name && <p className="pr-place">{place}</p>}

      <div className="pr-top">
        {shot && <img src={shot} alt="Taket med paneler i 3D" />}
        <div className="pr-answer">
          <span className="pr-verdict">{v.title}</span>
          <p>Taket kan ge <b>{n0(Math.round(est.annualKwh / 50) * 50)} kWh</b> per år, värt cirka <b>{n0(Math.round(econ.annualValueSek / 100) * 100)} kr</b>.</p>
          <dl>
            <div><dt>Betalar sig på</dt><dd>{paybackText(est.paybackRange)}</dd></div>
            <div><dt>Vinst på 25 år</dt><dd>{n0(Math.round(econ.profit25ySek / 1000) * 1000)} kr</dd></div>
            <div><dt>Anläggning</dt><dd>{est.activePanels} paneler · {n1(econ.kwp)} kWp</dd></div>
            <div><dt>Du betalar</dt><dd>{n0(econ.netCostSek)} kr</dd></div>
          </dl>
        </div>
      </div>

      <div className="pr-cols">
        <section>
          <h2>Produktion per månad (kWh)</h2>
          <div className="pr-chart">
            {est.monthlyKwh.map((kwh, m) => (
              <div key={m}>
                <small>{n0(kwh)}</small>
                <i style={{ height: `${Math.max(2, (kwh / maxMonth) * 100)}%` }} />
                <span>{MONTHS_SV[m]}</span>
              </div>
            ))}
          </div>
          <h2>Taksidor med paneler</h2>
          <table>
            <thead><tr><th>Sida</th><th>Lutning</th><th>Skugga</th><th>Paneler</th><th>kWh/år</th></tr></thead>
            <tbody>
              {sides.map(sd => {
                const s = est.perSide.get(sd.id)!;
                return <tr key={sd.id}><td>{sideName(sd)}</td><td>{Math.round(sd.tilt)}°</td><td>{Math.round(sd.shade * 100)} %</td><td>{s.panels}</td><td>{n0(s.kwh)}</td></tr>;
              })}
            </tbody>
          </table>
        </section>
        <section>
          <h2>Ekonomi</h2>
          <table className="pr-econ">
            <tbody>
              <tr><td>Pris för anläggningen{settings.batteryKwh > 0 && ` med ${settings.batteryKwh} kWh batteri`}</td><td>{n0(econ.grossCostSek)} kr</td></tr>
              <tr><td>Skatteavdrag, grön teknik</td><td>−{n0(econ.gronTeknikSek)} kr</td></tr>
              <tr className="sum"><td>Du betalar</td><td>{n0(econ.netCostSek)} kr</td></tr>
              <tr><td>El du använder själv ({Math.round(econ.selfConsumption * 100)} %, {n0(econ.selfKwh)} kWh)</td><td>{n0(econ.selfSavingsSek)} kr/år</td></tr>
              <tr><td>El du säljer ({n0(econ.exportKwh)} kWh)</td><td>{n0(econ.exportRevenueSek)} kr/år</td></tr>
              <tr className="sum"><td>Värde per år</td><td>{n0(econ.annualValueSek)} kr</td></tr>
            </tbody>
          </table>
          <h2>Antaganden</h2>
          <ul className="pr-notes">
            <li>Paneler: {tier.name} ({n1(tier.efficiency * 100)} % verkningsgrad), 14 % systemförluster.</li>
            <li>Husets elanvändning: {n0(settings.consumptionKwh)} kWh per år. Elområde {settings.zone}.</li>
            <li>Sol: SMHI STRÅNG {r.years[0]}–{r.years[1]}, timme för timme, {n0(r.placeSunHours)} soltimmar per år.</li>
            <li>Skuggor: Lantmäteriets laserdata (1 m) inom 150 m, terräng inom 20 km.</li>
            <li>Spannet i återbetalningstid: elens värde ±15 %.</li>
          </ul>
        </section>
      </div>
      <footer>
        <span>En uppskattning från Soltak — inte en offert. Laserdata: Lantmäteriet. Soldata: SMHI. Karta: © OpenStreetMap.</span>
        {link && <span>{link}</span>}
      </footer>
    </article>
  );
}
