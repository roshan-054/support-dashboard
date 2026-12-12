-- Make calls: undo a logged call, street address for the order panel, and customer history (repeat / suspicious).

-- Street address (address line 1 and 2) from Shopify's shipping address.
alter table public.orders add column if not exists address text;

-- The customer's mobile as its last 10 digits, so +91 98765 43210, 098765 43210 and 9876543210 match.
alter table public.orders add column if not exists phone10 text generated always as (
  case when length(regexp_replace(coalesce(phone, ''), '\D', '', 'g')) >= 10
       then right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10) end
) stored;
create index if not exists orders_phone10_idx on public.orders (phone10);

-- Undo: the entry stays for the record, marked undone; Apps Script removes its row from the call sheet.
alter table public.call_entries add column if not exists undone_at timestamptz;
alter table public.call_entries add column if not exists undone_by uuid references public.staff(user_id) on delete set null;
alter table public.call_entries add column if not exists sheet_removed_at timestamptz;
create index if not exists call_entries_undo_idx on public.call_entries (id) where undone_at is not null and sheet_removed_at is null;

create or replace function public.undo_call(p_id bigint)
returns public.call_entries language plpgsql security definer set search_path = public as $$
declare r public.call_entries;
begin
  if not public.is_staff() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.call_entries set undone_at = now(), undone_by = auth.uid()
   where id = p_id and undone_at is null
  returning * into r;
  if r.id is null then
    raise exception 'This call was already undone or does not exist';
  end if;
  return r;
end $$;
revoke all on function public.undo_call(bigint) from public, anon;
grant execute on function public.undo_call(bigint) to authenticated;

-- For each given order: how many orders and returns the same customer (same mobile number) has in total.
create or replace function public.customer_history(p_keys text[])
returns table (order_key text, phone10 text, orders_total int, returns_total int, cancelled_total int)
language sql stable security definer set search_path = public as $$
  with mine as (
    select o.order_key, o.phone10 from public.orders o
     where o.order_key = any(p_keys) and o.phone10 is not null and public.is_staff()
  ), theirs as (
    select o.phone10, o.order_key, o.cancelled_at,
           exists (select 1 from public.returns r where r.order_key = o.order_key) as returned
      from public.orders o
     where o.phone10 in (select distinct m.phone10 from mine m)
  ), agg as (
    select t.phone10, count(*)::int as orders_total, count(*) filter (where t.returned)::int as returns_total,
           count(*) filter (where t.cancelled_at is not null)::int as cancelled_total
      from theirs t group by t.phone10
  )
  select m.order_key, m.phone10, a.orders_total, a.returns_total, a.cancelled_total from mine m join agg a using (phone10);
$$;
revoke all on function public.customer_history(text[]) from public, anon;
grant execute on function public.customer_history(text[]) to authenticated;

-- Every order of the customer behind one order (same mobile number), newest first.
create or replace function public.customer_orders(p_key text)
returns table (order_key text, order_name text, order_date date, total numeric, payment_type text,
               cancelled boolean, returned boolean, tags text[])
language sql stable security definer set search_path = public as $$
  select o.order_key, o.order_name, o.order_date, o.total, o.payment_type, o.cancelled_at is not null,
         exists (select 1 from public.returns r where r.order_key = o.order_key), o.tags
    from public.orders o
   where public.is_staff()
     and o.phone10 = (select x.phone10 from public.orders x where x.order_key = p_key)
   order by o.order_date desc nulls last, o.order_key desc
   limit 50;
$$;
revoke all on function public.customer_orders(text) from public, anon;
grant execute on function public.customer_orders(text) to authenticated;
