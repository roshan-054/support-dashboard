import { useState } from 'react';
import type { DashboardData, ReturnLine, ReturnsReport } from '../api';
import { DataTable, type Col } from '../components/Table';
import { Icon } from '../components/Icon';
import { Kpi, KpiRow } from '../components/Kpi';
import { fmtDate, pct } from '../lib';
import { CallDoneTag, OrderFlags, flagsCsv, orderFlags, useCallDone, useMasterNames, useOrderAddr, useOrderSkus, useOrderTags, productName } from '../components/OrderTags';

/** What the returned-orders list is filtered to, picked by clicking a number in a card above it. */
type Pick = { kind: 'partner' | 'date' | 'product' | 'tag' | 'area'; value: string; label: string } | null;
type Issue = 'issues' | 'damaged' | 'wrong' | 'lost';
type AreaMode = 'state' | 'city' | 'pincode';
/** A pincode with this many returns or more in the range is a high-RTO area. */
const HIGH_RTO_MIN = 2;

const TAG_GROUPS = ['Bad address', 'AiSensy confirmed', 'Both tags', 'Call done', 'No tag'] as const;
/** One group per return, so the rows add up to the total returns. */
function tagGroup(tags: string[] | undefined, called: boolean): string {
  const f = orderFlags(tags).map((x) => x.label);
  const bad = f.includes('Bad address');
  const ai = f.includes('AiSensy confirmed');
  return bad && ai ? 'Both tags' : bad ? 'Bad address' : ai ? 'AiSensy confirmed' : called ? 'Call done' : 'No tag';
}

function scrollTo(id: string) {
  requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
}

function matches(r: ReturnLine, p: Pick) {
  if (!p) return true;
  if (p.kind === 'partner') return r.partner === p.value;
  if (p.kind === 'date') return r.return_date === p.value;
  return (r.product ?? r.sku ?? 'Unknown') === p.value;
}

export function Logistics({ data }: { data: DashboardData }) {
  const ret = data.returns;
  if (!ret || !ret.source) return <OldLogistics data={data} waiting={!ret} />;
  return <Returns data={data} ret={ret} />;
}

