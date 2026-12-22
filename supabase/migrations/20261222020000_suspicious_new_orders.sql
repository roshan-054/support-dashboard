-- Customers page: show when a customer on the suspicious list orders again after being added.
-- new_orders = every order placed after the customer was added; new_open = those not yet shipped or cancelled (by Shopify or CS).
drop function if exists public.suspicious_marks();
create function public.suspicious_marks()
returns table (phone10 text, reason text, added_at timestamptz, added_by_name text, name text, last_key text,
               orders int, returns int, cancelled int, last_date date,
               new_orders int, new_open int, new_key text, new_name text, new_date date, new_type text)
language sql stable security definer set search_path = public set jit = off as $$
  select s.phone10, s.reason, s.added_at, s.added_by_name, c.name, c.last_key,
         c.orders, c.returns, c.cancelled, c.last_date,
         n.new_orders, n.new_open, n.new_key, n.new_name, n.new_date, n.new_type
    from public.suspicious_customers s
    cross join lateral (
      select (array_agg(o.customer_name order by o.created_at desc) filter (where o.customer_name is not null))[1] as name,
             (array_agg(o.order_key order by o.created_at desc))[1] as last_key,
             count(*)::int as orders,
             count(*) filter (where exists (select 1 from public.returns r where r.order_key = o.order_key))::int as returns,
             count(*) filter (where o.cancelled_at is not null)::int as cancelled,
             max(o.order_date) as last_date
        from public.orders o where o.phone10 = s.phone10
    ) c
    cross join lateral (
      -- the order to show: the newest one still waiting, else the newest one
      select count(*)::int as new_orders,
             count(*) filter (where x.open)::int as new_open,
             (array_agg(x.order_key order by x.open desc, x.created_at desc))[1] as new_key,
             (array_agg(x.order_name order by x.open desc, x.created_at desc))[1] as new_name,
             (array_agg(x.order_date order by x.open desc, x.created_at desc))[1] as new_date,
             (array_agg(x.payment_type order by x.open desc, x.created_at desc))[1] as new_type
        from (
          select o.order_key, o.order_name, o.order_date, o.payment_type, o.created_at,
                 public.order_outcome(o.order_key, o.order_date, o.cancelled_at, o.fulfillment_status) = 'not_shipped' as open
            from public.orders o where o.phone10 = s.phone10 and o.created_at > s.added_at
        ) x
    ) n
   where (select public.is_staff())
   order by (n.new_open > 0) desc, s.added_at desc;
$$;
revoke all on function public.suspicious_marks() from public, anon;
grant execute on function public.suspicious_marks() to authenticated;
