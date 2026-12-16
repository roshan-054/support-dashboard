import { useEffect, useState } from 'react';
import { db } from './api';

/** The lists in the Log call form. Defaults copy the call sheet's dropdowns; admins change them in Settings > Make calls. */
export type CallOptions = {
  callers: string[]; actions: string[]; reasons: string[]; responses: string[]; attempts: string[]; statuses: string[]; platforms: string[];
  /** Complaints: the types and the common issue tags (Settings > Complaints). */
  ctypes: string[]; issues: string[];
};

export const DEFAULT_CALL_OPTIONS: CallOptions = {
  callers: ['Prince', 'Vishal', 'Shivansh', 'Anjali', 'Bhoomi'],
  actions: ['Processed', 'CANCEL', 'Under Review', 'HOLD', 'Follow up', 'No action required', 'Re -Order'],
  reasons: ['COD Orders Confirmation', 'Call not pickup', 'Wrong Address', 'Wrong Number', 'address incomplete', 'pincode not servicable',
    'RTO / NDR', 'Not Delivered Order', 'Customer Refused to accept order', 'Prepaid Orders Issue', 'Payment Failed', 'Lost'],
  responses: ['confirmed the order', 'Customer did not answered the call', 'Customer wants to cancel the order', 'Switched off / not reachable', 'Asked to call later'],
  attempts: ['Call Attempt 1', 'Call Attempt 2', 'Call Attempt 3', 'Call Attempt 0'],
  statuses: ['Done', 'In Progress', 'Not Done'],
  platforms: ['Website', 'Shiprocket', 'E-kart', 'Amozon shipping'],
  ctypes: ['Damaged product', 'Wrong product', 'Missing item', 'Quality issue', 'Delivery delay', 'Not delivered', 'Refund / return', 'Payment issue', 'Other'],
  issues: ['Size / length', 'Damaged / broken', 'Wrong product', 'Missing item', 'Colour / design different', 'Poor quality', 'Late delivery', 'Other'],
};

/** Labels for Settings, in the order the form shows them. */
export const CALL_OPTION_LABELS: [keyof CallOptions, string, string][] = [
  ['callers', 'Call done by', 'The people who make calls.'],
  ['actions', 'Action on order', 'Buttons at the top of the form.'],
  ['responses', 'Customer response', 'Suggestions; support can still type anything.'],
  ['reasons', 'Reason to call', 'The first one is picked by default.'],
  ['attempts', 'Call attempt', ''],
  ['statuses', 'Status', 'The first one is picked by default.'],
  ['platforms', 'Platform', 'The first one is picked by default.'],
];

/** Labels for Settings > Complaints. */
export const COMPLAINT_OPTION_LABELS: [keyof CallOptions, string, string][] = [
  ['issues', 'Common issue tags', 'Short tags support picks for each complaint, e.g. Size / length. Common issues and Top issue count by these. The full complaint goes in the details box.'],
  ['ctypes', 'Complaint type', 'Buttons in the Add complaint form.'],
];

const clean = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))] : []);

export function withDefaults(data: Partial<Record<keyof CallOptions, unknown>> | null | undefined): CallOptions {
  const out = { ...DEFAULT_CALL_OPTIONS };
  for (const k of Object.keys(out) as (keyof CallOptions)[]) {
    const list = clean(data?.[k]);
    if (list.length) out[k] = list;
  }
  return out;
}

export async function loadCallOptions(): Promise<{ options: CallOptions; ready: boolean }> {
  const { data, error } = await db().from('call_settings').select('data').eq('id', 1).maybeSingle();
  return { options: withDefaults((data as { data?: Partial<CallOptions> } | null)?.data), ready: !error };
}

export function useCallOptions() {
  const [options, setOptions] = useState<CallOptions>(DEFAULT_CALL_OPTIONS);
  useEffect(() => {
    let alive = true;
    loadCallOptions().then((r) => alive && setOptions(r.options), () => {});
    return () => { alive = false; };
  }, []);
  return options;
}
