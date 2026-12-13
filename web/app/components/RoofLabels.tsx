// Numbers on the roof itself: each side's panels and yearly production, following the 3D view.
import { useEffect, useRef } from 'react';
import type { MapEngine, RoofSideLayout } from '../lib/map/engine';
import type { Estimate } from '../lib/map/estimate';

const n0 = (v: number) => Math.round(v).toLocaleString('sv-SE');

type Props = { engine: MapEngine | null; sides: RoofSideLayout[]; est: Estimate; hot: number | null };

export function RoofLabels({ engine, sides, est, hot }: Props) {
  const els = useRef(new Map<number, HTMLDivElement>());
  useEffect(() => {
    if (!engine) return;
    let raf = 0;
    const loop = () => {
      for (const [id, el] of els.current) {
        const at = engine.sideScreen(id);
        el.style.opacity = at ? '1' : '0';
        if (at) el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) translate(-50%, -50%)`;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [engine]);

  return (
    <div id="roof-labels" aria-hidden>
      {sides.map(sd => {
        const s = est.perSide.get(sd.id);
        if (!s?.panels) return null;
        return (
          <div
            key={sd.id} className={'roof-label' + (hot === sd.id ? ' hot' : '')}
            ref={el => { if (el) els.current.set(sd.id, el); else els.current.delete(sd.id); }}
          >
            <b>{n0(Math.round(s.kwh / 10) * 10)} kWh</b>
            <span>{s.panels} paneler</span>
          </div>
        );
      })}
    </div>
  );
}
