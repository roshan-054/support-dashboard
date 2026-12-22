import { fmtNum } from '../lib';
import { Icon } from './Icon';

export type Tone = 'neutral' | 'prepaid' | 'cod' | 'good' | 'warn' | 'bad';

/** Mini bar chart of a daily series (last 14 points), coloured by the tile's tone. */
function Sparkbars({ series }: { series: number[] }) {
  const pts = series.slice(-14);
  if (pts.length < 2) return null;
  const max = Math.max(1, ...pts);
  const w = 5, gap = 3, h = 34;
  return (
    <svg className="spark" width={pts.length * (w + gap) - gap} height={h} aria-hidden="true">
      {pts.map((v, i) => {
        const bh = Math.max(2, Math.round((v / max) * h));
        return <rect key={i} x={i * (w + gap)} y={h - bh} width={w} height={bh} rx={1.5} />;
      })}
    </svg>
  );
}

export function Kpi(props: { label: string; value: number; display?: string; tone?: Tone; note?: string; series?: number[]; title?: string; onClick?: () => void }) {
  const { label, value, tone = 'neutral', note, series } = props;
  return (
    <div className={`kpi kpi-${tone}${props.onClick ? ' kpi-click' : ''}`} title={props.title} {...(props.onClick ? clickProps({ label, value, onClick: props.onClick }) : {})}>
      <div className="kpi-label">{label}{props.onClick ? <Icon name="chevron" size={14} /> : null}</div>
      <div className="kpi-main">
        <div className="kpi-value">{props.display ?? fmtNum(value)}</div>
        {series ? <Sparkbars series={series} /> : null}
      </div>
      {note ? <div className="kpi-note">{note}</div> : null}
    </div>
  );
}

export function KpiRow({ children }: { children: React.ReactNode }) {
  return <div className="kpis">{children}</div>;
}

type Item = { label: string; value: number; tone?: Tone; note?: string; onClick?: () => void; noBar?: boolean; small?: boolean; sep?: boolean; code?: string; text?: string };

/** One compact card for a group of related numbers, with an optional share bar. */
/** extra: a smaller row under the bar that splits one figure, e.g. not processed by confirmation status. */
/** row: the usual card. strip: one of the Order processing cards. All of them share one layout (title and
 *  main figure, share bar, then one line per figure) so the lines match up across the row. Any split
 *  (small items) is a list on the right. code: the team's short name for a figure. text: shown instead of the value. */
export type KpiLayout = 'row' | 'strip';

function clickProps(it: Item) {
  return it.onClick ? { role: 'button', tabIndex: 0, title: 'See these orders', onClick: it.onClick, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); it.onClick?.(); } } } : {};
}

function Bar({ items }: { items: Item[] }) {
  const parts = items.slice(1).filter((p) => !p.noBar);
  if (!(items[0]?.value > 0)) return null;
  return (
    <div className="kbar" role="img" aria-label={parts.map((p) => `${p.label} ${p.value}`).join(', ')}>
      {parts.map((p) => (p.value > 0 ? <span key={p.label} className={`kpi-${p.tone ?? 'neutral'}`} style={{ flexGrow: p.value }} title={`${p.label}: ${fmtNum(p.value)}`} /> : null))}
    </div>
  );
}

