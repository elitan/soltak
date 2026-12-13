import { useCallback, useEffect, useRef, useState } from 'react';
import { LocalProjection, type OsmData, type Poly } from '../lib/map/geo';
import { MapEngine, type RoofSideLayout } from '../lib/map/engine';
import { fetchElevation, fetchImagery, fetchLaserTrees, fetchOSM, fetchSurface, geocode, type Elevation, type Imagery, type LaserTrees, type Surface } from '../lib/map/sources';
import { Loader, type StepKey, type StepState } from './Loader';
import { NavControls } from './NavControls';
import { SolarPanel, type SolarState } from './SolarPanel';
import { analyseRoof } from '../lib/map/solar';
import { zoneFromLat, type PanelTierId, type PriceZone } from '../lib/map/prices';

type Loaded = { P: LocalProjection; data: OsmData; elev: Elevation | null; img: Imagery | null; laser: LaserTrees | null; surface: Surface | null; R: number; name: string };

const RADIUS = 450; // 900 × 900 m neighborhood: fast load, full 150 m LiDAR shading coverage
const NO_STEPS: Record<StepKey, StepState> = { geo: '', osm: '', dem: '', img: '', build: '' };

export default function Hometown() {
  const containerRef = useRef<HTMLDivElement>(null);
  const compassRef = useRef<SVGSVGElement>(null);
  const engineRef = useRef<MapEngine | null>(null);
  const loadedRef = useRef<Loaded | null>(null);
  const loadId = useRef(0);

  const [place, setPlace] = useState('Mala, Hässleholm');
  const [busy, setBusy] = useState(false);
  const [loaderOpen, setLoaderOpen] = useState(true);
  const [steps, setSteps] = useState(NO_STEPS);
  const [error, setError] = useState('');
  const [photoCredit, setPhotoCredit] = useState(false);

  // Solar analysis & configurator state
  const [solar, setSolar] = useState<SolarState>({ state: 'pick', ready: false });
  const [zone, setZone] = useState<PriceZone>('SE4');
  const [tierId, setTierId] = useState<PanelTierId>('standard');
  const [consumptionKwh, setConsumptionKwh] = useState(15000);
  const [battery, setBattery] = useState(false);
  const [sunHour, setSunHour] = useState(13);
  const [disabledPanels, setDisabledPanels] = useState<Set<number>>(() => new Set());
  const solarId = useRef(0);
  const tierIdRef = useRef<PanelTierId>(tierId);
  tierIdRef.current = tierId;

  const setStep = (k: StepKey, s: StepState) => setSteps(prev => ({ ...prev, [k]: s }));

  const analyzeBuilding = useCallback(async (b: { p: Poly; name: string; kind: string }) => {
    const eng = engineRef.current;
    if (!eng?.solarCtx?.surface) return;
    const id = ++solarId.current;
    const name = b.name || (b.kind === 'House' || b.kind === 'Detached' ? 'Villa' : b.kind || 'Byggnad');
    eng.clearSolar();
    setDisabledPanels(new Set());
    setSolar({ state: 'busy', name, step: 'Läser in taket från laserdata' });
    try {
      const result = await analyseRoof(eng.solarCtx, b.p, (step, f) => {
        if (id === solarId.current) setSolar({ state: 'busy', name, step, f });
      });
      if (id !== solarId.current) return;
      const layout = eng.showSolar(result, b.p, tierIdRef.current === 'allblack');
      setDisabledPanels(new Set(layout?.defaultDisabled ?? []));
      setSolar({ state: 'done', name, result, layout });
    } catch (e) {
      if (id === solarId.current) setSolar({ state: 'error', name, error: (e as Error).message });
    }
  }, []);

  const rebuild = useCallback((animate: boolean, autoPick = false) => {
    const L = loadedRef.current, eng = engineRef.current;
    if (!L || !eng) return;
    eng.build(L, animate);
    setPhotoCredit(!!L.img);
    const hasSun = !!L.surface && !!L.elev?.tm;
    setSolar({ state: 'pick', ready: hasSun });
    const [lat] = L.P.unproj(0, 0);
    setZone(zoneFromLat(lat));
    if (hasSun && autoPick) {
      const centerB = eng.pickCenterBuilding(28);
      if (centerB) {
        eng.flyToBuilding(centerB.p);
        void analyzeBuilding(centerB);
      }
    }
  }, [analyzeBuilding]);

  const load = useCallback(async (q: string) => {
    q = q.trim();
    if (!q) return;
    const id = ++loadId.current;
    solarId.current++;
    history.replaceState(null, '', '#' + encodeURIComponent(q));
    setBusy(true); setLoaderOpen(true); setError(''); setSteps(NO_STEPS);
    setSolar({ state: 'pick', ready: false });
    let stage: StepKey = 'geo';
    try {
      setStep('geo', 'active');
      const [lat, lon, name] = await geocode(q);
      setStep('geo', 'done');
      const P = new LocalProjection(lat, lon), b = P.bbox(RADIUS);
      stage = 'osm';
      setSteps(s => ({ ...s, osm: 'active', dem: 'active', img: 'active' }));
      const elevP = fetchElevation(b, RADIUS).then(f => { setStep('dem', 'done'); return f; }).catch(e => { console.warn(e); setStep('dem', 'fail'); return null; });
      const laserP = elevP.then(() => Promise.all([fetchLaserTrees(b), fetchSurface(b).catch(() => null)]))
        .then(([trees, surface]) => ({ trees, surface }))
        .catch(e => { console.info('Laserdata saknas:', (e as Error).message); return null; });
      let laserDone = false;
      laserP.finally(() => { laserDone = true; });
      const [data, elev, img] = await Promise.all([
        fetchOSM(b).then(d => { setStep('osm', 'done'); return d; }),
        elevP,
        fetchImagery(b, RADIUS).then(f => { setStep('img', 'done'); return f; }).catch(e => { console.warn(e); setStep('img', 'fail'); return null; }),
      ]);
      stage = 'build'; setStep('build', 'active');
      await new Promise(r => setTimeout(r, 30));
      if (id !== loadId.current) return;
      const ready = laserDone ? await laserP : null;
      loadedRef.current = { P, data, elev, img, laser: ready?.trees ?? null, surface: ready?.surface ?? null, R: RADIUS, name };
      rebuild(true, !!ready?.surface);
      setStep('build', 'done');
      setTimeout(() => setLoaderOpen(false), 220);

      if (!laserDone) {
        const laser = await laserP;
        const L = loadedRef.current;
        if (id !== loadId.current || !L || !laser) return;
        L.laser = laser.trees; L.surface = laser.surface;
        rebuild(false, !!laser.surface);
      }
    } catch (e) {
      console.error(e);
      setStep(stage, 'fail');
      setError((e as Error).message || 'Något gick fel vid hämtning av data.');
      if (loadedRef.current) setTimeout(() => { setLoaderOpen(false); rebuild(false); }, 3500);
    } finally {
      if (id === loadId.current) setBusy(false);
    }
  }, [rebuild]);

  // Engine lifecycle + initial load
  useEffect(() => {
    const eng = new MapEngine({ container: containerRef.current!, compass: compassRef.current as unknown as HTMLElement });
    eng.onSolarPick = b => { void analyzeBuilding(b); };
    eng.onPanelToggle = pid => {
      setDisabledPanels(prev => {
        const next = new Set(prev);
        if (next.has(pid)) next.delete(pid); else next.add(pid);
        return next;
      });
    };
    engineRef.current = eng;
    if (import.meta.env.DEV) (window as unknown as { hometown: MapEngine }).hometown = eng;
    const fromHash = decodeURIComponent(location.hash.slice(1));
    const q = fromHash || 'Mala, Hässleholm';
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync input with URL hash on mount
    if (fromHash) setPlace(fromHash);
    load(q);
    return () => { eng.dispose(); engineRef.current = null; };
  }, [load, analyzeBuilding]);

  // Sync 3D panel meshes when panels are toggled or panel tier changes
  useEffect(() => {
    engineRef.current?.updatePanels(disabledPanels, tierId === 'allblack');
  }, [disabledPanels, tierId]);

  // Sync 3D sun hour for real-time shadow check
  useEffect(() => {
    engineRef.current?.setSunHour(sunHour);
  }, [sunHour]);

  // Esc clears active roof selection
  useEffect(() => {
    if (solar.state === 'pick') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        solarId.current++;
        engineRef.current?.clearSolar();
        setDisabledPanels(new Set());
        setSolar({ state: 'pick', ready: !!loadedRef.current?.surface });
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [solar.state]);

  const toggleSide = (side: RoofSideLayout) => {
    setDisabledPanels(prev => {
      const next = new Set(prev);
      const anyActive = side.panels.some(p => !next.has(p.id));
      for (const p of side.panels) {
        if (anyActive) next.add(p.id); else next.delete(p.id);
      }
      return next;
    });
  };

  const clearSelection = () => {
    solarId.current++;
    engineRef.current?.clearSolar();
    setDisabledPanels(new Set());
    setSolar({ state: 'pick', ready: !!loadedRef.current?.surface });
  };

  const saveImage = () => {
    const url = engineRef.current?.screenshot();
    if (!url) return;
    const a = document.createElement('a');
    a.download = 'soltak-' + (place || 'analys').replace(/[^\wåäöÅÄÖ-]+/g, '-') + '.png';
    a.href = url; a.click();
  };

  return (
    <>
      <div ref={containerRef} className="map-canvas" />
      <div id="vignette" />

      <section id="top" className="glass">
        <div className="brand">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
          </svg>
          Soltak <small>Solanalys i 3D</small>
        </div>
        <form className="search" onSubmit={e => { e.preventDefault(); (document.activeElement as HTMLElement)?.blur(); load(place); }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input value={place} onChange={e => setPlace(e.target.value)} placeholder="Sök adress eller ort i Sverige" autoComplete="off" spellCheck={false} aria-label="Adress eller ort" />
          <button className="btn" type="submit" disabled={busy}>Sök</button>
        </form>
      </section>

      <NavControls
        compassRef={compassRef}
        onNorth={() => engineRef.current?.resetNorth()}
        onZoomIn={() => engineRef.current?.zoom(0.6)}
        onZoomOut={() => engineRef.current?.zoom(1.6)}
        onHome={() => engineRef.current?.home()}
        onShot={saveImage}
      />

      <SolarPanel
        s={solar}
        zone={zone}
        onZone={setZone}
        tierId={tierId}
        onTier={setTierId}
        consumptionKwh={consumptionKwh}
        onConsumption={setConsumptionKwh}
        battery={battery}
        onBattery={setBattery}
        sunHour={sunHour}
        onSunHour={setSunHour}
        disabledPanels={disabledPanels}
        onToggleSide={toggleSide}
        onResetPanels={() => setDisabledPanels(new Set(solar.state === 'done' ? solar.layout?.defaultDisabled ?? [] : []))}
        onClear={clearSelection}
      />

      <div id="attrib">
        © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>
        {' · '}Laserdata: Lantmäteriet · Soldata: SMHI STRÅNG
        {photoCredit && ' · Flygfoto © Esri, Maxar'}
      </div>

      <Loader open={loaderOpen} steps={steps} error={error} />
    </>
  );
}
