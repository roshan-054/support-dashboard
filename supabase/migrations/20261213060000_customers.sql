-- Customers page: repeat customers, coupon codes and customers who keep returning orders.
-- A customer = one mobile number (orders.phone10). Lifetime = every order the dashboard has from Shopify.

-- Coupon / discount codes used on each Shopify order (upper case), filled by Apps Script.
alter table public.orders add column if not exists discount_codes text[];
create index if not exists orders_discount_idx on public.orders using gin (discount_codes) where discount_codes is not null;

-- Apps Script backfill: set the codes of many orders in one call. p = [{"k": "11409", "c": ["SAVE10"]}, ...]
create or replace function public.set_discount_codes(p jsonb)
returns int language sql security definer set search_path = public as $$
  with x as (
    select e->>'k' as k, array(select upper(btrim(v)) from jsonb_array_elements_text(e->'c') v where btrim(v) <> '') as c
      from jsonb_array_elements(p) e
  ), u as (
    update public.orders o set discount_codes = x.c from x where o.order_key = x.k returning 1
  )
  select count(*)::int from u;
$$;
revoke all on function public.set_discount_codes(jsonb) from public, anon, authenticated;
grant execute on function public.set_discount_codes(jsonb) to service_role;

create or replace function public.customers_report(p_from date, p_to date)
returns jsonb language sql stable security definer set search_path = public set jit = off as $$
  with ok as (select (select public.is_staff()) as yes),
  ret as (
    select distinct r.order_key from public.returns r where r.order_key is not null
  ),
  o as (
    select x.order_key, x.order_name, x.order_date, x.created_at, x.total, x.payment_type, x.phone10,
           x.customer_name, x.city, x.state, x.cancelled_at, x.discount_codes,
           (x.order_key in (select order_key from ret)) as returned,
           (x.order_date between p_from and p_to) as in_range
      from public.orders x, ok
     where ok.yes
  ),
  c as (  -- one row per customer
    select o.phone10,
           (array_agg(o.customer_name order by o.created_at desc) filter (where o.customer_name is not null))[1] as name,
           (array_agg(coalesce(o.city, '') || case when o.state is not null then ', ' || o.state else '' end order by o.created_at desc))[1] as place,
           (array_agg(o.order_key order by o.created_at desc))[1] as last_key,
           count(*)::int as orders,
           count(*) filter (where o.returned)::int as returns,
           count(*) filter (where o.cancelled_at is not null)::int as cancelled,
           coalesce(sum(o.total) filter (where o.cancelled_at is null), 0) as spend,
           min(o.order_date) as first_date, max(o.order_date) as last_date,
           count(*) filter (where o.in_range)::int as orders_range,
           count(*) filter (where o.in_range and o.returned)::int as returns_range,
           coalesce(sum(o.total) filter (where o.in_range and o.cancelled_at is null), 0) as spend_range
      from o where o.phone10 is not null
     group by o.phone10
  ),
  sus as (  -- same rule as the Make calls flag: 2+ returns, or 2+ orders with a return
    select * from c where c.returns >= 2 or (c.orders >= 2 and c.returns >= 1)
  ),
  co as (  -- each coupon use in the range
    select o.*, u.code
      from o, unnest(o.discount_codes) u(code)
     where o.in_range and o.discount_codes is not null
  )
  select case when not (select yes from ok) then null else jsonb_build_object(
    'coupons_ready', exists (select 1 from public.orders where discount_codes is not null),
    'summary', jsonb_build_object(
      'customers_range', (select count(*) from c where c.orders_range > 0),
      'repeat_range', (select count(*) from c where c.orders_range > 0 and c.orders >= 2),
      'new_range', (select count(*) from c where c.orders_range > 0 and c.first_date >= p_from),
      'customers_all', (select count(*) from c),
      'repeat_all', (select count(*) from c where c.orders >= 2),
      'coupon_orders', (select count(distinct co.order_key) from co),
      'coupon_customers', (select count(distinct co.phone10) from co),
      'coupon_codes', (select count(distinct co.code) from co),
      'suspicious_all', (select count(*) from sus),
      'suspicious_range', (select count(*) from sus where sus.orders_range > 0),
      'suspicious_returns_range', (select coalesce(sum(sus.returns_range), 0) from sus)
    ),
    'repeat', coalesce((select jsonb_agg(to_jsonb(r) order by r.orders_range desc, r.orders desc, r.last_date desc) from (
        select c.phone10, c.name, c.place, c.last_key, c.orders, c.orders_range, c.returns, c.cancelled,
               round(c.spend) as spend, round(c.spend_range) as spend_range, c.first_date, c.last_date
          from c where c.orders >= 2 and c.orders_range > 0
         order by c.orders_range desc, c.orders desc limit 1000) r), '[]'::jsonb),
    'coupons', coalesce((select jsonb_agg(to_jsonb(r) order by r.uses desc, r.code) from (
        select co.code, count(distinct co.order_key)::int as uses, count(distinct co.phone10)::int as customers,
               round(coalesce(sum(co.total) filter (where co.cancelled_at is null), 0)) as revenue,
               count(*) filter (where co.payment_type = 'COD')::int as cod,
               count(*) filter (where co.returned)::int as returned,
               count(*) filter (where co.cancelled_at is not null)::int as cancelled
          from co group by co.code) r), '[]'::jsonb),
    'coupon_orders', coalesce((select jsonb_agg(to_jsonb(r) order by r.order_date desc, r.order_key desc) from (
        select o.order_key, o.order_name, o.order_date, o.customer_name as name, o.phone10, o.place, o.discount_codes as codes,
               o.total, o.payment_type, o.returned, o.cancelled_at is not null as cancelled,
               coalesce(c.orders, 1) as customer_orders, coalesce(c.returns, 0) as customer_returns
          from (select o.*, coalesce(o.city, '') || case when o.state is not null then ', ' || o.state else '' end as place from o) o
          left join c using (phone10)
         where o.in_range and o.discount_codes is not null and cardinality(o.discount_codes) > 0
         order by o.order_date desc limit 2000) r), '[]'::jsonb),
    'suspicious', coalesce((select jsonb_agg(to_jsonb(r) order by r.returns desc, r.returns_range desc, r.last_date desc) from (
        select s.phone10, s.name, s.place, s.last_key, s.orders, s.returns, s.cancelled,
               round(100.0 * s.returns / nullif(s.orders, 0)) as return_pct,
               s.orders_range, s.returns_range, s.first_date, s.last_date
          from sus s order by s.returns desc limit 1000) r), '[]'::jsonb)
  ) end;
$$;
revoke all on function public.customers_report(date, date) from public, anon;
grant execute on function public.customers_report(date, date) to authenticated;
