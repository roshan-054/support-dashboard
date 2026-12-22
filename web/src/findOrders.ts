import { db } from './api';

export type Hit = { order_key: string; order_name: string; order_date: string; payment_type: string; total: number | null; customer_name: string | null;
  phone: string | null; email?: string | null; tags: string[] | null; cancelled_at: string | null };

/** Search every order (any date) by order ID, phone number or email. Newest first, at most 12. */
export async function searchOrders(text: string): Promise<{ hits: Hit[]; error: string }> {
  const t = text.trim();
  const digits = t.replace(/\D/g, '');
  const safe = t.replace(/[(),*%"]/g, '');
  const ors: string[] = [];
  if (t.includes('@')) ors.push(`email.ilike.*${safe.toLowerCase()}*`);
  else {
    ors.push(`order_name.ilike.*${safe}*`);
    if (digits.length >= 3 && digits.length <= 7) ors.push(`order_key.eq.${digits}`);
    if (digits.length >= 6) ors.push(`phone10.like.*${digits.length > 10 ? digits.slice(-10) : digits}*`);
  }
  const cols = 'order_key,order_name,order_date,payment_type,total,customer_name,phone,tags,cancelled_at';
  let r: { data: unknown[] | null; error: { message: string } | null } = await db().from('orders').select(cols + (t.includes('@') ? ',email' : '')).or(ors.join(',')).order('order_date', { ascending: false }).limit(12);
  if (r.error) r = await db().from('orders').select(cols).ilike('order_name', `%${safe}%`).order('order_date', { ascending: false }).limit(12);
  if (r.error) return { hits: [], error: t.includes('@') ? 'Email search starts working after the next Shopify sync.' : r.error.message };
  return { hits: (r.data ?? []) as unknown as Hit[], error: '' };
}
