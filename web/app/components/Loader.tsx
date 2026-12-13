// While a place is fetched and built: what is happening, as one line and one bar.
import type { ReportSummary } from '../lib/report';

export type StepKey = 'geo' | 'osm' | 'dem' | 'img' | 'build';
export type StepState = '' | 'active' | 'done' | 'fail' | 'skip';

const LABELS: [StepKey, string][] = [
  ['geo', 'Hittar adressen'],
  ['dem', 'Hämtar höjddata från Lantmäteriet'],
  ['osm', 'Hämtar byggnader'],
  ['img', 'Hämtar flygfoton'],
  ['build', 'Bygger 3D-modellen'],
];
const n0 = (v: number) => Math.round(v).toLocaleString('sv-SE');

type Props = { open: boolean; place: string; steps: Record<StepKey, StepState>; error: string; saved?: ReportSummary | null; onBack: () => void };

export function Loader({ open, place, steps, error, saved, onBack }: Props) {
  const done = LABELS.filter(([k]) => steps[k] === 'done').length;
  const current = LABELS.find(([k]) => steps[k] === 'active')?.[1] ?? (done ? 'Snart klart' : 'Startar');
  return (
    <div id="loader" className={open ? '' : 'gone'} aria-hidden={!open}>
      <div className="card" role="status">
        {error ? (
          <>
            <h2>Det gick inte att ladda platsen</h2>
            <p className="load-err">{error}</p>
            <button type="button" className="btn" onClick={onBack}>Sök en annan adress</button>
          </>
        ) : (
          <>
            <span className="eyebrow">Förbereder solanalys</span>
            <h2>{place}</h2>
            {saved && (
              <p className="saved">
                Sparad analys: <b>{saved.panels} paneler</b> · <b>{n0(saved.annualKwh)} kWh/år</b> · <b>{n0(saved.annualValueSek)} kr/år</b>
              </p>
            )}
            <div className="bar"><i style={{ width: `${Math.max(6, (done / LABELS.length) * 100)}%` }} /></div>
            <span className="step">{current}…</span>
          </>
        )}
      </div>
    </div>
  );
}
