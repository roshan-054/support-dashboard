-- Support dashboard database.
-- Applied automatically by the Apps Script (apps-script/app.js > applyMigrations) through the Supabase
-- Management API: new files listed in supabase/migrations/index.json run once, in order.
-- Everything is private: only signed-in staff can read, and only the Apps Script (Supabase secret key, which
-- bypasses row level security) can write.

-- Which migration files have run
create table public.schema_migrations (
  version    text primary key,
  applied_at timestamptz not null default now()
);

------------------------------------------------------------------------------------------------
-- Helpers
------------------------------------------------------------------------------------------------

-- "#OD-11409", "OD-11409", "11409", " #od 11409 " -> "11409". Lets the three sources join on one key.
create or replace function public.order_key(raw text)
returns text language sql immutable parallel safe as $$
  select nullif(coalesce(substring(upper(raw) from '(\d+)\s*$'), upper(btrim(raw))), '')
$$;

-- Call sheet "Action on Order" -> one of: Processed, Cancel, Under Review, or the original text.
create or replace function public.cs_action_norm(raw text)
returns text language sql immutable parallel safe as $$
  select case
    when raw is null or btrim(raw) = '' then null
    when lower(raw) like '%under review%' or lower(raw) like '%review%' then 'Under Review'
    when lower(raw) like '%cancel%' then 'Cancel'
    when lower(raw) like 'processed%' or lower(raw) = 'process' then 'Processed'
    else btrim(raw)
  end
$$;

------------------------------------------------------------------------------------------------
-- Staff (who may sign in to the dashboard). Phase 2 uses the role for CS / warehouse actions.
------------------------------------------------------------------------------------------------
create table public.staff (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  email      text not null,
  name       text,
  role       text not null default 'viewer' check (role in ('admin', 'cs', 'warehouse', 'viewer')),
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff where user_id = auth.uid() and active)
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff where user_id = auth.uid() and active and role = 'admin')
$$;

