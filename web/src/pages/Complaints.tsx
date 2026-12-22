import { useEffect, useMemo, useState } from 'react';
import { admin, db } from '../api';
import { DataTable, Tag, type Col } from '../components/Table';
import { DateRange, type Range } from '../components/DateRange';
import { Icon } from '../components/Icon';
import { fmtDate, fmtPhone, fmtWhen } from '../lib';
import { productName, useMasterNames } from '../components/OrderTags';
import { CopyButton, OrderPanel } from '../components/OrderPanel';
import { useCallOptions } from '../callOptions';


type Item = { sku: string | null; title: string | null; qty: number };
export type Complaint = {
  id: number; order_key: string; order_name: string | null; order_date: string | null; payment_type: string | null; total: number | null;
  customer_name: string | null; phone: string | null; email: string | null; address: string | null; city: string | null; state: string | null;
  pincode: string | null; items: Item[] | null; skus: string[] | null; wh_processed: boolean | null; wh_status: string | null;
  logistic_partner: string | null; processed_date: string | null; cs_action: string | null; category: string; details: string | null;
  status: 'open' | 'resolved'; resolution: string | null; created_by_name: string | null; created_at: string; resolved_at: string | null;
  resolved_by_name: string | null; product?: string | null; issue?: string | null; sheet_row?: number | null; sheet_error?: string | null; deleted_at?: string | null;
  proof?: Proof[] | null;
};
export type Proof = { url: string; kind: 'video' | 'image' };
type Hit = { order_key: string; order_name: string; order_date: string; payment_type: string; total: number | null; customer_name: string | null; phone: string | null };
type OrderInfo = Hit & {
  email?: string | null; address?: string | null; city: string | null; state: string | null; pincode: string | null; skus: string[] | null;
  items?: Item[] | null; tags: string[] | null; cancelled_at: string | null;
};
type Status = { cs_action: string | null; wh_processed: boolean; wh_status: string | null; logistic_partner: string | null; processed_date: string | null };
type Tab = 'open' | 'resolved' | 'all';

/** The India date (YYYY-MM-DD) of a saved time. */
const istDay = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60000).toISOString().slice(0, 10);

const money = (n: number | null | undefined) => (n != null ? `₹${Math.round(n).toLocaleString('en-IN')}` : '');

/** The product's short name from the Master_UE sheet (by SKU), else the Shopify title. */
const shortName = (master: Map<string, string>, i: Item) => productName(master, i.sku, undefined, '') || i.title || i.sku || 'Item';

/** "Product × 2, Other product × 1" from Shopify line items, else product names from the SKUs. */
function productsText(master: Map<string, string>, items: Item[] | null | undefined, skus: string[] | null | undefined): string {
  if (items && items.length) return items.map((i) => `${shortName(master, i)} × ${i.qty}`).join(', ');
  return [...new Set((skus ?? []).map((s) => productName(master, s, undefined, s) ?? s))].join(', ');
}
const place = (c: { address?: string | null; city?: string | null; state?: string | null; pincode?: string | null }) =>
  [c.address, c.city, c.state, c.pincode].filter(Boolean).join(', ');
const whText = (c: { wh_processed: boolean | null; wh_status: string | null; logistic_partner: string | null; processed_date: string | null }) =>
  c.wh_processed ? ['Processed', c.processed_date ? fmtDate(c.processed_date) : '', c.logistic_partner ?? ''].filter(Boolean).join(' · ') : (c.wh_status || 'Not processed');

/** The products of an order, for picking which one the complaint is about. */
function productOptions(master: Map<string, string>, items: Item[] | null | undefined, skus: string[] | null | undefined): string[] {
  const names = items && items.length
    ? items.map((i) => shortName(master, i))
    : (skus ?? []).map((s) => productName(master, s, undefined, s) ?? s);
  return [...new Set(names.map((n) => n.trim()).filter(Boolean))];
}
const same = (a?: string | null, b?: string | null) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/** Pick the product and the issue tag (from Settings > Complaints), e.g. Janeu / Size / length. */
function IssuePicker({ options, tags, product, issue, onProduct, onIssue }: {
  options: string[]; tags: string[]; product: string; issue: string; onProduct: (p: string) => void; onIssue: (i: string) => void;
}) {
  const [other, setOther] = useState(!!product && !options.some((o) => same(o, product)));
  // a tag saved before the list existed (or since renamed) stays pickable until it's changed
  const list = issue && !tags.some((t) => same(t, issue)) ? [...tags, issue] : tags;
  return (
    <>
      <div className="cp-label">Product</div>
      <div className="cp-types" role="radiogroup" aria-label="Product">
        {options.map((o) => (
          <button key={o} type="button" role="radio" aria-checked={!other && same(product, o)} className={`chip${!other && same(product, o) ? ' on' : ''}`} onClick={() => { setOther(false); onProduct(o); }}>{o}</button>
        ))}
        <button type="button" className={`chip${other ? ' on' : ''}`} onClick={() => { setOther(true); onProduct(''); }}>Other product</button>
      </div>
      {other ? <input className="cp-input" value={product} onChange={(e) => onProduct(e.target.value)} placeholder="Product name" aria-label="Product name" /> : null}
      <div className="cp-label">Common issue <span className="muted">· the tag used to count complaints. Edit the list in Settings › Complaints.</span></div>
      <div className="cp-types" role="radiogroup" aria-label="Common issue">
        {list.map((i) => (
          <button key={i} type="button" role="radio" aria-checked={same(issue, i)} className={`chip cp-tag${same(issue, i) ? ' on' : ''}`} title={i} onClick={() => onIssue(same(issue, i) ? '' : i)}>{i}</button>
        ))}
      </div>
    </>
  );
}

