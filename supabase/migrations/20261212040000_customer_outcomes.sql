-- Customer history with what happened to each order: delivered, in transit, not shipped, returned or cancelled.
-- Delivered = shipped (Shopify fulfilled or processed in the warehouse sheet), not returned, and placed 10+ days ago.
create or replace function public.order_outcome(p_key text, p_date date, p_cancelled timestamptz, p_fulfillment text)
returns text language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from public.returns r where r.order_key = p_key) then 'returned'
    when p_cancelled is not null then 'cancelled'
    when coalesce(p_fulfillment, '') ilike '%fulfilled%' and coalesce(p_fulfillment, '') not ilike 'unfulfilled%'
         or exists (select 1 from public.wh_orders w where w.order_key = p_key and w.processed)
      then case when p_date <= (now() at time zone 'Asia/Kolkata')::date - 10 then 'delivered' else 'in_transit' end
    else 'not_shipped'
  end;
$$;
revoke all on function public.order_outcome(text, date, timestamptz, text) from public, anon;

drop function if exists public.customer_history(text[]);
create function public.customer_history(p_keys text[])
returns table (order_key text, phone10 text, orders_total int, returns_total int, cancelled_total int,
               delivered_total int, in_transit_total int)
language sql stable security definer set search_path = public as $$
  with mine as (
    select o.order_key, o.phone10 from public.orders o
     where o.order_key = any(p_keys) and o.phone10 is not null and public.is_staff()
  ), theirs as (
    select o.phone10, public.order_outcome(o.order_key, o.order_date, o.cancelled_at, o.fulfillment_status) as outcome
      from public.orders o
     where o.phone10 in (select distinct m.phone10 from mine m)
  ), agg as (
    select t.phone10, count(*)::int as orders_total,
           count(*) filter (where t.outcome = 'returned')::int as returns_total,
           count(*) filter (where t.outcome = 'cancelled')::int as cancelled_total,
           count(*) filter (where t.outcome = 'delivered')::int as delivered_total,
           count(*) filter (where t.outcome = 'in_transit')::int as in_transit_total
      from theirs t group by t.phone10
  )
  select m.order_key, m.phone10, a.orders_total, a.returns_total, a.cancelled_total, a.delivered_total, a.in_transit_total
    from mine m join agg a using (phone10);
$$;
revoke all on function public.customer_history(text[]) from public, anon;
grant execute on function public.customer_history(text[]) to authenticated;

drop function if exists public.customer_orders(text);
create function public.customer_orders(p_key text)
returns table (order_key text, order_name text, order_date date, total numeric, payment_type text,
               cancelled boolean, returned boolean, tags text[], outcome text)
language sql stable security definer set search_path = public as $$
  select o.order_key, o.order_name, o.order_date, o.total, o.payment_type, o.cancelled_at is not null,
         exists (select 1 from public.returns r where r.order_key = o.order_key), o.tags,
         public.order_outcome(o.order_key, o.order_date, o.cancelled_at, o.fulfillment_status)
    from public.orders o
   where public.is_staff()
     and o.phone10 = (select x.phone10 from public.orders x where x.order_key = p_key)
   order by o.order_date desc nulls last, o.order_key desc
   limit 50;
$$;
revoke all on function public.customer_orders(text) from public, anon;
grant execute on function public.customer_orders(text) to authenticated;
