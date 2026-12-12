-- Count every call attempt, not one per sheet row.
-- The call sheet keeps one row per order and support raises "Call Attempt 1 -> 2 -> 3" on that same row, so
-- earlier attempts disappear. call_attempts keeps one row per (order, attempt number), written by a trigger
-- whenever a cs_calls row is added or its attempt number goes up, dated with the calling date at that moment.
create table if not exists public.call_attempts (
  id           bigint generated always as identity primary key,
  order_key    text not null,
  attempt      int not null,
  calling_date date,
  call_done_by text,
  estimated    boolean not null default false, -- true = filled in from the sheet's attempt number, real date unknown
  created_at   timestamptz not null default now(),
  unique (order_key, attempt)
);
create index if not exists call_attempts_date_idx on public.call_attempts (calling_date);
alter table public.call_attempts enable row level security;
drop policy if exists "staff read" on public.call_attempts;
create policy "staff read" on public.call_attempts for select to authenticated using ((select public.is_staff()));
revoke all on public.call_attempts from anon;
grant select on public.call_attempts to authenticated;
grant all on public.call_attempts to service_role;

create or replace function public.attempt_no(p text) returns int language sql immutable as $$
  select least(greatest(coalesce(substring(coalesce(p, '') from '\d+')::int, 1), 1), 10)
$$;

create or replace function public.log_call_attempts() returns trigger
language plpgsql security definer set search_path = public as $$
declare k text; n int; prev int := 0;
begin
  if new.calling_date is null then return new; end if;
  k := coalesce(new.order_key, 'row:' || new.row_num);
  n := public.attempt_no(new.call_attempt);
  select coalesce(max(attempt), 0) into prev from public.call_attempts where order_key = k;
  if n > prev then
    insert into public.call_attempts (order_key, attempt, calling_date, call_done_by)
    select k, g, new.calling_date, new.call_done_by from generate_series(prev + 1, n) g
    on conflict (order_key, attempt) do nothing;
  end if;
  return new;
end $$;

drop trigger if exists cs_calls_attempts on public.cs_calls;
create trigger cs_calls_attempts after insert or update of call_attempt, calling_date on public.cs_calls
  for each row execute function public.log_call_attempts();

-- A call row removed from the sheet (e.g. an undone call): drop the attempts no other row of that order still covers.
create or replace function public.unlog_call_attempts() returns trigger
language plpgsql security definer set search_path = public as $$
declare k text; keep int;
begin
  k := coalesce(old.order_key, 'row:' || old.row_num);
  select coalesce(max(public.attempt_no(c.call_attempt)), 0) into keep
    from public.cs_calls c where coalesce(c.order_key, 'row:' || c.row_num) = k and c.calling_date is not null;
  delete from public.call_attempts where order_key = k and attempt > keep;
  return old;
end $$;
drop trigger if exists cs_calls_attempts_del on public.cs_calls;
create trigger cs_calls_attempts_del after delete on public.cs_calls
  for each row execute function public.unlog_call_attempts();

