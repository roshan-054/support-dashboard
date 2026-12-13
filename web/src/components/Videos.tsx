import { useEffect, useState, useSyncExternalStore } from 'react';
import { db } from '../api';
import { Icon } from './Icon';

// Packing / return recording videos (VMS OrderLog tab, added under Settings > More sheets).
// Any VideoButton asks for its order; the asks are batched into one query.
export type Video = {
  order_key: string; drive_id: string | null; url: string | null; recorded_at: string | null;
  kind: string | null; platform: string | null; size: string | null; status: string | null; playback: string | null;
};

const cache = new Map<string, Video[]>();
const queue = new Set<string>();
const subs = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let version = 0;
let missing = false; // the view isn't there yet (migration not applied): stop asking

function notify() { version++; subs.forEach((f) => f()); }

async function flush() {
  timer = null;
  const keys = [...queue];
  queue.clear();
  for (let i = 0; i < keys.length; i += 150) {
    const part = keys.slice(i, i + 150);
    const r = await db().from('v_order_videos').select('order_key,drive_id,url,recorded_at,kind,platform,size,status,playback').in('order_key', part);
    if (r.error) { if (/v_order_videos|does not exist|schema cache/i.test(r.error.message)) missing = true; part.forEach((k) => cache.set(k, [])); continue; }
    const by = new Map<string, Video[]>();
    for (const v of (r.data ?? []) as Video[]) by.set(v.order_key, [...(by.get(v.order_key) ?? []), v]);
    part.forEach((k) => cache.set(k, by.get(k) ?? []));
  }
  notify();
}

function want(key: string) {
  if (missing || cache.has(key) || queue.has(key)) return;
  queue.add(key);
  if (!timer) timer = setTimeout(flush, 30);
}

function useVideos(key: string | null | undefined): Video[] | undefined {
  useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => version);
  useEffect(() => { if (key) want(key); }, [key]);
  return key ? cache.get(key) : undefined;
}

export const isGone = (v: Video) => /trash|delet|remov|expir/i.test(v.playback ?? '');
const fileId = (v: Video) => v.drive_id || v.url?.match(/\/d\/([\w-]+)/)?.[1] || null;
export const viewUrl = (v: Video) => { const id = fileId(v); return id ? `https://drive.google.com/file/d/${id}/view` : v.url ?? ''; };
export const previewUrl = (v: Video) => { const id = fileId(v); return id ? `https://drive.google.com/file/d/${id}/preview` : v.url ?? ''; };
export const downloadUrl = (v: Video) => { const id = fileId(v); return id ? `https://drive.google.com/uc?export=download&id=${id}` : v.url ?? ''; };

const EVT = 'open-video';
function openVideos(key: string, name: string) {
  window.dispatchEvent(new CustomEvent(EVT, { detail: { key, name } }));
}

/** Camera icon beside an order ID when the order has a recording. Opens the video pop-up. */
export function VideoButton({ orderKey, name }: { orderKey: string | null | undefined; name?: string | null }) {
  const vids = useVideos(orderKey);
  if (!orderKey || !vids?.length) return null;
  const live = vids.filter((v) => !isGone(v));
  const title = live.length ? `Packing video${live.length > 1 ? `s (${live.length})` : ''}: play or download` : 'Video was deleted from Drive';
  return (
    <button className={`vid-btn${live.length ? '' : ' gone'}`} title={title} aria-label={title}
      onClick={(e) => { e.stopPropagation(); openVideos(orderKey, name || `#${orderKey}`); }}>
      <Icon name="video" size={14} />
    </button>
  );
}

function VideoLinks({ v }: { v: Video }) {
  if (isGone(v)) return <span className="muted">Deleted from Drive{v.playback ? ` · ${v.playback.replace(/^video\s*/i, '')}` : ''}</span>;
  return (
    <span className="vid-links">
      <a className="btn-sm" href={viewUrl(v)} target="_blank" rel="noreferrer"><Icon name="play" size={12} /> Open</a>
      <a className="btn-sm" href={downloadUrl(v)} target="_blank" rel="noreferrer"><Icon name="download" size={12} /> Download</a>
    </span>
  );
}

const meta = (v: Video) => [v.kind, v.recorded_at, v.size, v.platform].filter(Boolean).join(' · ');

/** Videos section for the order details pop-up. Shows nothing when the order has none. */
export function OrderVideos({ orderKey }: { orderKey: string }) {
  const vids = useVideos(orderKey);
  if (!vids?.length) return null;
  return (
    <section className="op-sec">
      <h3>Packing video{vids.length > 1 ? 's' : ''}</h3>
      <ul className="vid-list">
        {vids.map((v, i) => (
          <li key={i}>
            <button className="vid-row" disabled={isGone(v)} onClick={() => openVideos(orderKey, `#${orderKey}`)}>
              <Icon name="video" size={15} /><span>{meta(v) || 'Recording'}</span>
            </button>
            <VideoLinks v={v} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Mounted once in the app: the player pop-up with Open in Drive and Download. */
export function VideoPopHost() {
  const [open, setOpen] = useState<{ key: string; name: string } | null>(null);
  const [pick, setPick] = useState(0);
  useEffect(() => {
    const on = (e: Event) => { setOpen((e as CustomEvent<{ key: string; name: string }>).detail); setPick(0); };
    window.addEventListener(EVT, on);
    return () => window.removeEventListener(EVT, on);
  }, []);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [open]);
  const vids = open ? cache.get(open.key) ?? [] : [];
  if (!open) return null;
  const live = vids.filter((v) => !isGone(v));
  const v = live[Math.min(pick, live.length - 1)];
  return (
    <>
      <div className="card-backdrop light vid-backdrop" onClick={() => setOpen(null)} />
      <div className="card vid-pop" role="dialog" aria-modal="true" aria-label={`Video for ${open.name}`}>
        <header className="op-head">
          <div>
            <div className="op-id"><Icon name="video" size={16} /> {open.name}</div>
            <div className="op-sub">{v ? meta(v) : 'This video was deleted from Drive.'}</div>
          </div>
          <button className="icon-btn" onClick={() => setOpen(null)} aria-label="Close"><Icon name="x" size={14} /></button>
        </header>
        {live.length > 1 ? (
          <div className="vid-tabs">
            {live.map((x, i) => <button key={i} className={`chip${i === pick ? ' on' : ''}`} onClick={() => setPick(i)}>{x.kind || `Video ${i + 1}`}{x.recorded_at ? ` · ${x.recorded_at}` : ''}</button>)}
          </div>
        ) : null}
        {v ? (
          <>
            <div className="vid-frame"><iframe key={previewUrl(v)} src={previewUrl(v)} title="Order video" allow="autoplay; fullscreen" allowFullScreen /></div>
            <div className="vid-foot">
              <span className="muted">If the player stays blank, sign in to Google with an account that can see the VMS Drive folder.</span>
              <VideoLinks v={v} />
            </div>
          </>
        ) : null}
      </div>
    </>
  );
}