-- Run in the SQL Editor after creating the person under Authentication > Users:
--   select add_staff('person@company.com', 'admin');
create or replace function public.add_staff(p_email text, p_role text default 'viewer', p_name text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  select id into v_id from auth.users where lower(email) = lower(btrim(p_email));
  if v_id is null then
    return 'No login with that email. Create it first under Authentication > Users > Add user.';
  end if;
  insert into public.staff (user_id, email, role, name) values (v_id, lower(btrim(p_email)), p_role, p_name)
  on conflict (user_id) do update set role = excluded.role, active = true, name = coalesce(excluded.name, public.staff.name);
  return 'Added ' || p_email || ' as ' || p_role;
end $$;
revoke all on function public.add_staff(text, text, text) from public, anon, authenticated;

------------------------------------------------------------------------------------------------
-- Orders from Shopify (every order, with Prepaid / COD). Filled by scripts/shopify-sync.mjs.
------------------------------------------------------------------------------------------------
create table public.orders (
  order_key          text primary key,                  -- "11409"
  order_name         text not null,                     -- "#OD-11409"
  shopify_id         bigint unique,
  created_at         timestamptz not null,
  order_date         date not null,                     -- created_at in India time
  payment_type       text not null check (payment_type in ('COD', 'Prepaid')),
  payment_gateways   text[],
  financial_status   text,
  fulfillment_status text,
  cancelled_at       timestamptz,
  total              numeric(12, 2),
  tags               text[],
  shopify_updated_at timestamptz,
  synced_at          timestamptz not null default now(),

  -- Phase 2: customer details for calling (filled only when the Shopify app may read customer data)
  customer_name      text,
  phone              text,
  city               text,
  state              text,

  -- Phase 2: CS confirms COD orders in the dashboard, then the warehouse marks them processed
  cs_status          text check (cs_status in ('pending', 'processed', 'cancel', 'under_review')),
  cs_note            text,
  cs_by              uuid references public.staff(user_id),
  cs_at              timestamptz,
  wh_status          text check (wh_status in ('pending', 'processed', 'cancel')),
  wh_note            text,
  wh_by              uuid references public.staff(user_id),
  wh_at              timestamptz,
  logistic_partner   text,
  awb                text
);
create index orders_date_idx on public.orders (order_date, payment_type);
create index orders_cs_idx on public.orders (cs_status) where cs_status is not null;
create index orders_wh_idx on public.orders (wh_status) where wh_status is not null;

-- Phase 2: every action taken in the dashboard, for history and to write back to the sheets
create table public.order_events (
  id         bigint generated always as identity primary key,
  order_key  text not null references public.orders(order_key) on delete cascade,
  team       text not null check (team in ('cs', 'warehouse')),
  status     text not null,
  note       text,
  call_attempt int,
  by_user    uuid references public.staff(user_id),
  at         timestamptz not null default now()
);
create index order_events_order_idx on public.order_events (order_key, at);

------------------------------------------------------------------------------------------------
-- Copies of the Google Sheets. One row per sheet row (row_num), replaced by the Apps Script sync.
-- Customer names, phones and emails are not copied.
------------------------------------------------------------------------------------------------

-- Customer support sheet, tab Order_confirmation_call
create table public.cs_calls (
  row_num           int primary key,
  calling_date      date,
  order_raw         text,
  order_key         text generated always as (public.order_key(order_raw)) stored,
  platform          text,
  reason            text,
  call_attempt      text,
  customer_response text,
  call_done_by      text,
  action            text,
  action_norm       text generated always as (public.cs_action_norm(action)) stored,
  remarks           text,
  ticket_id         text,
  status            text,
  sync_id           text,
  synced_at         timestamptz not null default now()
);
create index cs_calls_order_idx on public.cs_calls (order_key, row_num desc);
create index cs_calls_date_idx on public.cs_calls (calling_date);

-- Warehouse sheet, tab Website
create table public.wh_orders (
  row_num          int primary key,
  order_date       date,
  order_raw        text,
  order_key        text generated always as (public.order_key(order_raw)) stored,
  cs_action_status text,
  qty              numeric,
  processed_by     text,
  process_status   text,
  packed_by        text,
  logistic_partner text,
  remark           text,
  shipping_charges numeric,
  processed_date   date,
  -- processed = the warehouse filled in a status or a courier for the order
  processed        boolean generated always as (
                     order_raw is not null and btrim(order_raw) <> ''
                     and (coalesce(btrim(process_status), '') <> '' or coalesce(btrim(logistic_partner), '') <> '')
                   ) stored,
  sync_id          text,
  synced_at        timestamptz not null default now()
);
create index wh_orders_order_idx on public.wh_orders (order_key, row_num desc);
create index wh_orders_date_idx on public.wh_orders (processed_date);

-- Customer support sheet, tab RTO Calls
create table public.rto_calls (
  row_num                 int primary key,
  rto_date                date,
  platform                text,
  calling_date            date,
  order_raw               text,
  order_key               text generated always as (public.order_key(order_raw)) stored,
  reason                  text,
  rto_status              text,
  previous_calling_status text,
  current_status          text,
  cod_prepaid             text,
  sync_id                 text,
  synced_at               timestamptz not null default now()
);
create index rto_calls_order_idx on public.rto_calls (order_key);

-- Admin actions done from the dashboard (SQL runs, user changes, settings), for audit
create table public.admin_log (
  id      bigint generated always as identity primary key,
  at      timestamptz not null default now(),
  email   text,
  action  text not null,
  detail  text,
  ok      boolean
);

-- When each source last synced (shown on the dashboard; the Shopify sync keeps its cursor here)
create table public.sync_state (
  source     text primary key,
  cursor     text,
  rows       int,
  message    text,
  synced_at  timestamptz not null default now()
);

------------------------------------------------------------------------------------------------
-- Access: signed-in staff can read. Nobody can write through the public API.
------------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['schema_migrations', 'staff', 'orders', 'order_events', 'cs_calls', 'wh_orders', 'rto_calls', 'sync_state', 'admin_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('create policy "staff read" on public.%I for select to authenticated using (public.is_staff())', t);
  end loop;
end $$;

-- Explicit grants (newer Supabase projects do not grant new tables to the API roles by default)
grant usage on schema public to authenticated, service_role;
grant select on public.schema_migrations, public.staff, public.orders, public.order_events, public.cs_calls,
  public.wh_orders, public.rto_calls, public.sync_state, public.admin_log to authenticated;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Only admins see the admin log
drop policy "staff read" on public.admin_log;
create policy "admin read" on public.admin_log for select to authenticated using (public.is_admin());

------------------------------------------------------------------------------------------------
-- Latest state of each order across the three sources
------------------------------------------------------------------------------------------------
create view public.v_call_latest with (security_invoker = true) as
  select distinct on (order_key) *
  from public.cs_calls
  where order_key is not null
  order by order_key, row_num desc;

create view public.v_wh_latest with (security_invoker = true) as
  select distinct on (order_key) *
  from public.wh_orders
  where order_key is not null
  order by order_key, processed desc, row_num desc;

create view public.v_order_status with (security_invoker = true) as
  select
    o.order_key, o.order_name, o.order_date, o.payment_type, o.cancelled_at, o.financial_status,
    c.action_norm   as cs_action,
    c.calling_date, c.call_attempt, c.call_done_by, c.customer_response, c.reason as call_reason,
    coalesce(w.processed, false) as wh_processed,
    w.process_status as wh_status, w.logistic_partner, w.processed_date, w.remark as wh_remark
  from public.orders o
  left join public.v_call_latest c on c.order_key = o.order_key
  left join public.v_wh_latest  w on w.order_key = o.order_key;

grant select on public.v_call_latest, public.v_wh_latest, public.v_order_status to authenticated, service_role;

------------------------------------------------------------------------------------------------
-- Everything the dashboard shows for a date range, in one call
------------------------------------------------------------------------------------------------
create or replace function public.dashboard(p_from date, p_to date)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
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
        'calls_on_date',  (select count(*) from calls)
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
        select calling_date as date, count(*) as calls, count(distinct order_key) as orders
        from calls group by calling_date) x),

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
