import { useEffect, useState } from 'react';
import { OrderPanel, CopyButton } from './OrderPanel';
import { VideoButton } from './Videos';
import { CustomerFlagIcon } from './CustomerFlags';

// One order details pop-up for every page: any order ID button calls openOrder(key).
const EVT = 'open-order';
export const LOG_FOR = 'calldesk.logFor';

export function openOrder(key: string) {
  window.dispatchEvent(new CustomEvent(EVT, { detail: key }));
}

/** Order ID that opens the details pop-up, with a copy button. */
export function OrderLink({ orderKey, name }: { orderKey: string | null | undefined; name: string | null | undefined }) {
  const label = name || orderKey || '';
  if (!orderKey) return <>{label}</>;
  return (
    <span className="cd-order">
      <button className="cd-oid" onClick={(e) => { e.stopPropagation(); openOrder(orderKey); }} title="View order details">{label}</button>
      <CopyButton text={label} label="Copy order ID" />
      <VideoButton orderKey={orderKey} name={label} />
      <CustomerFlagIcon orderKey={orderKey} />
    </span>
  );
}

/** Mounted once in the app. "Log call" goes to Make calls and opens the call form for that order. */
export function OrderPopHost() {
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    const on = (e: Event) => setKey((e as CustomEvent<string>).detail);
    window.addEventListener(EVT, on);
    return () => window.removeEventListener(EVT, on);
  }, []);
  if (!key) return null;
  const onCallDesk = /calldesk/.test(location.hash);
  return (
    <OrderPanel
      orderKey={key}
      onClose={() => setKey(null)}
      onOpenOrder={setKey}
      onLogCall={onCallDesk ? undefined : () => { sessionStorage.setItem(LOG_FOR, key); setKey(null); location.hash = '#calldesk'; }}
    />
  );
}
