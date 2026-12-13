export type StepKey = 'geo' | 'osm' | 'dem' | 'img' | 'build';
export type StepState = '' | 'active' | 'done' | 'fail' | 'skip';

const LABELS: [StepKey, string][] = [
  ['geo', 'Hittar adressen'],
  ['osm', 'Hämtar byggnader & kartdata'],
  ['dem', 'Hämtar höjddata (Lantmäteriet 1 m)'],
  ['img', 'Hämtar flygfoton'],
  ['build', 'Bygger 3D-modellen'],
];

export function Loader({ open, steps, error }: { open: boolean; steps: Record<StepKey, StepState>; error: string }) {
  return (
    <div id="loader" className={open ? '' : 'gone'} aria-hidden={!open}>
      <div className="glass" role="status">
        <h2>Förbereder solanalys…</h2>
        <ul className="steps">
          {LABELS.map(([k, label]) => (
            <li key={k} className={steps[k]}><span className="dot" />{label}</li>
          ))}
        </ul>
        {error && <div className="load-err">{error}</div>}
      </div>
    </div>
  );
}