function Returns({ data, ret }: { data: DashboardData; ret: ReturnsReport }) {
  const [pick, setPick] = useState<Pick>(null);
  const [areaMode, setAreaMode] = useState<AreaMode>('state');
  const [win, setWin] = useState<{ title: string; show: 'all' | Issue } | null>(null); // list opened from a card at the top
  const choose = (p: NonNullable<Pick>) => {
    setPick((cur) => (cur && cur.kind === p.kind && cur.value === p.value ? null : p));
    scrollTo('returned-orders');
  };
  // Returns that can't be tied to a courier (order ID not in the warehouse sheet) are left out everywhere.
  const known = ret.list.filter((r) => r.partner !== 'Unknown');
  const isDamaged = (r: ReturnLine) => (r.damage ?? '').toLowerCase() === 'yes' || /damage/i.test(r.return_status ?? '');
  const isWrong = (r: ReturnLine) => /wrong/i.test(`${r.return_status ?? ''} ${r.remark ?? ''}`);
  const isLost = (r: ReturnLine) => /lost|not deliver/i.test(r.return_status ?? '');
  const k = {
    returns: known.length,
    cod: known.filter((r) => r.payment_type === 'COD').length,
    prepaid: known.filter((r) => r.payment_type === 'Prepaid').length,
    damaged: known.filter(isDamaged).length,
    wrong: known.filter(isWrong).length,
    lost: known.filter(isLost).length,
  };
  const issue: Record<Issue, (r: ReturnLine) => boolean> = { issues: (r) => isDamaged(r) || isWrong(r), damaged: isDamaged, wrong: isWrong, lost: isLost };
  const processed = ret.partners.reduce((n, r) => n + r.processed, 0);
  const shownProcessed = ret.partners.filter((r) => r.partner !== 'Unknown').reduce((n, r) => n + r.processed, 0); // share % of the table's Grand total
  const partners = ret.partners
    .filter((r) => r.partner !== 'Unknown')
    .map((r) => ({ ...r, share: shownProcessed ? pct(r.processed, shownProcessed) : '—', rto_pct: r.processed ? pct(r.returns_in_range, r.processed) : '—' }));
  const retTags = useOrderTags(known.map((r) => r.order_key));
  const retCalls = useCallDone(known.map((r) => r.order_key));
  const groupOf = (r: ReturnLine) => tagGroup(r.order_key ? retTags.get(r.order_key) : undefined, !!(r.order_key && retCalls.has(r.order_key)));
  const callOf = (r: ReturnLine) => (r.order_key ? retCalls.get(r.order_key) : undefined);
  const retAddr = useOrderAddr(known.map((r) => r.order_key));
  const master = useMasterNames();
  const retSkus = useOrderSkus(known.map((r) => r.order_key));
  const nameOf = (r: ReturnLine) => productName(master, r.sku, r.order_key ? retSkus.get(r.order_key) : undefined, r.product);
  const addrOf = (r: ReturnLine) => (r.order_key ? retAddr.get(r.order_key) : undefined);
  const areaOf = (r: ReturnLine, m: AreaMode) => {
    const a = addrOf(r);
    const v = m === 'state' ? a?.state : m === 'city' ? a?.city : a?.pincode;
    return v && v.trim() ? v.trim() : 'Unknown';
  };
  const pinCount = new Map<string, number>();
  for (const r of known) { const p = areaOf(r, 'pincode'); if (p !== 'Unknown') pinCount.set(p, (pinCount.get(p) ?? 0) + 1); }
  const highRto = (pin: string) => (pinCount.get(pin) ?? 0) >= HIGH_RTO_MIN;
  const areaRows = (() => {
    const m = new Map<string, ReturnLine[]>();
    for (const r of known) { const k = areaOf(r, areaMode); m.set(k, [...(m.get(k) ?? []), r]); }
    return [...m].map(([area, rows]) => {
      const a = rows.map(addrOf).find(Boolean);
      const where = areaMode === 'pincode' && area !== 'Unknown' ? [a?.city, a?.state].filter(Boolean).join(', ') : areaMode === 'city' && area !== 'Unknown' ? a?.state ?? '' : '';
      return { area, where, returns: rows.length, cod: rows.filter((r) => r.payment_type === 'COD').length, share: known.length ? pct(rows.length, known.length) : '—' };
    }).sort((x, y) => (x.area === 'Unknown' ? 1 : y.area === 'Unknown' ? -1 : y.returns - x.returns || x.area.localeCompare(y.area)));
  })();
  const haveAddr = [...retAddr.values()].some((a) => a.state || a.city || a.pincode);
  const list = known.filter((r) => (pick?.kind === 'tag' ? groupOf(r) === pick.value : pick?.kind === 'area' ? `${pick.value.split(':')[0]}:${areaOf(r, pick.value.split(':')[0] as AreaMode)}` === pick.value : matches(r, pick)));
  const byTag = TAG_GROUPS.map((g) => {
    const rows = known.filter((r) => groupOf(r) === g);
    const n = rows.length;
    return { tag: g, returns: n, cod: rows.filter((r) => r.payment_type === 'COD').length, share: known.length ? pct(n, known.length) : '—' };
  });

  type ListRow = ReturnLine & { flags: string } & Record<string, unknown>;
  const toRows = (rows: ReturnLine[]) => rows.map((r) => ({ ...r, product: nameOf(r), flags: groupOf(r) === 'Call done' ? 'Call done' : flagsCsv(r.order_key ? retTags.get(r.order_key) : undefined) })) as ListRow[];
  const rowClass = (r: ListRow) => (r.remark || /wrong|damage|lost/i.test(`${r.return_status ?? ''} ${r.damage === 'Yes' ? 'damage' : ''}`) ? 'has-remark' : undefined);
  const listCols: Col<ListRow>[] = [
    { key: 'return_date', label: 'Return date', render: (r) => fmtDate(r.return_date) },
    { key: 'order_id', label: 'Order ID' },
    { key: 'flags', label: 'Shopify tags', render: (r) => { const c = callOf(r); return groupOf(r) === 'Call done' && c ? <CallDoneTag call={c} /> : <OrderFlags tags={r.order_key ? retTags.get(r.order_key) : undefined} />; }, csv: (r) => r.flags },
    { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date) },
    { key: 'partner', label: 'Courier' },
    { key: 'pincode', label: 'Pincode', render: (r) => { const p = areaOf(r, 'pincode'); return p === 'Unknown' ? '—' : <span className="area-cell">{p}{highRto(p) ? <span className="tag tag-bad" title={`${pinCount.get(p)} returns from this pincode in this range`}><span aria-hidden="true">!</span>High RTO</span> : null}</span>; }, csv: (r) => { const p = areaOf(r, 'pincode'); return p === 'Unknown' ? '' : p + (highRto(p) ? ' (High RTO)' : ''); } },
    { key: 'payment_type', label: 'Payment', render: (r) => r.payment_type ?? '—' },
    { key: 'product', label: 'Product', render: (r) => <span title={r.sku ? `SKU ${r.sku}` : undefined}>{nameOf(r) ?? '—'}</span>, csv: (r) => nameOf(r) },
    { key: 'qty', label: 'Qty', num: true },
    { key: 'tracking_id', label: 'Tracking ID' },
    { key: 'return_status', label: 'Return status' },
    { key: 'damage', label: 'Damaged' },
    { key: 'remark', label: 'Remark', remark: true },
  ];
  const winRows = win ? (win.show === 'all' ? known : known.filter(issue[win.show])) : [];

  return (
    <>
      <KpiRow>
        <Kpi label="Orders processed" value={processed} tone="good" note={`${ret.partners.filter((p) => p.processed).length} logistic partners, by processed date`} />
        <Kpi label="Returns received" value={k.returns} tone="bad" note={`by return date · ${k.cod} COD · ${k.prepaid} prepaid`} onClick={() => setWin({ title: 'Returns received', show: 'all' })} />
        <Kpi label="RTO %" value={0} display={processed ? pct(k.returns, processed) : '—'} tone="warn" note="returns received ÷ orders processed, same dates" />
        <Kpi label="Damaged or wrong" value={known.filter(issue.issues).length} tone="neutral" note={`${k.damaged} damaged · ${k.wrong} wrong return · ${k.lost} lost`} onClick={() => setWin({ title: 'Damaged or wrong returns', show: 'issues' })} />
      </KpiRow>
      <div className="logi-cards">
        <div className="compact">
        <DataTable
          title="Logistic partner record"
          rows={partners}
          totals
          onCellClick={(r) => choose({ kind: 'partner', value: r.partner, label: r.partner })}
          selected={(r, col) => col === 'partner' && pick?.kind === 'partner' && pick.value === r.partner}
          csvName="logistic-partners.csv"
          cols={[
            { key: 'partner', label: 'Logistic partner' },
            { key: 'processed', label: 'Processed', num: true, heat: 'orange' },
            { key: 'share', label: 'Share %', num: true, sum: false, render: (r) => r.share, sortValue: (r) => r.processed, csv: (r) => r.share },
            { key: 'returns_in_range', label: 'Returns', num: true, heat: 'blue' },
            { key: 'rto_pct', label: 'RTO %', num: true, sum: false, render: (r) => r.rto_pct },
          ]}
        />
        </div>
        <div className="compact">
        <DataTable
          title="RTO by Shopify tag"
          subtitle="Untagged returns found in the call sheet show as Call done. Click to filter."
          rows={byTag}
          totals
          onCellClick={(r) => choose({ kind: 'tag', value: r.tag, label: r.tag })}
          selected={(r, col) => col === 'tag' && pick?.kind === 'tag' && pick.value === r.tag}
          csvName="rto-by-tag.csv"
          cols={[
            { key: 'tag', label: 'Shopify tag' },
            { key: 'returns', label: 'Returns', num: true, heat: 'blue' },
            { key: 'cod', label: 'COD', num: true },
            { key: 'share', label: '% of returns', num: true, sum: false, render: (r) => r.share },
          ]}
        />
        </div>
        <div className="compact">
        <DataTable
          title="Returns by area"
          subtitle={haveAddr ? `From the Shopify shipping address. Pincodes with ${HIGH_RTO_MIN} or more returns in this range are marked High RTO.` : 'City, state and pincode fill in from Shopify within a few minutes. If this stays Unknown, check Settings › Data sync.'}
          chips={(['state', 'city', 'pincode'] as AreaMode[]).map((m) => (
            <button key={m} className={`chip${areaMode === m ? ' on' : ''}`} onClick={() => setAreaMode(m)}>{m === 'state' ? 'State' : m === 'city' ? 'City' : 'Pincode'}</button>
          ))}
          rows={areaRows}
          totals
          pageSize={10}
          onCellClick={(r) => choose({ kind: 'area', value: `${areaMode}:${r.area}`, label: r.area })}
          selected={(r, col) => col === 'area' && pick?.kind === 'area' && pick.value === `${areaMode}:${r.area}`}
          csvName={`returns-by-${areaMode}.csv`}
          cols={[
            { key: 'area', label: areaMode === 'state' ? 'State' : areaMode === 'city' ? 'City' : 'Pincode', render: (r) => (
              <span className="area-cell">{r.area}{areaMode === 'pincode' && r.area !== 'Unknown' && highRto(r.area) ? <span className="tag tag-bad" title={`${r.returns} returns from this pincode in this range`}><span aria-hidden="true">!</span>High RTO</span> : null}</span>
            ) },
            ...(areaMode === 'state' ? [] : [{ key: 'where' as const, label: areaMode === 'pincode' ? 'City, state' : 'State', sum: false as const }]),
            { key: 'returns', label: 'Returns', num: true, heat: 'blue' },
            ...(areaMode === 'pincode' ? [] : [{ key: 'cod' as const, label: 'COD', num: true }]),
            { key: 'share', label: '% of returns', num: true, sum: false, render: (r) => r.share },
          ]}
        />
        </div>
      </div>

      {win ? (
        <DataTable
          key={win.title}
          title={win.title}
          subtitle={`${winRows.length} ${winRows.length === 1 ? 'return' : 'returns'} received in this range. Search, or download as CSV.`}
          chips={win.show === 'all' ? undefined : ([['issues', 'Damaged or wrong'], ['damaged', 'Damaged'], ['wrong', 'Wrong return'], ['lost', 'Lost']] as [Issue, string][]).map(([v, label]) => (
            <button key={v} className={`chip${win.show === v ? ' on' : ''}`} aria-pressed={win.show === v} onClick={() => setWin({ ...win, show: v })}>{label} ({known.filter(issue[v]).length})</button>
          ))}
          rows={toRows(winRows)}
          cols={listCols}
          search
          startFull
          onClose={() => setWin(null)}
          rowClass={rowClass}
          empty="No returns here."
          csvName={`${win.show === 'all' ? 'returns-received' : `returns-${win.show}`}.csv`}
        />
      ) : null}

      <div id="returned-orders">
        <DataTable
          title="Returned orders"
          subtitle="Every return received in this range, newest first, with its courier and order details."
          rows={toRows(list)}
          search
          pageSize={50}
          rowClass={rowClass}
          filterNote={pick ? (
            <span className="filter-note">
              Showing {pick.label}
              <button onClick={() => setPick(null)} aria-label="Clear filter"><Icon name="x" size={12} /> Clear</button>
            </span>
          ) : undefined}
          empty={pick ? 'No returns for this selection.' : 'No returns received in this range.'}
          csvName="returned-orders.csv"
          cols={listCols}
        />
      </div>
    </>
  );
}