/** Video or image, guessed from the link; Drive and other links are taken as video until support switches it. */
function guessKind(url: string): Proof['kind'] {
  if (/\.(jpe?g|png|gif|webp|heic|bmp)(\?|#|$)/i.test(url) || /photos\.app\.goo\.gl|photos\.google\.|imgur\.com|ibb\.co/i.test(url)) return 'image';
  return 'video';
}
/** A pasted link made into a web address ("drive.google.com/…" -> "https://drive.google.com/…"), or null if it isn't one. */
function cleanUrl(raw: string): string | null {
  const t = raw.trim();
  if (!t || /\s/.test(t)) return null;
  const u = /^https?:\/\//i.test(t) ? t : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(t) ? `https://${t}` : null;
  try { return u && new URL(u).hostname.includes('.') ? u : null; } catch { return null; }
}
/** "drive.google.com", for showing a link short. */
const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } };
const sameProof = (a: Proof[], b: Proof[]) => JSON.stringify(a) === JSON.stringify(b);

/** Proof section of the add/edit form: paste video and image links (Drive, YouTube, WhatsApp…), one at a time. */
function ProofEditor({ proof, onChange }: { proof: Proof[]; onChange: (p: Proof[]) => void }) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState<Proof['kind'] | null>(null);
  const [err, setErr] = useState('');
  const url = cleanUrl(text);
  const shownKind = kind ?? (url ? guessKind(url) : 'video');
  function add() {
    if (!text.trim()) return;
    if (!url) { setErr('That isn’t a web link. Copy the share link of the video or image and paste it here.'); return; }
    if (proof.some((p) => p.url === url)) { setErr('This link is already added.'); return; }
    if (proof.length >= 20) { setErr('At most 20 links per complaint.'); return; }
    onChange([...proof, { url, kind: shownKind }]);
    setText(''); setKind(null); setErr('');
  }
  return (
    <section className="op-sec cp-proof">
      <h4>Proof <span className="muted cp-fetch">· links to videos and images the customer sent (Google Drive, YouTube, WhatsApp…). Optional.</span></h4>
      {proof.length ? (
        <ul className="cp-proof-list">
          {proof.map((p, i) => (
            <li key={p.url}>
              <button type="button" className={`cp-kind ${p.kind}`} title="Switch between video and image"
                onClick={() => onChange(proof.map((x, j) => (j === i ? { ...x, kind: x.kind === 'video' ? 'image' : 'video' } : x)))}>
                <Icon name={p.kind} size={13} /> {p.kind === 'video' ? 'Video' : 'Image'}
              </button>
              <a href={p.url} target="_blank" rel="noopener noreferrer" title={p.url}>{hostOf(p.url)}<span className="muted">{p.url.replace(/^https?:\/\/[^/]+/, '')}</span></a>
              <button type="button" className="icon-btn cp-del" onClick={() => onChange(proof.filter((_, j) => j !== i))} aria-label="Remove link" title="Remove link"><Icon name="x" size={12} /></button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="cp-proof-add">
        <input className="cp-input" value={text} onChange={(e) => { setText(e.target.value); setErr(''); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
          placeholder="Paste a video or image link" aria-label="Proof link" />
        <div className="cp-types cp-kinds" role="radiogroup" aria-label="Link type">
          {(['video', 'image'] as const).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={shownKind === k} className={`chip${shownKind === k ? ' on' : ''}`} onClick={() => setKind(k)}>
              <Icon name={k} size={12} /> {k === 'video' ? 'Video' : 'Image'}
            </button>
          ))}
        </div>
        <button type="button" onClick={add} disabled={!text.trim()}><Icon name="link" size={12} /> Add link</button>
      </div>
      {err ? <p className="error">{err}</p> : null}
    </section>
  );
}

/** Save the proof links of a complaint (a separate call, so adding a complaint works before this update is applied). */
async function saveProof(id: number, proof: Proof[]): Promise<{ data: Complaint | null; error: string }> {
  const { data, error } = await db().rpc('set_complaint_proof', { p_id: id, p_proof: proof });
  if (!error) return { data: data as Complaint, error: '' };
  return { data: null, error: /set_complaint_proof|proof/.test(error.message) && !/Not a web link|At most/.test(error.message)
    ? 'The database update for proof links is still being applied (within about 10 minutes). Try again shortly.' : error.message };
}

/** The proof links of a complaint, under its details in the table: one small link per video or image. */
function ProofLinks({ proof }: { proof: Proof[] | null | undefined }) {
  const list = proof ?? [];
  if (!list.length) return null;
  // "Video 1, Video 2, Image" — numbered only when there is more than one of a kind
  const total = { video: 0, image: 0 }, seen = { video: 0, image: 0 };
  list.forEach((p) => { total[p.kind]++; });
  return (
    <span className="cp-proof-links">
      {list.map((p) => {
        const n = ++seen[p.kind];
        return (
          <a key={p.url} className={`cp-kind ${p.kind}`} href={p.url} target="_blank" rel="noopener noreferrer" title={p.url}>
            <Icon name={p.kind} size={12} /> {p.kind === 'image' ? 'Image' : 'Video'}{total[p.kind] > 1 ? ` ${n}` : ''}
          </a>
        );
      })}
    </span>
  );
}

/** Ask Apps Script to copy complaints into the sheet now (it also does this on every sync). */
const pushToSheet = () => { admin('syncComplaints', {}, 120000).catch(() => {}); };

/** Find an order by order ID, phone or email. */
function FindOrder({ onPick }: { onPick: (h: Hit) => void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 3) { setHits(null); return; }
    let alive = true;
    const timer = setTimeout(async () => {
      setBusy(true);
      const digits = t.replace(/\D/g, '');
      const safe = t.replace(/[(),*%"]/g, '');
      const ors: string[] = [];
      if (t.includes('@')) ors.push(`email.ilike.*${safe.toLowerCase()}*`);
      else {
        ors.push(`order_name.ilike.*${safe}*`);
        if (digits.length >= 3 && digits.length <= 7) ors.push(`order_key.eq.${digits}`);
        if (digits.length >= 6) ors.push(`phone10.like.*${digits.length > 10 ? digits.slice(-10) : digits}*`);
      }
      const cols = 'order_key,order_name,order_date,payment_type,total,customer_name,phone';
      const r = await db().from('orders').select(cols).or(ors.join(',')).order('order_date', { ascending: false }).limit(10);
      if (!alive) return;
      setBusy(false);
      setHits((r.data ?? []) as Hit[]);
    }, 300);
    return () => { alive = false; clearTimeout(timer); };
  }, [q]);
  return (
    <section className="card cd-find">
      <div className="cd-find-bar">
        <Icon name="search" size={15} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find the order to add a complaint: order ID, phone number or email" aria-label="Find an order" />
        {busy ? <span className="muted">Searching…</span> : q ? <button className="link" onClick={() => setQ('')} aria-label="Clear search"><Icon name="x" size={12} /></button> : null}
      </div>
      {hits ? (
        <div className="cd-find-list">
          {!hits.length ? <div className="muted cd-find-empty">No order matches “{q.trim()}”.</div> : null}
          {hits.map((h) => (
            <div key={h.order_key} className="cd-find-row">
              <b>{h.order_name}</b>
              <span className={`cd-pay ${h.payment_type === 'COD' ? 'cod' : 'pre'}`}>{h.payment_type}</span>
              <span className="muted">{fmtDate(h.order_date)}</span>
              <span className="cd-find-name">{h.customer_name || '—'}</span>
              <span className="muted">{fmtPhone(h.phone)?.text ?? ''}</span>
              <span>{money(h.total)}</span>
              <span className="cd-find-tags" />
              <button className="cd-log cp-add" onClick={() => { onPick(h); setQ(''); }}><Icon name="alert" size={12} /> Add complaint</button>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/** How long a complaint has been open, e.g. "open 3 h" or "open 2 days". */
function openFor(iso: string) {
  const h = Math.max(0, (Date.now() - new Date(iso).getTime()) / 36e5);
  if (h < 1) return 'open < 1 h';
  if (h < 24) return `open ${Math.floor(h)} h`;
  const d = Math.floor(h / 24);
  return `open ${d} day${d === 1 ? '' : 's'}`;
}

/** Close a pop-up with the Escape key. */
function useEscape(onClose: () => void) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
}

/** The new-complaint form: order details fill in by themselves, support picks a type and writes what happened. */
function NewComplaint({ hit, onClose, onSaved }: { hit: Hit; onClose: () => void; onSaved: (c: Complaint, note?: string) => void }) {
  useEscape(onClose);
  const master = useMasterNames();
  const opts = useCallOptions();
  const [o, setO] = useState<OrderInfo | null>(null);
  const [st, setSt] = useState<Status | null>(null);
  const [fetching, setFetching] = useState(true);
  const [type, setType] = useState('');
  const [details, setDetails] = useState('');
  const [product, setProduct] = useState('');
  const [issue, setIssue] = useState('');
  const [proof, setProof] = useState<Proof[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    const read = async () => {
      const cols = 'order_key,order_name,order_date,payment_type,total,customer_name,phone,city,state,pincode,skus,tags,cancelled_at';
      let r = await db().from('orders').select(cols + ',email,address,items').eq('order_key', hit.order_key).maybeSingle();
      if (r.error) r = await db().from('orders').select(cols).eq('order_key', hit.order_key).maybeSingle();
      const s = await db().from('v_order_status').select('cs_action,wh_processed,wh_status,logistic_partner,processed_date').eq('order_key', hit.order_key).maybeSingle();
      if (!alive) return;
      if (r.data) setO(r.data as unknown as OrderInfo);
      if (s.data) setSt(s.data as Status);
    };
    read();
    // fresh address, email and products with quantity from Shopify, then read again
    admin('orderDetails', { orderKey: hit.order_key }, 60000).then(() => { if (alive) read(); }, () => {}).finally(() => alive && setFetching(false));
    return () => { alive = false; };
  }, [hit.order_key]);

  async function save() {
    if (!type) { setErr('Choose the complaint type.'); return; }
    setSaving(true);
    setErr('');
    const { data, error } = await db().rpc('add_complaint', { p_order_key: hit.order_key, p_category: type, p_details: details, p_product: product, p_issue: issue });
    if (error) { setSaving(false); setErr(/add_complaint/.test(error.message) ? 'The complaints database update is still being applied (within about 10 minutes). Try again shortly.' : error.message); return; }
    let saved = data as Complaint;
    if (proof.length) {
      const p = await saveProof(saved.id, proof);
      if (p.data) saved = p.data;
      // the complaint is in; only the links failed, so say so and let them add the links with Edit
      else { pushToSheet(); onSaved(saved, `Complaint added for ${saved.order_name}, but the proof links weren’t saved: ${p.error} Add them again with the edit button.`); return; }
    }
    setSaving(false);
    pushToSheet();
    onSaved(saved);
  }

  const info = o ?? (hit as OrderInfo);
  const phone = fmtPhone(info.phone);
  const products = o ? productsText(master, o.items, o.skus) : '';
  const options = o ? productOptions(master, o.items, o.skus) : [];
  // one product in the order: pick it for them
  useEffect(() => { if (options.length === 1 && !product) setProduct(options[0]); }, [options.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="card-backdrop light" onClick={onClose} />
      <section className="card order-panel cp-dialog" role="dialog" aria-modal="true" aria-label={`New complaint for ${hit.order_name}`}>
        <header className="op-head">
          <div>
            <div className="op-id">New complaint · {hit.order_name} <CopyButton text={hit.order_name} label="Copy order ID" /></div>
            <div className="op-sub">Ordered {fmtDate(hit.order_date)} · {money(hit.total)} · {hit.payment_type}</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={14} /></button>
        </header>
        <div className="op-body">
          <section className="op-sec">
            <h4>Order details {fetching ? <span className="muted cp-fetch">· getting the latest from Shopify…</span> : null}</h4>
            <dl className="cp-kv">
              <dt>Name</dt><dd>{info.customer_name || '—'}</dd>
              <dt>Phone</dt><dd>{phone ? <a href={`tel:${phone.tel}`}>{phone.text}</a> : '—'}</dd>
              <dt>Email</dt><dd>{o?.email || '—'}</dd>
              <dt>Address</dt><dd>{o ? place(o) || '—' : '…'}</dd>
              <dt>Products</dt><dd>{products || (fetching ? '…' : '—')}</dd>
              <dt>Payment</dt><dd>{info.payment_type} · {money(info.total)}</dd>
              <dt>Confirmation</dt><dd>{st ? <Tag value={st.cs_action} /> : '…'}</dd>
              <dt>Warehouse</dt><dd>{st ? (st.wh_processed ? <span className="tag tag-good">✓ {whText(st)}</span> : <span className="tag tag-none">{whText(st)}</span>) : '…'}</dd>
              {o?.cancelled_at ? <><dt>Shopify</dt><dd><span className="tag tag-bad">Cancelled</span></dd></> : null}
            </dl>
          </section>
          <section className="op-sec">
            <h4>Complaint</h4>
            <IssuePicker options={options} tags={opts.issues} product={product} issue={issue} onProduct={setProduct} onIssue={setIssue} />
            <div className="cp-label">Complaint type</div>
            <div className="cp-types" role="radiogroup" aria-label="Complaint type">
              {opts.ctypes.map((t) => (
                <button key={t} type="button" role="radio" aria-checked={type === t} className={`chip${type === t ? ' on' : ''}`} onClick={() => setType(t)}>{t}</button>
              ))}
            </div>
            <textarea className="cp-text" rows={4} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Details: what did the customer say? (optional)" />
          </section>
          <ProofEditor proof={proof} onChange={setProof} />
          {err ? <p className="error">{err}</p> : null}
        </div>
        <footer className="op-foot">
          <button onClick={onClose}>Cancel</button>
          <button className="primary cd-save" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Add complaint'}</button>
        </footer>
      </section>
    </>
  );
}

/** Mark a complaint resolved, with what was done. */
function Resolve({ c, onClose, onDone }: { c: Complaint; onClose: () => void; onDone: (c: Complaint) => void }) {
  useEscape(onClose);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function go() {
    setBusy(true);
    const { data, error } = await db().rpc('set_complaint_status', { p_id: c.id, p_status: 'resolved', p_resolution: text });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    pushToSheet();
    onDone(data as Complaint);
  }
  return (
    <>
      <div className="card-backdrop light" onClick={onClose} />
      <section className="card order-panel cp-dialog cp-small" role="dialog" aria-modal="true" aria-label="Resolve complaint">
        <header className="op-head">
          <div>
            <div className="op-id">Resolve · {c.order_name}</div>
            <div className="op-sub">{c.category}{c.customer_name ? ` · ${c.customer_name}` : ''}</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={14} /></button>
        </header>
        <div className="op-body">
          <textarea className="cp-text" rows={3} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="How was it resolved? e.g. replacement sent, refund done (optional)" />
          {err ? <p className="error">{err}</p> : null}
        </div>
        <footer className="op-foot">
          <button onClick={onClose}>Cancel</button>
          <button className="primary cd-save" disabled={busy} onClick={go}>{busy ? 'Saving…' : 'Mark resolved'}</button>
        </footer>
      </section>
    </>
  );
}

/** Edit a complaint: type, product, issue tag, details and proof links. */
function EditComplaint({ c, onClose, onDone }: { c: Complaint; onClose: () => void; onDone: (c: Complaint) => void }) {
  useEscape(onClose);
  const master = useMasterNames();
  const opts = useCallOptions();
  const [type, setType] = useState(c.category);
  const [product, setProduct] = useState(c.product ?? '');
  const [issue, setIssue] = useState(c.issue ?? '');
  const [details, setDetails] = useState(c.details ?? '');
  const [proof, setProof] = useState<Proof[]>(c.proof ?? []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const types = opts.ctypes.includes(c.category) ? opts.ctypes : [...opts.ctypes, c.category];
  async function go() {
    if (!type) { setErr('Choose the complaint type.'); return; }
    setBusy(true);
    const { data, error } = await db().rpc('edit_complaint', { p_id: c.id, p_category: type, p_details: details, p_product: product, p_issue: issue });
    if (error) { setBusy(false); setErr(/edit_complaint/.test(error.message) ? 'The database update for editing complaints is still being applied (within about 10 minutes). Try again shortly.' : error.message); return; }
    let saved = data as Complaint;
    if (!sameProof(proof, c.proof ?? [])) {
      const p = await saveProof(c.id, proof);
      if (!p.data) { setBusy(false); pushToSheet(); setErr(`The other changes are saved, but the proof links weren’t: ${p.error}`); return; }
      saved = p.data;
    }
    setBusy(false);
    pushToSheet();
    onDone(saved);
  }
  return (
    <>
      <div className="card-backdrop light" onClick={onClose} />
      <section className="card order-panel cp-dialog" role="dialog" aria-modal="true" aria-label="Edit complaint">
        <header className="op-head">
          <div>
            <div className="op-id">Edit complaint · {c.order_name}</div>
            <div className="op-sub">{[c.customer_name, `added ${fmtDate(c.created_at.slice(0, 10))}`, c.created_by_name].filter(Boolean).join(' · ')}</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={14} /></button>
        </header>
        <div className="op-body">
          <section className="op-sec">
            <IssuePicker options={productOptions(master, c.items, c.skus)} tags={opts.issues} product={product} issue={issue} onProduct={setProduct} onIssue={setIssue} />
            <div className="cp-label">Complaint type</div>
            <div className="cp-types" role="radiogroup" aria-label="Complaint type">
              {types.map((t) => (
                <button key={t} type="button" role="radio" aria-checked={type === t} className={`chip${type === t ? ' on' : ''}`} onClick={() => setType(t)}>{t}</button>
              ))}
            </div>
            <textarea className="cp-text" rows={4} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Details: what did the customer say? (optional)" />
          </section>
          <ProofEditor proof={proof} onChange={setProof} />
          {err ? <p className="error">{err}</p> : null}
        </div>
        <footer className="op-foot">
          <button onClick={onClose}>Cancel</button>
          <button className="primary cd-save" disabled={busy} onClick={go}>{busy ? 'Saving…' : 'Save changes'}</button>
        </footer>
      </section>
    </>
  );
}

/** Ask before removing a complaint. */
function ConfirmRemove({ c, onClose, onYes }: { c: Complaint; onClose: () => void; onYes: () => void }) {
  useEscape(onClose);
  return (
    <>
      <div className="card-backdrop light" onClick={onClose} />
      <section className="card order-panel cp-dialog cp-small" role="alertdialog" aria-modal="true" aria-label="Remove complaint">
        <header className="op-head">
          <div>
            <div className="op-id">Remove this complaint?</div>
            <div className="op-sub">{c.order_name} · {c.category}{c.customer_name ? ` · ${c.customer_name}` : ''}</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={14} /></button>
        </header>
        <div className="op-body"><p className="muted">It disappears from the dashboard and its row is deleted from the complaints sheet. You can undo it right after.</p></div>
        <footer className="op-foot">
          <button onClick={onClose}>Cancel</button>
          <button className="primary danger" autoFocus onClick={onYes}>Remove</button>
        </footer>
      </section>
    </>
  );
}

type Pick = { product: string; issue?: string; any?: boolean } | null;
type IssueRow = { key: string; product: string; issue: string; complaints: number; open: number; share: string };
type ProductRow = { product: string; complaints: number; total: number; open: number; top: string; last: string };

const LISTS: [Tab, string][] = [['open', 'Not resolved'], ['resolved', 'Resolved'], ['all', 'All']];

type Row = Complaint & { added: string; customer: string; products: string; wh: string; age: string };

export function Complaints({ range, onRange }: { range: Range; onRange: (r: Range) => void }) {
  const master = useMasterNames();
  const [list, setList] = useState<Complaint[] | null>(null);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<Tab>('open');
  const [picked, setPicked] = useState<Hit | null>(null);
  const [resolving, setResolving] = useState<Complaint | null>(null);
  const [panel, setPanel] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [removing, setRemoving] = useState<Complaint | null>(null);
  const [undoId, setUndoId] = useState<number | null>(null);
  const [editing, setEditing] = useState<Complaint | null>(null);
  const [pick, setPick] = useState<Pick>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      db().from('complaints').select('*').order('created_at', { ascending: false }).limit(5000).then(({ data: rows, error }) => {
        if (!alive) return;
        if (error) { setErr(/complaints/.test(error.message) ? 'The complaints database update is still being applied (within about 10 minutes).' : error.message); setList([]); return; }
        setErr('');
        setList((rows ?? []) as Complaint[]);
      });
    load();
    const ch = db().channel('complaints').on('postgres_changes', { event: '*', schema: 'public', table: 'complaints' }, () => load()).subscribe();
    return () => { alive = false; db().removeChannel(ch); };
  }, []);

  const upsert = (c: Complaint) => setList((cur) => [c, ...(cur ?? []).filter((x) => x.id !== c.id)].sort((a, b) => b.created_at.localeCompare(a.created_at)));
  async function remove(c: Complaint, yes: boolean) {
    const { data: d, error } = await db().rpc('remove_complaint', { p_id: c.id, p_remove: yes });
    if (error) { setNote(/remove_complaint/.test(error.message) ? 'The database update for removing complaints is still being applied (within about 10 minutes). Try again shortly.' : error.message); return; }
    pushToSheet();
    upsert(d as Complaint);
    setUndoId(yes ? c.id : null);
    setNote(yes ? `${c.order_name}: complaint removed.` : `${c.order_name}: complaint brought back.`);
  }
  async function reopen(c: Complaint) {
    const { data: d, error } = await db().rpc('set_complaint_status', { p_id: c.id, p_status: 'open', p_resolution: null });
    if (error) { setNote(error.message); return; }
    pushToSheet();
    upsert(d as Complaint);
  }

  // Not resolved: every open complaint, whatever the date. Resolved: by the day it was resolved. All: by the day it was added.
  const between = (iso: string | null | undefined) => { const d = iso ? istDay(iso) : ''; return !!d && d >= range.from && d <= range.to; };
  const inRange = (c: Complaint) => between(c.created_at);
  const all = (list ?? []).filter((c) => !c.deleted_at);
  const open = all.filter((c) => c.status === 'open');
  const resolved = all.filter((c) => c.status === 'resolved' && between(c.resolved_at ?? c.created_at));
  const ranged = all.filter(inRange);
  const NO_PRODUCT = 'No product set', NO_ISSUE = 'No issue set';
  const prodOf = (c: Complaint) => c.product || NO_PRODUCT;
  const issueOf = (c: Complaint) => c.issue || NO_ISSUE;
  const picked2 = (c: Complaint) => !pick || (prodOf(c) === pick.product && (pick.issue === undefined || issueOf(c) === pick.issue));
  // A product picked in "Complaints by product" lists all of its complaints, any date.
  const shown = pick?.any ? all.filter(picked2) : (tab === 'open' ? open : tab === 'resolved' ? resolved : ranged).filter(picked2);

  // Categories: complaints added in the date range, by product and by product + issue.
  // Every product that ever had a complaint: this date range, all time, not resolved and its most common issue.
  const byProduct: ProductRow[] = useMemo(() => {
    const m = new Map<string, ProductRow & { issues: Map<string, number> }>();
    all.forEach((c) => {
      const k = prodOf(c);
      const r = m.get(k) ?? { product: k, complaints: 0, total: 0, open: 0, top: '', last: '', issues: new Map<string, number>() };
      r.total++;
      if (inRange(c)) r.complaints++;
      if (c.status === 'open') r.open++;
      if (c.issue) r.issues.set(c.issue, (r.issues.get(c.issue) ?? 0) + 1);
      if (c.created_at > r.last) r.last = c.created_at;
      m.set(k, r);
    });
    return [...m.values()].map(({ issues, ...r }) => {
      const top = [...issues.entries()].sort((a, b) => b[1] - a[1])[0];
      return { ...r, top: top ? `${top[0]} (${top[1]})` : '' };
    }).sort((a, b) => b.complaints - a.complaints || b.total - a.total || a.product.localeCompare(b.product));
  }, [list, range.from, range.to]); // eslint-disable-line react-hooks/exhaustive-deps
  const perProductInRange = useMemo(() => new Map(byProduct.map((p) => [p.product, p.complaints])), [byProduct]);
  const byIssue: IssueRow[] = useMemo(() => {
    const m = new Map<string, IssueRow>();
    const perProduct = perProductInRange;
    ranged.forEach((c) => {
      const k = `${prodOf(c)}\u0000${issueOf(c)}`;
      const r = m.get(k) ?? { key: k, product: prodOf(c), issue: issueOf(c), complaints: 0, open: 0, share: '' };
      r.complaints++; if (c.status === 'open') r.open++;
      m.set(k, r);
    });
    return [...m.values()].map((r) => ({ ...r, share: `${Math.round((100 * r.complaints) / (perProduct.get(r.product) || 1))}%` }))
      .sort((a, b) => b.complaints - a.complaints || a.product.localeCompare(b.product));
  }, [ranged, perProductInRange]); // eslint-disable-line react-hooks/exhaustive-deps
  const openTab = (t: Tab) => { setTab(t); if (pick?.any) setPick(null); };
  const choose = (p: NonNullable<Pick>) => {
    setPick((cur) => (cur && cur.product === p.product && cur.issue === p.issue && !!cur.any === !!p.any ? null : p));
    requestAnimationFrame(() => document.getElementById('cp-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const rows: Row[] = useMemo(() => shown.map((c) => ({
    ...c,
    added: c.created_at,
    customer: [c.customer_name, fmtPhone(c.phone)?.text].filter(Boolean).join(' · '),
    products: productsText(master, c.items, c.skus),
    wh: whText(c),
    age: c.status === 'resolved' ? (c.resolved_at ? fmtDate(istDay(c.resolved_at)) : '') : fmtWhen(c.created_at),
  })), [shown, master]);

  const cols: Col<Row>[] = [
    { key: 'added', label: 'Added', render: (r) => <><div>{fmtDate(istDay(r.created_at))}</div><div className="sub">{r.created_by_name ?? ''}</div></>, csv: (r) => r.created_at },
    { key: 'order_name', label: 'Order ID', render: (r) => <span className="cd-order"><button className="cd-oid" onClick={() => setPanel(r.order_key)}>{r.order_name ?? r.order_key}</button><CopyButton text={r.order_name ?? r.order_key} label="Copy order ID" /></span> },
    { key: 'customer', label: 'Customer', render: (r) => { const ph = fmtPhone(r.phone); return <><div>{r.customer_name || '—'}</div>{ph ? <a className="sub" href={`tel:${ph.tel}`}>{ph.text}</a> : null}</>; } },
    { key: 'products', label: 'Products', render: (r) => <div className="cp-full cp-products">{r.products || '—'}</div> },
    { key: 'wh', label: 'Warehouse', render: (r) => (r.wh_processed ? <><span className="tag tag-good">✓ Processed</span><div className="sub">{[r.processed_date ? fmtDate(r.processed_date) : '', r.logistic_partner].filter(Boolean).join(' · ')}</div></> : <span className="tag tag-none">{r.wh}</span>) },
    { key: 'category', label: 'Complaint', render: (r) => (
      <>
        <span className="cp-cat"><span className="tag tag-warn">{r.category}</span>
          <button className="cp-issue" onClick={() => setEditing(r)} title="Edit complaint">{r.product || r.issue ? [r.product, r.issue].filter(Boolean).join(' · ') : '+ Product / issue'}</button>
        </span>
        {r.details ? <div className="cp-full">{r.details}</div> : null}
        <ProofLinks proof={r.proof} />
      </>), csv: (r) => [r.product, r.issue, r.category, r.details, ...(r.proof ?? []).map((p) => `${p.kind === 'image' ? 'Image' : 'Video'}: ${p.url}`)].filter(Boolean).join(' | ') },

    { key: 'status', label: 'Status', render: (r) => (r.status === 'resolved'
      ? <><span className="cp-st"><span className="tag tag-good">✓ Resolved</span><button className="cd-undo" onClick={() => reopen(r)}><Icon name="undo" size={12} /> Reopen</button><button className="icon-btn cp-edit" onClick={() => setEditing(r)} aria-label="Edit complaint" title="Edit complaint"><Icon name="edit" size={13} /></button><button className="icon-btn cp-del" onClick={() => setRemoving(r)} aria-label="Remove complaint" title="Remove (entered by mistake)"><Icon name="trash" size={13} /></button></span>{r.resolution ? <div className="cp-full cp-fix">{r.resolution}</div> : null}<div className="sub">{[r.resolved_by_name, r.age].filter(Boolean).join(' · ')}</div></>
      : <><span className="cp-st"><span className="tag tag-bad">Not resolved</span><button className="cd-log" onClick={() => setResolving(r)}><Icon name="check" size={12} /> Resolve</button><button className="icon-btn cp-edit" onClick={() => setEditing(r)} aria-label="Edit complaint" title="Edit complaint"><Icon name="edit" size={13} /></button><button className="icon-btn cp-del" onClick={() => setRemoving(r)} aria-label="Remove complaint" title="Remove (entered by mistake)"><Icon name="trash" size={13} /></button></span><div className="sub">{openFor(r.created_at)}</div></>), csv: (r) => (r.status === 'resolved' ? `Resolved: ${r.resolution ?? ''}` : 'Not resolved') },
  ];

  return (
    <>
      <FindOrder onPick={setPicked} />
      {err ? <p className="error">{err}</p> : null}
      {note ? <p className="cp-note"><Icon name="check" size={13} /> {note} {undoId != null ? <button className="link cp-undo" onClick={() => { const c = (list ?? []).find((x) => x.id === undoId); if (c) remove(c, false); }}>Undo</button> : null} <button className="link" onClick={() => setNote('')} aria-label="Close"><Icon name="x" size={12} /></button></p> : null}
      <div className="cd-tiles cp-tiles" role="tablist" aria-label="Complaints">
        {([
          ['open', 'Not resolved', 'Open complaints, any date', 'red', 'alert', open.length],
          ['resolved', 'Resolved', 'Resolved in this date range', 'green', 'check', resolved.length],
          ['all', 'All complaints', 'Added in this date range', 'grey', 'sheet', ranged.length],
        ] as [Tab, string, string, string, string, number][]).map(([t, label, sub, tone, icon, n]) => (
          <button key={t} role="tab" aria-selected={tab === t} className={`cd-tile cd-${tone}${tab === t ? ' on' : ''}`} onClick={() => openTab(t)}>
            <span className="cd-ico"><Icon name={icon} size={18} /></span>
            <span className="cd-txt">
              <span className="cd-label">{label}</span>
              <span className="cd-num">{list === null ? '…' : n.toLocaleString('en-IN')}</span>
              <span className="cd-sub">{sub}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="logi-cards cp-cats">
        <div className="compact">
          <DataTable
            title="Complaints by product"
            subtitle="Every product with a complaint. Click one to see all its complaints."
            rows={byProduct as (ProductRow & Record<string, unknown>)[]}
            totals
            pageSize={8}
            onCellClick={(r) => choose({ product: r.product, any: true })}
            selected={(r, col) => col === 'product' && pick?.product === r.product && !!pick.any}
            csvName="complaints-by-product.csv"
            empty={list === null ? 'Loading complaints…' : 'No complaints yet.'}
            cols={[
              { key: 'product', label: 'Product' },
              { key: 'complaints', label: 'This range', num: true, heat: 'orange' },
              { key: 'total', label: 'All time', num: true },
              { key: 'open', label: 'Not resolved', num: true },
              { key: 'top', label: 'Top issue', sum: false, render: (r) => r.top || '—' },
              { key: 'last', label: 'Last complaint', sum: false, render: (r) => (r.last ? fmtDate(r.last.slice(0, 10)) : ''), csv: (r) => r.last },
            ]}
          />
        </div>
        <div className="compact">
          <DataTable
            title="Common issues"
            subtitle="Same product and same issue counted together. Click to filter."
            rows={byIssue as (IssueRow & Record<string, unknown>)[]}
            totals
            pageSize={8}
            onCellClick={(r) => choose({ product: r.product, issue: r.issue })}
            selected={(r, col) => col === 'issue' && pick?.product === r.product && pick.issue === r.issue}
            csvName="complaints-by-issue.csv"
            empty="No complaints in this date range."
            cols={[
              { key: 'issue', label: 'Issue' },
              { key: 'product', label: 'Product' },
              { key: 'complaints', label: 'Complaints', num: true, heat: 'orange' },
              { key: 'open', label: 'Not resolved', num: true },
              { key: 'share', label: '% of product', num: true, sum: false, render: (r) => r.share },
            ]}
          />
        </div>
      </div>
      <div id="cp-list" className="anchor" />
      <DataTable
        title={pick?.any ? `Complaints for ${pick.product}` : tab === 'open' ? 'Complaints not resolved' : tab === 'resolved' ? 'Resolved complaints' : 'All complaints'}
        subtitle={pick?.any ? undefined : tab === 'open' ? 'Every open complaint, any date.' : `${tab === 'resolved' ? 'Resolved' : 'Added'} ${fmtDate(range.from)} – ${fmtDate(range.to)}.`}
        chips={<>{LISTS.map(([t, label]) => (
          <button key={t} className={`chip${!pick?.any && tab === t ? ' on' : ''}`} aria-pressed={!pick?.any && tab === t} onClick={() => openTab(t)}>{label} ({(t === 'open' ? open : t === 'resolved' ? resolved : ranged).length})</button>
        ))}{tab !== 'open' && !pick?.any ? <DateRange value={range} onChange={onRange} compact /> : null}</>}
        rows={rows as (Row & Record<string, unknown>)[]}
        cols={cols as Col<Row & Record<string, unknown>>[]}
        search
        pageSize={50}
        csvName={`complaints-${tab}.csv`}
        resetPageOn={`${tab}|${pick?.product}|${pick?.issue}`}
        filterNote={pick ? (
          <span className="filter-note">
            Showing {pick.any ? `every complaint for ${pick.product}, any date` : pick.issue !== undefined ? `${pick.product} · ${pick.issue}` : pick.product}
            <button onClick={() => setPick(null)} aria-label="Clear filter"><Icon name="x" size={12} /> Clear</button>
          </span>
        ) : undefined}
        empty={list === null ? 'Loading complaints…' : tab === 'open' ? 'No open complaints.' : tab === 'resolved' ? 'No complaints were resolved in this date range. Pick other dates above.' : 'No complaints in this date range.'}
      />
      {picked ? <NewComplaint hit={picked} onClose={() => setPicked(null)} onSaved={(c, msg) => { upsert(c); setPicked(null); setTab('open'); setUndoId(null); setNote(msg ?? `Complaint added for ${c.order_name}.`); }} /> : null}
      {resolving ? <Resolve c={resolving} onClose={() => setResolving(null)} onDone={(c) => { upsert(c); setResolving(null); setNote(`${c.order_name}: complaint resolved.`); }} /> : null}
      {removing ? <ConfirmRemove c={removing} onClose={() => setRemoving(null)} onYes={() => { const c = removing; setRemoving(null); remove(c, true); }} /> : null}
      {editing ? <EditComplaint c={editing} onClose={() => setEditing(null)} onDone={(c) => { upsert(c); setEditing(null); }} /> : null}
      {panel ? <OrderPanel orderKey={panel} onClose={() => setPanel(null)} onOpenOrder={setPanel} /> : null}
    </>
  );
}
