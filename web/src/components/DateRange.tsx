import { useEffect, useRef, useState } from 'react';
import { addDays, fmtDate, todayIso } from '../lib';
import { Icon } from './Icon';

export type Range = { from: string; to: string };

export function presets(): { label: string; range: Range }[] {
  const t = todayIso();
  const monthStart = `${t.slice(0, 8)}01`;
  const lastMonthEnd = addDays(monthStart, -1);
  const lastMonthStart = `${lastMonthEnd.slice(0, 8)}01`;
  const monthEnd = addDays(`${addDays(monthStart, 32).slice(0, 8)}01`, -1);
  return [
    { label: 'Today', range: { from: t, to: t } },
    { label: 'Yesterday', range: { from: addDays(t, -1), to: addDays(t, -1) } },
    { label: 'Last 7 days', range: { from: addDays(t, -6), to: t } },
    { label: 'This month', range: { from: monthStart, to: monthEnd } },
    { label: 'Last month', range: { from: lastMonthStart, to: lastMonthEnd } },
    { label: 'Last 90 days', range: { from: addDays(t, -89), to: t } },
  ];
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEK = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

/** First day of the month that is `n` months after the month of `iso`. */
function monthStart(iso: string, n = 0): string {
  const [y, m] = iso.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 10);
}

function Month({ start, from, to, hover, today, onPick, onHover }: {
  start: string; from: string; to: string; hover: string; today: string;
  onPick: (d: string) => void; onHover: (d: string) => void;
}) {
  const [y, m] = start.split('-').map(Number);
  const lead = (new Date(`${start}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday first
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(lead).fill(null)];
  for (let d = 1; d <= days; d++) cells.push(addDays(start, d - 1));
  const lo = from && to ? from : from && hover ? (hover < from ? hover : from) : from;
  const hi = from && to ? to : from && hover ? (hover < from ? from : hover) : from;
  return (
    <div className="cal-month">
      <div className="cal-title">{MONTHS[m - 1]} {y}</div>
      <div className="cal-grid">
        {WEEK.map((w) => <span key={w} className="cal-wd">{w}</span>)}
        {cells.map((d, i) =>
          d ? (
            <button
              key={d}
              type="button"
              className={[
                'cal-day',
                d === lo || d === hi ? 'edge' : '',
                lo && hi && d > lo && d < hi ? 'in' : '',
                d === lo ? 'lo' : '',
                d === hi ? 'hi' : '',
                d === today ? 'today' : '',
              ].join(' ')}
              onClick={() => onPick(d)}
              onMouseEnter={() => onHover(d)}
              aria-label={fmtDate(d)}
              aria-pressed={d >= lo && d <= hi}
            >
              {Number(d.slice(8))}
            </button>
          ) : <span key={`e${i}`} />,
        )}
      </div>
    </div>
  );
}

/** Presets plus one calendar: click the start date, then the end date. */
export function DateRange({ value, onChange, children, compact }: { value: Range; onChange: (r: Range) => void; children?: React.ReactNode; compact?: boolean /* only the calendar button */ }) {
  const list = presets();
  const active = list.find((p) => p.range.from === value.from && p.range.to === value.to)?.label;
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(monthStart(value.from));
  const [start, setStart] = useState(''); // first click, waiting for the end date
  const [hover, setHover] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const today = todayIso();

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, [open]);

  const toggle = () => {
    if (!open) { setView(monthStart(value.from)); setStart(''); setHover(''); }
    setOpen(!open);
  };

  const pick = (d: string) => {
    if (!start) { setStart(d); return; }
    const r = d < start ? { from: d, to: start } : { from: start, to: d };
    setStart('');
    onChange(r);
    setOpen(false);
  };

  const shownFrom = start || value.from;
  const shownTo = start ? '' : value.to;

  return (
    <div className={compact ? 'daterange dr-compact' : 'daterange'} role="group" aria-label="Date range">
      {compact ? null : <div className="presets">
        {list.map((p) => (
          <button key={p.label} className={active === p.label ? 'chip on' : 'chip'} onClick={() => onChange(p.range)}>
            {p.label}
          </button>
        ))}
      </div>}
      {children}
      <div className="cal-wrap" ref={box}>
        <button className={open ? 'cal-trigger open' : 'cal-trigger'} onClick={toggle} aria-expanded={open} aria-haspopup="dialog">
          <Icon name="calendar" size={16} />
          {value.from.slice(0, 4) === value.to.slice(0, 4) ? fmtDate(value.from).replace(/ \d{4}$/, '') : fmtDate(value.from)} – {fmtDate(value.to)}
        </button>
        {open ? (
          <div className="cal-pop" role="dialog" aria-label="Pick start and end date">
            <div className="cal-head">
              <button type="button" className="icon-btn cal-nav prev" onClick={() => setView(monthStart(view, -1))} aria-label="Previous month">
                <Icon name="chevron" size={16} />
              </button>
              <span className="cal-hint">{start ? `From ${fmtDate(start)}: now pick the end date` : 'Pick the start date, then the end date'}</span>
              <button type="button" className="icon-btn cal-nav" onClick={() => setView(monthStart(view, 1))} aria-label="Next month">
                <Icon name="chevron" size={16} />
              </button>
            </div>
            <div className="cal-months" onMouseLeave={() => setHover('')}>
              {[0, 1].map((n) => (
                <Month key={n} start={monthStart(view, n)} from={shownFrom} to={shownTo} hover={hover} today={today} onPick={pick} onHover={setHover} />
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
