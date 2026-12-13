// The app: the start screen, then the 3D map of the searched place with the roof analysis beside it.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { call } from 'northstack';
import { LocalProjection, type OsmData, type Poly } from '../lib/map/geo';
import { MapEngine, type RoofSideLayout } from '../lib/map/engine';
import { fetchElevation, fetchImagery, fetchLaserTrees, fetchOSM, fetchSurface, geocode, type Elevation, type Imagery, type LaserTrees, type Surface } from '../lib/map/sources';
import { analyseRoof } from '../lib/map/solar';
import { zoneFromLat } from '../lib/map/prices';
import { PRESETS, estimate, presetDisabled, sameSet, type PresetId, type Settings } from '../lib/map/estimate';
import { loadLastPlace, loadPrefs, parseConfig, placeFromHash, placeToHash, saveLastPlace, savePrefs, type Place, type ReportConfig, type ReportSummary } from '../lib/report';
import { AddressSearch } from './AddressSearch';
import { Landing, SunMark } from './Landing';
import { Loader, type StepKey, type StepState } from './Loader';
import { NavControls } from './NavControls';
import { PrintReport } from './PrintReport';
import { RoofLabels } from './RoofLabels';
import { SolarPanel, type LaserState, type RoofView, type ShareState, type Sheet, type SolarState, type SunTime } from './SolarPanel';

type Loaded = { P: LocalProjection; data: OsmData; elev: Elevation | null; img: Imagery | null; laser: LaserTrees | null; surface: Surface | null; R: number };
type Building = { p: Poly; name: string; kind: string };
/** The house to analyse once the map is built: a point in local map metres, and a saved analysis to restore. */
type Target = { x: number; y: number; name: string; config: ReportConfig | null };

const RADIUS = 450; // 900 × 900 m neighbourhood: fast to load, covers the 150 m of shading around any house in the middle
const NO_STEPS: Record<StepKey, StepState> = { geo: '', osm: '', dem: '', img: '', build: '' };
const PANEL_WIDTH = 432; // the result panel and its margin on a wide screen (px)