export function KpiGroup(props: { title: string; tone?: Tone; items: Item[]; bar?: boolean; extra?: { title: string; items: Item[] }; layout?: KpiLayout; splitTitle?: string; icon?: string; hero?: boolean }) {
  if ((props.layout ?? 'row') === 'row') return <KpiGroupRow {...props} />;
  const { title, tone = 'neutral', items, bar } = props;
  const [main, ...rest] = items;
  const big = rest.filter((it) => !it.small);
  const split = rest.filter((it) => it.small);
  const line = (it: Item, share: boolean) => (
    <div key={it.label} className={`ks-line${it.onClick ? ' kitem-click' : ''} kpi-${it.tone ?? 'neutral'}`} {...clickProps(it)} title={it.onClick ? 'See these orders' : undefined}>
      <span className="ks-dot" />
      <span className="ks-label">{it.label}{it.code ? <small>{it.code}</small> : null}</span>
      <b>{it.text ?? fmtNum(it.value)}</b>
      {share && it.note ? <span className="ks-share">{it.note}</span> : null}
    </div>
  );
  return (
    <div className={`kgroup kg-strip kpi-${tone}${props.hero ? ' kg-hero' : ''}${split.length ? ' kg-has-split' : ''}`}>
      <div className="ks-main">
        <div className="kgroup-head">
          {props.icon ? <span className="kg-ic"><Icon name={props.icon} size={16} /></span> : null}
          <div className="kg-title">
            <span className="kpi-label">{title}</span>
            {main.note ? <span className="kitem-note">{main.note}</span> : null}
          </div>
          <div className={`kitem kitem-main${main.onClick ? ' kitem-click' : ''} kpi-${tone}`} {...clickProps(main)} aria-label={`${main.label} ${fmtNum(main.value)}`}>
            <div className="kitem-value">{fmtNum(main.value)}</div>
          </div>
        </div>
        {bar ? <Bar items={items} /> : null}
        <div className="ks-lines">{big.map((it) => line(it, true))}</div>
      </div>
      {split.length ? (
        <div className="ks-split">
          {props.splitTitle ? <div className="ks-split-title">{props.splitTitle}</div> : null}
          <div className="ks-lines">{split.map((it) => line(it, false))}</div>
        </div>
      ) : null}
    </div>
  );
}

function KpiGroupRow({ title, tone = 'neutral', items, bar, extra }: { title: string; tone?: Tone; items: Item[]; bar?: boolean; extra?: { title: string; items: Item[] } }) {
  const parts = items.slice(1).filter((p) => !p.noBar);
  const total = items[0]?.value ?? 0;
  return (
    <div className={`kgroup kpi-${tone}`}>
      <div className="kgroup-head">
        <span className="kpi-label">{title}</span>
      </div>
      <div className="kgroup-items">
        {items.map((it, i) => (
          <div
            key={it.label}
            className={`kitem${i === 0 ? ' kitem-main' : ''}${it.small ? ' kitem-sub' : ''}${it.sep ? ' kitem-sep' : ''}${it.onClick ? ' kitem-click' : ''} kpi-${it.tone ?? (i === 0 ? tone : 'neutral')}`}
            {...(it.onClick ? { role: 'button', tabIndex: 0, title: 'See these orders', onClick: it.onClick, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); it.onClick?.(); } } } : {})}
          >
            <div className="kitem-label">{it.label}</div>
            <div className="kitem-value">{fmtNum(it.value)}</div>
            {it.note ? <div className="kitem-note">{it.note}</div> : null}
          </div>
        ))}
      </div>
      {bar && total > 0 ? (
        <div className="kbar" role="img" aria-label={parts.map((p) => `${p.label} ${p.value}`).join(', ')}>
          {parts.map((p) => (p.value > 0 ? <span key={p.label} className={`kpi-${p.tone ?? 'neutral'}`} style={{ flexGrow: p.value }} title={`${p.label}: ${fmtNum(p.value)}`} /> : null))}
        </div>
      ) : null}
      {extra && extra.items.length ? (
        <div className="kgroup-extra">
          <div className="kgroup-extra-title">{extra.title}</div>
          <div className="kgroup-extra-items">
            {extra.items.map((it) => (
              <div
                key={it.label}
                className={`kx${it.onClick ? ' kitem-click' : ''} kpi-${it.tone ?? 'neutral'}`}
                {...(it.onClick ? { role: 'button', tabIndex: 0, title: 'See these orders', onClick: it.onClick, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); it.onClick?.(); } } } : {})}
              >
                <span className="kx-label">{it.label}</span>
                <span className="kx-value">{fmtNum(it.value)}</span>
                {it.note ? <span className="kx-note">{it.note}</span> : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function KpiGroups({ children, wideMiddle, wideLast, fit, four, layout }: { children: React.ReactNode; wideMiddle?: boolean; wideLast?: boolean; fit?: boolean; four?: boolean; layout?: KpiLayout }) {
  if (layout === 'strip') return <div className="kgroups kgroups-strip">{children}</div>;
  return <div className={`kgroups${wideMiddle ? ' kgroups-mid' : ''}${wideLast ? ' kgroups-last' : ''}${fit ? ' kgroups-fit' : ''}${four ? ' kgroups-4' : ''}`}>{children}</div>;
}