/** Before the returns sheet is added (or before the database update lands): the RTO Calls tab as before. */
function OldLogistics({ data, waiting }: { data: DashboardData; waiting: boolean }) {
  const processed = data.logistics.reduce((n, r) => n + r.processed, 0);
  const rows = data.logistics.map((r) => ({ ...r, share: processed ? pct(r.processed, processed) : '—', rto_pct: pct(r.rto, r.processed) }));
  const rto = data.logistics.reduce((n, r) => n + r.rto, 0);
  return (
    <div className="narrow">
      <p className="sub note-line">
        {waiting
          ? 'The returns analysis appears once Apps Script has applied the latest database update (within about 10 minutes).'
          : 'Add the returns sheet in Settings › Google Sheets › More sheets (name it "Returns", tab D2C) to see RTO by courier and the returned orders.'}
      </p>
      <KpiRow>
        <Kpi label="Orders processed" value={processed} tone="good" note={`${data.logistics.length} logistic partners`} />
        <Kpi label="RTO" value={rto} tone="bad" note={`${pct(rto, processed)} of processed`} />
      </KpiRow>
      <DataTable
        title="Logistic partner record"
        subtitle="Orders the warehouse processed in this range (by processed date). RTO = order is on the RTO Calls tab with an RTO status."
        rows={rows}
        totals
        csvName="logistic-partners.csv"
        cols={[
          { key: 'partner', label: 'Logistic partner' },
          { key: 'processed', label: 'Orders processed', num: true, heat: 'orange' },
          { key: 'share', label: 'Share %', num: true, sum: false, render: (r) => r.share, sortValue: (r) => r.processed, csv: (r) => r.share },
          { key: 'rto', label: 'RTO', num: true, heat: 'blue' },
          { key: 'rto_pct', label: 'RTO %', num: true, sum: false, render: (r) => r.rto_pct },
        ]}
      />
    </div>
  );
}
