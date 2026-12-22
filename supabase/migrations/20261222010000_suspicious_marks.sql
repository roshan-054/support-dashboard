-- Customers page: customers the team marks as suspicious by hand (one row per mobile number).
-- This is separate from the automatic rule (customers who return orders).
create table if not exists public.suspicious_customers (
  phone10        text primary key check (phone10 ~ '^[0-9]{10}$'),
  reason         text,
  added_at       timestamptz not null default now(),
  added_by_name  text
);
alter table public.suspicious_customers enable row level security;
drop policy if exists suspicious_customers_read on public.suspicious_customers;
create policy suspicious_customers_read on public.suspicious_customers for select to authenticated using ((select public.is_staff()));
grant select on public.suspicious_customers to authenticated;
grant all on public.suspicious_customers to service_role;

-- Add a customer, or change the reason of one already added.
create or replace function public.mark_suspicious(p_phone text, p_reason text)
returns public.suspicious_customers language plpgsql security definer set search_path = public as $$
declare v text := right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10); r public.suspicious_customers;
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  if length(v) <> 10 then raise exception 'A 10-digit mobile number is needed'; end if;
  insert into public.suspicious_customers (phone10, reason, added_by_name)
  values (v, nullif(btrim(coalesce(p_reason, '')), ''), public.staff_name())
  on conflict (phone10) do update set reason = excluded.reason
  returning * into r;
  return r;
end $$;
revoke all on function public.mark_suspicious(text, text) from public, anon;
grant execute on function public.mark_suspicious(text, text) to authenticated;

create or replace function public.unmark_suspicious(p_phone10 text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  delete from public.suspicious_customers where phone10 = p_phone10;
end $$;
revoke all on function public.unmark_suspicious(text) from public, anon;
grant execute on function public.unmark_suspicious(text) to authenticated;

-- The marked customers with their order history.
create or replace function public.suspicious_marks()
returns table (phone10 text, reason text, added_at timestamptz, added_by_name text, name text, last_key text,
               orders int, returns int, cancelled int, last_date date)
language sql stable security definer set search_path = public set jit = off as $$
  select s.phone10, s.reason, s.added_at, s.added_by_name, c.name, c.last_key,
         c.orders, c.returns, c.cancelled, c.last_date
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
   where (select public.is_staff())
   order by s.added_at desc;
$$;
revoke all on function public.suspicious_marks() from public, anon;
grant execute on function public.suspicious_marks() to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.suspicious_customers;
    exception when duplicate_object then null;
    end;
  end if;
end $$;