export default function Hometown({ reportId }: { reportId?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const compassRef = useRef<SVGSVGElement>(null);
  const engineRef = useRef<MapEngine | null>(null);
  const [engine, setEngine] = useState<MapEngine | null>(null);
  const loadedRef = useRef<Loaded | null>(null);
  const placeRef = useRef<Required<Place> | null>(null);
  const loadId = useRef(0);
  const solarId = useRef(0);

  const [view, setView] = useState<'landing' | 'app'>(() => (reportId || placeFromHash(location.hash) ? 'app' : 'landing'));
  const [query, setQuery] = useState('');
  const [placeName, setPlaceName] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaderOpen, setLoaderOpen] = useState(false);
  const [steps, setSteps] = useState(NO_STEPS);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<ReportSummary | null>(null);
  const [photoCredit, setPhotoCredit] = useState(false);
  const [lastPlace, setLastPlace] = useState(loadLastPlace);

  // the roof analysis and what the visitor has chosen
  const [laser, setLaser] = useState<LaserState>('loading');
  const [solar, setSolar] = useState<SolarState>({ state: 'pick' });
  const [settings, setSettings] = useState<Settings>(() => ({ zone: 'SE3', ...loadPrefs() }));
  const [disabledPanels, setDisabledPanels] = useState<Set<number>>(() => new Set());
  const [undoCount, setUndoCount] = useState(0);
  const [roofView, setRoofView] = useState<RoofView>('panels');
  const [sun, setSun] = useState<SunTime>({ month: 6, hour: 13 });
  const [hoverSide, setHoverSide] = useState<number | null>(null);
  const [autoPicked, setAutoPicked] = useState(false);
  const [share, setShare] = useState<ShareState>({ state: 'idle' });
  const [sheet, setSheet] = useState<Sheet>('half');
  const [shot, setShot] = useState<string | null>(null);

  // the latest values, for callbacks the engine keeps
  const disabledRef = useRef(disabledPanels);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const undoStack = useRef<Set<number>[]>([]);

  const setStep = (k: StepKey, s: StepState) => setSteps(prev => ({ ...prev, [k]: s }));

  /** Switch panels. `undoable` makes the state before it one step back for Undo (a drag is one step). */
  const commitPanels = useCallback((next: Set<number>, undoable = true) => {
    if (undoable) { undoStack.current.push(disabledRef.current); if (undoStack.current.length > 60) undoStack.current.shift(); }
    else undoStack.current = [];
    setUndoCount(undoStack.current.length);
    disabledRef.current = next;
    setDisabledPanels(next);
    setShare(s => (s.state === 'idle' ? s : { state: 'idle' })); // a shared link no longer shows what is on screen
  }, []);

  const undo = useCallback(() => {
    const prev = undoStack.current.pop();
    if (!prev) return;
    setUndoCount(undoStack.current.length);
    disabledRef.current = prev;
    setDisabledPanels(prev);
  }, []);

  const analyzeBuilding = useCallback(async (b: Building, from?: Target) => {
    const eng = engineRef.current;
    if (!eng?.solarCtx?.surface) return;
    const id = ++solarId.current;
    const name = b.name || from?.name || (b.kind === 'House' || b.kind === 'Detached' ? 'Villa' : b.kind || 'Byggnad');
    eng.clearSolar();
    commitPanels(new Set(), false);
    setRoofView('panels');
    setAutoPicked(false);
    setSolar({ state: 'busy', name, step: 'Läser av taket i laserdatan' });
    setSheet('half');
    try {
      const result = await analyseRoof(eng.solarCtx, b.p, (step, f) => {
        if (id === solarId.current) setSolar({ state: 'busy', name, step, f });
      });
      if (id !== solarId.current) return;
      const cfg = from?.config ?? null;
      const tierId = cfg?.tierId ?? settingsRef.current.tierId;
      const layout = eng.showSolar(result, b.p, tierId === 'allblack');
      if (cfg) setSettings({ zone: cfg.zone, tierId: cfg.tierId, consumptionKwh: cfg.consumptionKwh, batteryKwh: cfg.batteryKwh });
      commitPanels(new Set(cfg ? cfg.disabled : layout?.defaultDisabled ?? []), false);
      setSolar({ state: 'done', name, result, layout });
      setAutoPicked(!!from && !cfg);
    } catch (e) {
      if (id === solarId.current) setSolar({ state: 'error', name, error: (e as Error).message });
    }
  }, [commitPanels]);

  const rebuild = useCallback((animate: boolean, target: Target | null) => {
    const L = loadedRef.current, eng = engineRef.current;
    if (!L || !eng) return;
    eng.build(L, animate);
    setPhotoCredit(!!L.img);
    setSolar({ state: 'pick' });
    if (!target?.config) setSettings(s => ({ ...s, zone: zoneFromLat(L.P.unproj(0, 0)[0]) }));
    if (!L.surface || !L.elev?.tm || !target) return;
    const b = eng.pickBuildingNear(target.x, target.y, 28);
    if (b) { eng.flyToBuilding(b.p); void analyzeBuilding(b, target); }
  }, [analyzeBuilding]);

  const load = useCallback(async (place: Place, config: ReportConfig | null = null) => {
    const label = place.label.trim();
    if (!label) return;
    const id = ++loadId.current;
    solarId.current++;
    setView('app'); setQuery(label); setPlaceName(label);
    setBusy(true); setLoaderOpen(true); setError(''); setSteps(NO_STEPS);
    setSaved(config?.summary ?? null);
    setSolar({ state: 'pick' }); setLaser('loading');
    let stage: StepKey = 'geo';
    try {
      setStep('geo', 'active');
      const [lat, lon] = place.lat !== undefined && place.lon !== undefined ? [place.lat, place.lon] : await geocode(label);
      if (id !== loadId.current) return;
      setStep('geo', 'done');
      const here = { label, lat, lon };
      placeRef.current = here;
      if (!reportId) { history.replaceState(null, '', placeToHash(here)); saveLastPlace(here); }
      const P = new LocalProjection(lat, lon), b = P.bbox(RADIUS);
      const at = config ? P.proj(config.building[0], config.building[1]) : [0, 0];
      // a street address (it has a number) or a saved analysis names one house; a town or area does not
      const target: Target | null = config || /\d/.test(label) ? { x: at[0], y: at[1], name: label.split(',')[0], config } : null;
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
      const hasLaser = (s: Surface | null | undefined) => (s && elev?.tm ? 'ready' : 'missing');
      const ready = laserDone ? await laserP : null;
      loadedRef.current = { P, data, elev, img, laser: ready?.trees ?? null, surface: ready?.surface ?? null, R: RADIUS };
      rebuild(true, target);
      if (laserDone) setLaser(hasLaser(ready?.surface));
      setStep('build', 'done');
      setTimeout(() => { if (id === loadId.current) setLoaderOpen(false); }, 220);

      if (!laserDone) {
        const got = await laserP;
        const L = loadedRef.current;
        if (id !== loadId.current || !L) return;
        if (got) { L.laser = got.trees; L.surface = got.surface; rebuild(false, target); }
        setLaser(hasLaser(got?.surface));
      }
    } catch (e) {
      if (id !== loadId.current) return;
      console.error(e);
      setStep(stage, 'fail');
      setError((e as Error).message || 'Något gick fel när data hämtades.');
    } finally {
      if (id === loadId.current) setBusy(false);
    }
  }, [rebuild, reportId]);

  // the engine, and what the URL asks for
  useEffect(() => {
    const eng = new MapEngine({ container: containerRef.current!, compass: compassRef.current as unknown as HTMLElement });
    eng.onSolarPick = b => { void analyzeBuilding(b); };
    eng.onPanelPaint = (pid, on, first) => {
      const next = new Set(disabledRef.current);
      if (on) next.delete(pid); else next.add(pid);
      commitPanels(next, true);
      if (!first) { undoStack.current.pop(); setUndoCount(undoStack.current.length); } // the whole drag is one step back
    };
    eng.onSideHover = setHoverSide;
    engineRef.current = eng;
    setEngine(eng);
    if (import.meta.env.DEV) (window as unknown as { hometown: MapEngine }).hometown = eng;
    if (reportId) {
      setLoaderOpen(true);
      call('reports.get', { id: reportId }).then(r => {
        const cfg = parseConfig(r.config);
        void load({ label: r.address, lat: r.lat, lon: r.lon }, cfg);
      }).catch(() => setError('Den sparade analysen hittades inte. Länken kan vara felskriven.'));
    } else {
      const place = placeFromHash(location.hash);
      if (place) void load(place);
    }
    return () => { loadId.current++; solarId.current++; eng.dispose(); engineRef.current = null; };
  }, [load, analyzeBuilding, commitPanels, reportId]);

  // keep the 3D view in step with the choices
  useEffect(() => { engineRef.current?.updatePanels(disabledPanels, settings.tierId === 'allblack'); }, [disabledPanels, settings.tierId]);
  useEffect(() => { engineRef.current?.setSunTime(sun.month, sun.hour); }, [sun]);
  useEffect(() => { engineRef.current?.setPanelsVisible(roofView === 'panels'); }, [roofView, solar]);
  useEffect(() => { engineRef.current?.highlightSide(hoverSide); }, [hoverSide]);
  useEffect(() => { savePrefs(settings); }, [settings]);

  // the map centres on what the panel leaves free
  const panelOpen = view === 'app' && solar.state !== 'pick';
  useEffect(() => {
    const apply = () => {
      const eng = engineRef.current;
      if (!eng) return;
      if (!panelOpen) eng.setInsets(0, 0);
      else if (matchMedia('(max-width: 720px)').matches) eng.setInsets(0, sheet === 'peek' ? 112 : Math.round(innerHeight * 0.5));
      else eng.setInsets(PANEL_WIDTH, 0);
    };
    apply();
    addEventListener('resize', apply);
    return () => removeEventListener('resize', apply);
  }, [panelOpen, sheet]);

  const clearSelection = useCallback(() => {
    solarId.current++;
    engineRef.current?.clearSolar();
    commitPanels(new Set(), false);
    setSolar({ state: 'pick' });
  }, [commitPanels]);

  // Esc leaves the roof, Ctrl/Cmd+Z takes back the last panel change
  useEffect(() => {
    if (solar.state === 'pick') return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
      if (e.key === 'Escape') clearSelection();
      else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [solar.state, clearSelection, undo]);

  const layout = solar.state === 'done' ? solar.layout : null;
  const est = useMemo(() => estimate(layout, disabledPanels, settings), [layout, disabledPanels, settings]);
  const activePreset = useMemo<PresetId | null>(
    () => (layout ? PRESETS.find(p => sameSet(presetDisabled(layout, p.id, settings), disabledPanels))?.id ?? null : null),
    [layout, disabledPanels, settings],
  );

  const toggleSide = (side: RoofSideLayout) => {
    const next = new Set(disabledPanels), anyOn = side.panels.some(p => !next.has(p.id));
    // switching a side on brings back its good spots, not the shaded or blocked ones
    for (const p of side.panels) if (anyOn || p.blocked) next.add(p.id); else next.delete(p.id);
    commitPanels(next);
  };

  const pick = (p: Place) => {
    if (reportId) location.assign('/' + placeToHash(p)); else void load(p);
  };
  const goHome = () => {
    if (reportId) return location.assign('/');
    loadId.current++; solarId.current++;
    history.replaceState(null, '', location.pathname);
    setBusy(false); setLoaderOpen(false); setError(''); setPlaceName('');
    setLastPlace(loadLastPlace());
    setView('landing');
  };

  const shareReport = async () => {
    const here = placeRef.current;
    if (solar.state !== 'done' || !here) return;
    setShare({ state: 'busy' });
    try {
      const config: ReportConfig = {
        v: 1, building: [solar.result.lat, solar.result.lon], ...settings, disabled: [...disabledPanels],
        summary: { panels: est.activePanels, kwp: est.econ.kwp, annualKwh: Math.round(est.annualKwh), annualValueSek: est.econ.annualValueSek, paybackYears: est.econ.paybackYears },
      };
      const { id } = await call('reports.create', { address: here.label, lat: here.lat, lon: here.lon, config });
      const link = `${location.origin}/rapport/${id}`;
      const copied = await navigator.clipboard.writeText(link).then(() => true, () => false);
      setShare({ state: 'done', link, copied });
    } catch (e) {
      console.error(e);
      setShare({ state: 'error' });
    }
  };
  const copyLink = () => {
    if (share.state !== 'done') return;
    const { link } = share;
    void navigator.clipboard.writeText(link).then(() => setShare({ state: 'done', link, copied: true }), () => { /* select and copy by hand */ });
  };

  const printReport = () => {
    setShot(engineRef.current?.screenshot('image/jpeg') ?? null);
    setTimeout(() => window.print(), 300); // after the picture is in the page
  };

  const saveImage = () => {
    const url = engineRef.current?.screenshot();
    if (!url) return;
    const a = document.createElement('a');
    a.download = 'soltak-' + (placeName || 'analys').replace(/[^\wåäöÅÄÖ-]+/g, '-') + '.png';
    a.href = url; a.click();
  };

  const app = view === 'app';
  return (
    <>
      <title>{app && placeName ? `${placeName} · Soltak` : 'Soltak — Solanalys för ditt tak'}</title>
      <div ref={containerRef} className="map-canvas" />

      <div id="chrome" hidden={!app}>
        <section id="top" className="surface">
          <button type="button" className="brand" onClick={goHome} title="Till startsidan"><SunMark size={20} /> Soltak</button>
          <AddressSearch value={query} onChange={setQuery} onPick={pick} busy={busy} />
        </section>

        <NavControls
          compassRef={compassRef}
          onNorth={() => engineRef.current?.resetNorth()}
          onZoomIn={() => engineRef.current?.zoom(0.6)}
          onZoomOut={() => engineRef.current?.zoom(1.6)}
          onHome={() => engineRef.current?.home()}
          onShot={saveImage}
        />

        {layout && roofView === 'panels' && <RoofLabels engine={engine} sides={layout.sides} est={est} hot={hoverSide} />}

        {!loaderOpen && (
          <SolarPanel
            s={solar} laser={laser} est={est}
            settings={settings} onSettings={patch => setSettings(s => ({ ...s, ...patch }))}
            onToggleSide={toggleSide}
            activePreset={activePreset} onPreset={id => { if (layout) commitPanels(presetDisabled(layout, id, settings)); }}
            view={roofView} onView={setRoofView}
            sun={sun} onSun={setSun}
            hoverSide={hoverSide} onHoverSide={setHoverSide}
            autoPicked={autoPicked} onConfirm={() => setAutoPicked(false)}
            canUndo={undoCount > 0} onUndo={undo}
            share={share} onShare={shareReport} onCopyLink={copyLink}
            onPrint={printReport} onClear={clearSelection}
            onNewSearch={() => document.querySelector<HTMLInputElement>('#top input')?.focus()}
            sheet={sheet} onSheet={setSheet}
          />
        )}

        <div id="attrib">
          © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>
          {' · '}Laserdata: Lantmäteriet · Soldata: SMHI
          {photoCredit && ' · Flygfoto © Esri, Maxar'}
        </div>

        <Loader open={loaderOpen} place={placeName || 'Sparad analys'} steps={steps} error={error} saved={saved} onBack={() => { if (loadedRef.current && !reportId) setLoaderOpen(false); else goHome(); }} />
      </div>

      {!app && <Landing onPick={pick} last={lastPlace} />}

      {solar.state === 'done' && (
        <PrintReport
          name={solar.name} place={placeName} shot={shot} link={share.state === 'done' ? share.link : null}
          r={solar.result} layout={layout} est={est} settings={settings}
        />
      )}
    </>
  );
}
