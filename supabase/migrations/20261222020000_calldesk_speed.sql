-- Make calls: load faster.

-- 1) v_aisensy_confirmed looks for an extra sheet named "aisensy". Without an index it read every row of every
--    extra sheet (the packing video log alone is tens of thousands) for each order list and report.
create index if not exists sheet_rows_aisensy_idx on public.sheet_rows (order_key)
  where source ilike '%aisensy%' and order_key is not null;

-- 2) Customer details, tags and customer history for every order of a date range, in one request.
--    Make calls used to ask in about 27 small requests, and only after the order list had arrived.
--    The outcome rule is order_outcome() written for many orders at once: change both together.
--    h = [orders, returns, cancelled, delivered, in transit] of that customer (same mobile number).
create or replace function public.calldesk_customers(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public set jit = off as $$
declare result jsonb;
begin
  if not public.is_staff() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  with
  mine as (
    select o.order_key, o.customer_name, o.phone, o.phone10, o.total, o.tags
      from orders o where o.order_date between p_from and p_to
  ),
  theirs as (
    select o.phone10, o.order_key, o.order_date, o.cancelled_at, o.ship_status, o.delivered_at,
           coalesce(o.fulfillment_status, '') as ful
      from orders o where o.phone10 in (select m.phone10 from mine m where m.phone10 is not null)
  ),
  ret as (select distinct r.order_key from returns r where r.order_key is not null),
  wh as (select w.order_key, max(w.processed_date) as processed_date from wh_orders w
          where w.processed and w.order_key is not null group by w.order_key),
  calls as (select distinct on (c.order_key) c.order_key, c.action_norm from cs_calls c
             where c.order_key is not null order by c.order_key, c.row_num desc),
  outcomes as (
    select t.phone10,
      case
        when ret.order_key is not null then 'returned'
        when t.cancelled_at is not null then 'cancelled'
        when t.delivered_at is not null or t.ship_status in ('DELIVERED', 'PICKED_UP') then 'delivered'
        when t.ship_status in ('IN_TRANSIT', 'OUT_FOR_DELIVERY', 'ATTEMPTED_DELIVERY', 'CARRIER_PICKED_UP', 'READY_FOR_PICKUP',
                               'FAILURE', 'NOT_DELIVERED') then 'in_transit'
        when (t.ful ilike '%fulfilled%' and t.ful not ilike 'unfulfilled%') or wh.order_key is not null
          then case when coalesce(wh.processed_date, t.order_date) <= (now() at time zone 'Asia/Kolkata')::date - 10
                    then 'delivered' else 'in_transit' end
        when calls.action_norm = 'Cancel' then 'cancelled'
        else 'not_shipped'
      end as outcome
    from theirs t
    left join ret on ret.order_key = t.order_key
    left join wh on wh.order_key = t.order_key
    left join calls on calls.order_key = t.order_key
  ),
  hist as (
    select phone10, jsonb_build_array(count(*), count(*) filter (where outcome = 'returned'),
             count(*) filter (where outcome = 'cancelled'), count(*) filter (where outcome = 'delivered'),
             count(*) filter (where outcome = 'in_transit')) as h
      from outcomes group by phone10
  )
  select coalesce(jsonb_agg(jsonb_build_object('order_key', m.order_key, 'customer_name', m.customer_name, 'phone', m.phone,
           'total', m.total, 'tags', coalesce(m.tags, '{}'), 'phone10', m.phone10, 'h', x.h)), '[]')
    into result
    from mine m left join hist x on x.phone10 = m.phone10;
  return result;
end $$;
revoke all on function public.calldesk_customers(date, date) from public, anon;
grant execute on function public.calldesk_customers(date, date) to authenticated;
