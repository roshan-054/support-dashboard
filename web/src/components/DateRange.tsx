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

function Month({ start, from, to, hover, today, counts, onPick, onHover }: {
  start: string; from: string; to: string; hover: string; today: string; counts?: Map<string, number>;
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
                counts && !counts.has(d) ? 'none' : '',
              ].join(' ')}
              title={counts ? `${counts.get(d) ?? 0} in the list` : undefined}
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

/** "1 Dec – 22 Dec 2026", or one date when both ends are the same day. */
export function rangeText(r: Range): string {
  if (r.from === r.to) return fmtDate(r.from);
  return `${r.from.slice(0, 4) === r.to.slice(0, 4) ? fmtDate(r.from).replace(/ \d{4}$/, '') : fmtDate(r.from)} – ${fmtDate(r.to)}`;
}

/** A button with one month calendar under it: click the first day, then the last day. */
function CalendarPick({ value, onChange, text, counts, onAll, className }: {
  value: Range | null; onChange: (r: Range) => void; text: string;
  counts?: Map<string, number>; // rows per day; days without rows are dimmed
  onAll?: () => void;           // shows an "All dates" button
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const today = todayIso();
  const [view, setView] = useState(today);
  const [start, setStart] = useState(''); // first click, waiting for the last day
  const [hover, setHover] = useState('');
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, [open]);

  const toggle = () => {
    if (!open) {
      const latest = counts ? [...counts.keys()].sort().pop() : undefined;
      // open on the month people are most likely to pick from: this month when the range covers it
      const v = value ? (value.from <= today && value.to >= today ? today : value.to) : latest ?? today;
      setView(monthStart(v)); setStart(''); setHover('');
    }
    setOpen(!open);
  };
  const pick = (d: string) => {
    if (!start) { setStart(d); return; }
    setStart('');
    onChange(d < start ? { from: d, to: start } : { from: start, to: d });
    setOpen(false);
  };
  const [y, m] = view.split('-').map(Number);

  return (
    <div className={`cal-wrap${className ? ` ${className}` : ''}`} ref={box}>
      <button type="button" className={open ? 'cal-trigger open' : 'cal-trigger'} onClick={toggle} aria-expanded={open} aria-haspopup="dialog">
        <Icon name="calendar" size={16} />
        {text}
      </button>
      {open ? (
        <div className="cal-pop" role="dialog" aria-label="Pick the first and last day">
          <div className="cal-head">
            <button type="button" className="icon-btn cal-nav prev" onClick={() => setView(monthStart(view, -1))} aria-label="Previous month">
              <Icon name="chevron" size={16} />
            </button>
            <span className="cal-title">{MONTHS[m - 1]} {y}</span>
            <button type="button" className="icon-btn cal-nav" onClick={() => setView(monthStart(view, 1))} aria-label="Next month">
              <Icon name="chevron" size={16} />
            </button>
          </div>
          <div onMouseLeave={() => setHover('')}>
            <Month start={monthStart(view)} from={start || value?.from || ''} to={start ? '' : value?.to ?? ''} hover={start ? hover : ''} today={today} counts={counts} onPick={pick} onHover={setHover} />
          </div>
          <div className="cal-foot">
            <span className="cal-hint">{start ? `From ${fmtDate(start)}. Now click the last day.` : 'Click the first day, then the last day.'}</span>
            {onAll ? <button type="button" className="link-btn" onClick={() => { onAll(); setOpen(false); }}>All dates</button> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Presets plus one calendar for a custom range. */
export function DateRange({ value, onChange, children, compact }: { value: Range; onChange: (r: Range) => void; children?: React.ReactNode; compact?: boolean /* only the calendar button */ }) {
  const list = presets();
  const active = list.find((p) => p.range.from === value.from && p.range.to === value.to)?.label;
  return (
    <div className={compact ? 'daterange dr-compact' : 'daterange'} role="group" aria-label="Date range">
      {compact ? null : <div className="presets">
        {list.map((p) => (
          <button key={p.label} className={active === p.label ? 'chip on' : 'chip'} onClick={() => onChange(p.range)}>
            {p.label}
          </button>
        ))}
      </div>}
      <CalendarPick value={value} onChange={onChange} text={rangeText(value)} className={!compact && !active ? 'custom' : undefined} />
      {children}
    </div>
  );
}

/** Date filter for a list: all dates, one day or a custom range, picked in one calendar. */
export function ListDates({ label, days, value, onChange }: { label: string; days: (string | null)[]; value: Range | null; onChange: (r: Range | null) => void }) {
  const counts = new Map<string, number>();
  for (const d of days) if (d) counts.set(d, (counts.get(d) ?? 0) + 1);
  const n = value ? days.filter((d) => inRange(d, value)).length : days.length;
  return (
    <div className="daterange dr-compact list-dates" role="group" aria-label={label}>
      <span>{label}</span>
      <CalendarPick value={value} onChange={onChange} text={`${value ? rangeText(value) : 'All dates'} (${n.toLocaleString('en-IN')})`} counts={counts} onAll={() => onChange(null)} />
    </div>
  );
}

export function inRange(d: string | null | undefined, r: Range | null): boolean {
  return !r || (!!d && d >= r.from && d <= r.to);
}