-- Calls already in the sheet: one attempt per number up to the current one, on the row's calling date
-- (the earlier attempts' real dates were overwritten in the sheet).
insert into public.call_attempts (order_key, attempt, calling_date, call_done_by, estimated)
select k, g, calling_date, call_done_by, g < n
from (
  select distinct on (coalesce(order_key, 'row:' || row_num)) coalesce(order_key, 'row:' || row_num) as k,
         public.attempt_no(call_attempt) as n, calling_date, call_done_by
  from public.cs_calls where calling_date is not null
  order by coalesce(order_key, 'row:' || row_num), public.attempt_no(call_attempt) desc, row_num desc
) s, generate_series(1, s.n) g
on conflict (order_key, attempt) do nothing;

-- dashboard(): Calls per day and calls in range now count every attempt.
create or replace function public.dashboard(p_from date, p_to date)
returns jsonb language plpgsql stable security invoker set search_path = public set jit = off as $$
declare result jsonb;
begin
  if not public.is_staff() then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  with
  o as (select * from v_order_status where order_date between p_from and p_to),
  calls as (select * from cs_calls where calling_date between p_from and p_to),
  wh as (
    select distinct on (order_key) order_key, logistic_partner
    from wh_orders
    where processed and processed_date between p_from and p_to
    order by order_key, row_num desc
  ),
  rto as (
    select distinct on (r.order_key) r.order_key,
           coalesce(nullif(btrim(w.logistic_partner), ''), nullif(btrim(r.platform), ''), 'Unknown') as partner
    from rto_calls r
    left join v_wh_latest w on w.order_key = r.order_key
    where r.rto_status ilike '%rto%'
      and r.order_key in (select order_key from wh)
    order by r.order_key, r.row_num desc
  )
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to),

    'kpis', (select jsonb_build_object(
        'orders',         count(*),
        'processed',      count(*) filter (where wh_processed),
        'not_processed',  count(*) filter (where not wh_processed),
        'prepaid',        count(*) filter (where payment_type = 'Prepaid'),
        'pop',            count(*) filter (where payment_type = 'Prepaid' and wh_processed),
        'pnp',            count(*) filter (where payment_type = 'Prepaid' and not wh_processed),
        'cod',            count(*) filter (where payment_type = 'COD'),
        'cod_processed',  count(*) filter (where payment_type = 'COD' and wh_processed),
        'codnp',          count(*) filter (where payment_type = 'COD' and not wh_processed),
        'under_review',   count(*) filter (where cs_action = 'Under Review'),
        'cs_processed',   count(*) filter (where cs_action = 'Processed'),
        'cs_cancel',      count(*) filter (where cs_action = 'Cancel'),
        'called_orders',  count(*) filter (where cs_action is not null or calling_date is not null),
        'calls_on_date',  (select count(*) from call_attempts where calling_date between p_from and p_to)
      ) from o),

    'prepaid_daily', (select coalesce(jsonb_agg(x order by x.date), '[]') from (
        select order_date as date, count(*) as total, count(*) filter (where wh_processed) as processed
        from o where payment_type = 'Prepaid' group by order_date) x),

    'cod_daily', (select coalesce(jsonb_agg(x order by x.date, x.cs_action nulls last), '[]') from (
        select order_date as date, cs_action, count(*) as total, count(*) filter (where wh_processed) as processed
        from o where payment_type = 'COD' group by order_date, cs_action) x),

    'prepaid_not_processed', (select coalesce(jsonb_agg(x order by x.order_date, x.order_key::bigint), '[]') from (
        select order_date, order_key, order_name, cs_action, call_attempt, call_done_by, calling_date, wh_remark
        from o where payment_type = 'Prepaid' and not wh_processed and order_key ~ '^\d+$') x),

    'cod_not_processed', (select coalesce(jsonb_agg(x order by x.order_date, x.order_key::bigint), '[]') from (
        select order_date, order_key, order_name, cs_action, call_attempt, call_done_by, calling_date,
               customer_response, wh_remark
        from o where payment_type = 'COD' and not wh_processed and order_key ~ '^\d+$') x),

    'orders_daily', (select coalesce(jsonb_agg(x order by x.date), '[]') from (
        select order_date as date, count(*) as total,
               count(*) filter (where payment_type = 'COD') as cod,
               count(*) filter (where payment_type = 'Prepaid') as prepaid
        from o group by order_date) x),

    'calls_daily', (select coalesce(jsonb_agg(x order by x.date), '[]') from (
        select d.date, coalesce(a.calls, 0) as calls, coalesce(c.orders, 0) as orders, coalesce(a.repeat_calls, 0) as repeat_calls
        from (select calling_date as date from calls union select calling_date from call_attempts
               where calling_date between p_from and p_to) d
        left join (select calling_date, count(distinct coalesce(order_key, 'row:' || row_num)) as orders
                     from calls group by calling_date) c on c.calling_date = d.date
        left join (select calling_date, count(*) as calls, count(*) filter (where attempt > 1) as repeat_calls
                     from call_attempts where calling_date between p_from and p_to group by calling_date) a on a.calling_date = d.date
        where d.date is not null) x),

    'call_status', (select coalesce(jsonb_agg(x order by x.date, x.reason, x.calls desc), '[]') from (
        select calling_date as date, coalesce(nullif(btrim(reason), ''), '(blank)') as reason,
               coalesce(action_norm, '(blank)') as action, count(*) as calls
        from calls group by 1, 2, 3) x),

    'under_review', (select coalesce(jsonb_agg(x order by x.order_date, x.order_key), '[]') from (
        select order_date, order_key, order_name, payment_type, call_attempt, calling_date, call_done_by,
               customer_response
        from o where cs_action = 'Under Review') x),

    'logistics', (select coalesce(jsonb_agg(x order by x.processed desc), '[]') from (
        select p.partner, p.processed, coalesce(r.rto, 0) as rto
        from (select coalesce(nullif(initcap(btrim(logistic_partner)), ''), 'Unknown') as partner, count(*) as processed
              from wh group by 1) p
        left join (select initcap(btrim(partner)) as partner, count(*) as rto from rto group by 1) r
          on r.partner = p.partner) x),

    'sync', (select coalesce(jsonb_object_agg(source, jsonb_build_object('at', synced_at, 'rows', rows, 'message', message)), '{}')
             from sync_state)
  ) into result;

  return result;
end $$;

revoke all on function public.dashboard(date, date) from public, anon;
grant execute on function public.dashboard(date, date) to authenticated;
