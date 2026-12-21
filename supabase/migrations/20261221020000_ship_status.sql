-- Real courier status from Shopify shipments (fulfillment displayStatus / deliveredAt). Customer history uses it
-- first; the 10-day estimate is only for orders whose courier never sent Shopify an update.
alter table public.orders add column if not exists ship_status text;
alter table public.orders add column if not exists delivered_at timestamptz;

-- Apps Script saves shipment status for many orders at once: [{k: order_key, s: status, d: delivered_at}]
create or replace function public.set_ship_status(p jsonb)
returns int language sql security definer set search_path = public as $$
  with x as (
    select e->>'k' as k, nullif(e->>'s', '') as s, nullif(e->>'d', '')::timestamptz as d from jsonb_array_elements(p) e
  ), u as (
    update public.orders o set ship_status = x.s, delivered_at = x.d
      from x where o.order_key = x.k
       and (o.ship_status is distinct from x.s or o.delivered_at is distinct from x.d)
    returning 1
  )
  select count(*)::int from u;
$$;
revoke all on function public.set_ship_status(jsonb) from public, anon, authenticated;
grant execute on function public.set_ship_status(jsonb) to service_role;

create or replace function public.order_outcome(p_key text, p_date date, p_cancelled timestamptz, p_fulfillment text)
returns text language sql stable security definer set search_path = public as $$
  with s as (select o.ship_status as st, o.delivered_at as dl from public.orders o where o.order_key = p_key)
  select case
    when exists (select 1 from public.returns r where r.order_key = p_key) then 'returned'
    when p_cancelled is not null then 'cancelled'
    -- the courier's own word, when it reached Shopify
    when (select dl from s) is not null or (select st from s) in ('DELIVERED', 'PICKED_UP') then 'delivered'
    when (select st from s) in ('IN_TRANSIT', 'OUT_FOR_DELIVERY', 'ATTEMPTED_DELIVERY', 'CARRIER_PICKED_UP', 'READY_FOR_PICKUP',
                                'FAILURE', 'NOT_DELIVERED') then 'in_transit'
    -- no courier update: estimate from the day it was packed
    when coalesce(p_fulfillment, '') ilike '%fulfilled%' and coalesce(p_fulfillment, '') not ilike 'unfulfilled%'
         or exists (select 1 from public.wh_orders w where w.order_key = p_key and w.processed)
      then case when coalesce((select max(w.processed_date) from public.wh_orders w where w.order_key = p_key and w.processed), p_date)
                     <= (now() at time zone 'Asia/Kolkata')::date - 10
                then 'delivered' else 'in_transit' end
    when (select c.action_norm from public.cs_calls c where c.order_key = p_key order by c.row_num desc limit 1) = 'Cancel'
      then 'cancelled'
    else 'not_shipped'
  end;
$$;
revoke all on function public.order_outcome(text, date, timestamptz, text) from public, anon;
