// The address field: suggests Swedish addresses while typing, so the analysis starts at the right house.
import { useEffect, useId, useRef, useState } from 'react';
import { suggest, type Suggestion } from '../lib/map/sources';
import type { Place } from '../lib/report';

type Props = { value: string; onChange: (v: string) => void; onPick: (p: Place) => void; busy?: boolean; large?: boolean; autoFocus?: boolean };

export function AddressSearch({ value, onChange, onPick, busy, large, autoFocus }: Props) {
  const [items, setItems] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const typed = useRef(false); // suggestions only follow typing, not a value set from outside
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  useEffect(() => {
    const q = value.trim();
    if (!typed.current || q.length < 3) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      suggest(q, ctl.signal).then(list => { setItems(list); setActive(-1); setOpen(true); }).catch(() => { /* typed on, or offline */ });
    }, 220);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [value]);

  const choose = (p: Place) => {
    typed.current = false;
    setOpen(false); setItems([]);
    onChange(p.label);
    inputRef.current?.blur();
    onPick(p);
  };
  const submit = () => {
    const q = value.trim();
    if (!q) return;
    const s = items[active] ?? (open ? items[0] : undefined);
    choose(s ? { label: s.label, lat: s.lat, lon: s.lon } : { label: q });
  };
  const shown = open && value.trim().length >= 3;

  return (
    <form className={'search' + (large ? ' large' : '')} role="search" onSubmit={e => { e.preventDefault(); submit(); }}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
      <input
        ref={inputRef}
        value={value}
        onChange={e => { typed.current = true; onChange(e.target.value); if (e.target.value.trim().length < 3) setOpen(false); }}
        onFocus={e => { e.target.select(); if (items.length) setOpen(true); }}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); setOpen(true); setActive(a => (a + 1) % items.length); }
          else if (e.key === 'ArrowUp' && items.length) { e.preventDefault(); setActive(a => (a <= 0 ? items.length - 1 : a - 1)); }
          else if (e.key === 'Escape') setOpen(false);
        }}
        placeholder="Din adress, t.ex. Storgatan 1, Lund"
        autoComplete="off" spellCheck={false} autoFocus={autoFocus} enterKeyHint="search"
        role="combobox" aria-label="Adress" aria-expanded={shown} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
      />
      <button className="btn" type="submit" disabled={busy}>{large ? 'Analysera taket' : 'Sök'}</button>
      {shown && (
        <ul className="suggest" id={listId} role="listbox">
          {items.length === 0 && <li className="none">Inga adresser hittades — tryck Enter för att söka ändå.</li>}
          {items.map((s, i) => (
            <li
              key={s.label} id={`${listId}-${i}`} role="option" aria-selected={i === active} className={i === active ? 'on' : ''}
              onMouseEnter={() => setActive(i)}
              onMouseDown={e => { e.preventDefault(); choose({ label: s.label, lat: s.lat, lon: s.lon }); }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                {s.house ? <><path d="M3 11.5 12 4l9 7.5" /><path d="M5.5 10v9.5h13V10" /></> : <><path d="M12 21s-6.5-5.6-6.5-10.5a6.5 6.5 0 0 1 13 0C18.500 15.4 12 21 12 21z" /><circle cx="12" cy="10.5" r="2.2" /></>}
              </svg>
              <span>{s.label}</span>
              {s.detail && <small>{s.detail}</small>}
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
