// The first screen: one question, one field.
import { useState } from 'react';
import { AddressSearch } from './AddressSearch';
import type { Place } from '../lib/report';

/** Neighbourhoods to try without typing an address (click any roof there). */
const EXAMPLES: Place[] = [
  { label: 'Mala, Hässleholm' },
  { label: 'Djursholm, Danderyd' },
  { label: 'Örgryte, Göteborg' },
];

export const SunMark = ({ size = 22 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
  </svg>
);

export function Landing({ onPick, last }: { onPick: (p: Place) => void; last: Place | null }) {
  const [q, setQ] = useState('');
  return (
    <main id="landing">
      <div className="landing-inner">
        <div className="brand"><SunMark /> Soltak</div>
        <h1>Lönar sig solceller på ditt tak?</h1>
        <p className="lead">
          Sök din adress. Soltak mäter taket med laser, räknar solen timme för timme med skuggor från träd
          och grannhus, och visar vad det ger i kronor.
        </p>
        <AddressSearch value={q} onChange={setQ} onPick={onPick} large autoFocus />
        <div className="examples">
          {last && <button type="button" className="chip-btn strong" onClick={() => onPick(last)}>Fortsätt: {last.label}</button>}
          <span>Eller titta på ett område:</span>
          {EXAMPLES.map(e => <button key={e.label} type="button" className="chip-btn" onClick={() => onPick(e)}>{e.label}</button>)}
        </div>
        <ul className="proof">
          <li><b>1 m laserdata</b><span>Takets form, lutning och varje träd från Lantmäteriet</span></li>
          <li><b>Tre års väder</b><span>Sol timme för timme från SMHI, med verkliga skuggor</span></li>
          <li><b>Svenska elpriser</b><span>Värdet räknat mot timpriser i ditt elområde</span></li>
        </ul>
        <p className="fine">Gratis, utan inloggning. En uppskattning — inte en offert.</p>
      </div>
    </main>
  );
}
