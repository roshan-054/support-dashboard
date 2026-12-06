-- Order dashboard: complete database setup (tables, views, metrics, users, connected sheets, data checks).
-- Applied automatically by the GitHub Actions deploy (supabase db push). Safe to re-run by hand in the SQL Editor too.

-- Order dashboard: Phase 1 tables (orders, order items, calls, activity log)
-- Paste all of this into Supabase > SQL Editor > New query, then click Run.
-- Safe to run more than once.

-- 1. Orders: one row per Shopify order
create table if not exists orders (
  order_no          text primary key,            -- e.g. #OD-10551
  shopify_id        text unique,
  created_at        timestamptz not null,
  customer_name     text,
  phone             text,
  email             text,
  city              text,
  state             text,
  pincode           text,
  payment_type      text,                        -- COD or Prepaid
  payment_method    text,                        -- raw gateway name from Shopify
  financial_status  text,                        -- pending, paid, refunded...
  fulfillment_status text,                       -- unfulfilled, fulfilled...
  subtotal          numeric(12,2),
  discount          numeric(12,2),
  shipping          numeric(12,2),
  total             numeric(12,2),
  discount_code     text,
  tags              text,
  source            text,
  cancelled_at      timestamptz,
  updated_at        timestamptz not null default now()
);
create index if not exists orders_created_idx on orders (created_at);
create index if not exists orders_payment_idx on orders (payment_type, created_at);

-- 2. Order items: one row per product line
create table if not exists order_items (
  id         bigint generated always as identity primary key,
  order_no   text not null references orders(order_no) on delete cascade,
  sku        text,
  name       text,
  quantity   int,
  price      numeric(12,2),
  vendor     text
);
create index if not exists order_items_order_idx on order_items (order_no);
create index if not exists order_items_sku_idx on order_items (sku);

-- 3. Calls: one row per call made by the support team (matches the call sheet)
create table if not exists calls (
  id               bigint generated always as identity primary key,
  sheet_row        int unique,                   -- S.NO / row in the call sheet, for two-way sync
  order_no         text not null,                -- normalised to #OD-12345
  call_date        date,
  customer_name    text,
  phone            text,
  email            text,
  platform         text,                         -- Website, Shiprocket...
  reason           text,                         -- COD Orders Confirmation, RTO / NDR...
  attempt          int,                          -- 0-3 from "Call Attempt N"
  customer_response text,
  agent            text,                         -- Call Done by
  action           text,                         -- Processed, CANCEL, Under Review...
  remarks          text,
  ticket_id        text,
  status           text,                         -- Done / Not Done
  updated_at       timestamptz not null default now(),
  updated_by       text
);
create index if not exists calls_order_idx on calls (order_no);
create index if not exists calls_date_idx on calls (call_date);

-- 4. Activity log: every status change, for "time to confirm", "time to ship" etc.
create table if not exists activity_log (
  id         bigint generated always as identity primary key,
  order_no   text not null,
  stage      text not null,                      -- call, warehouse, shipment, payout
  old_value  text,
  new_value  text,
  changed_by text,
  changed_at timestamptz not null default now()
);
create index if not exists activity_order_idx on activity_log (order_no, changed_at);

-- Keep updated_at fresh
create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists orders_touch on orders;
create trigger orders_touch before update on orders for each row execute function touch_updated_at();
drop trigger if exists calls_touch on calls;
create trigger calls_touch before update on calls for each row execute function touch_updated_at();

-- Lock tables: only the dashboard server and the sync script (service key) can read or write
alter table orders enable row level security;
alter table order_items enable row level security;
alter table calls enable row level security;
alter table activity_log enable row level security;
-- Order dashboard: warehouse table (matches "Orders Packed by details" sheet)
-- Run after 01_schema.sql. Paste into Supabase > SQL Editor > New query > Run.
-- Safe to run more than once.

-- One row per order handled by the warehouse.
-- The sheet has one row per product; products come from Shopify (order_items),
-- so here we keep the order-level details.
create table if not exists warehouse (
  order_no         text primary key,           -- normalised to #OD-12345
  status           text not null default 'Pending',
                   -- Pending, Packed, On Hold (issue), Shipped, Cancelled
  pack_date        date,                       -- column F in the sheet
  processed_by     text,                       -- Processed_By
  packed_by        text,                       -- Packed By
  courier          text,                       -- Logistic Partner
  issue_reason     text,                       -- Address issue, Pincode not serviceable, Courier change, High qty, Other
  remark           text,                       -- free text, as in the sheet
  shipping_charge  numeric(10,2),
  processed_date   date,
  sheet_row        int,                        -- first row of this order in the sheet, for two-way sync
  updated_at       timestamptz not null default now(),
  updated_by       text
);
create index if not exists warehouse_status_idx on warehouse (status);
create index if not exists warehouse_pack_date_idx on warehouse (pack_date);
create index if not exists warehouse_courier_idx on warehouse (courier);

drop trigger if exists warehouse_touch on warehouse;
create trigger warehouse_touch before update on warehouse for each row execute function touch_updated_at();

alter table warehouse enable row level security;
-- Order dashboard: sync flags, helper functions and the metrics the dashboard reads.
-- Run after 01 and 02. Paste into Supabase > SQL Editor > New query > Run. Safe to re-run.

-- Rows changed in the dashboard that still need writing back to the Google Sheet
alter table calls     add column if not exists sheet_dirty boolean not null default false;
alter table warehouse add column if not exists sheet_dirty boolean not null default false;
create index if not exists calls_dirty_idx on calls (sheet_dirty) where sheet_dirty;
create index if not exists warehouse_dirty_idx on warehouse (sheet_dirty) where sheet_dirty;

-- "OD-5073", "#OD- 5073" -> "#OD-5073"; plain "6245" (old numbering before March 2026) -> "#6245"
create or replace function norm_order_no(t text) returns text language sql immutable as $$
  select case when regexp_replace(coalesce(t,''), '\D', '', 'g') = '' then null
              when t ~* 'od' then '#OD-' || regexp_replace(t, '\D', '', 'g')
              else '#' || regexp_replace(t, '\D', '', 'g') end
$$;

-- One row per order with its call and warehouse state. Everything else is built on this.
create or replace view order_status with (security_invoker = true) as
with last_call as (
  select distinct on (order_no) order_no, call_date, agent, action, attempt, customer_response, remarks
  from calls
  where reason is null or reason ilike '%cod%' or reason = ''
  order by order_no, call_date desc nulls last, id desc
), call_counts as (
  select order_no, count(*) as call_count from calls group by order_no
)
select
  o.order_no,
  o.created_at,
  (o.created_at at time zone 'Asia/Kolkata')::date as order_date,
  o.customer_name, o.phone, o.city, o.state, o.pincode,
  o.payment_type, o.total, o.financial_status, o.fulfillment_status, o.cancelled_at,
  lc.call_date   as last_call_date,
  lc.agent       as last_call_agent,
  lc.action      as last_call_action,
  lc.attempt     as last_call_attempt,
  lc.customer_response as last_call_response,
  coalesce(cc.call_count, 0) as call_count,
  w.status       as warehouse_status,
  w.pack_date, w.processed_by, w.packed_by, w.courier, w.issue_reason, w.remark as warehouse_remark,
  -- Call stage (COD only): Confirmed / Cancelled / Under Review / Not called yet
  case
    when o.payment_type <> 'COD' then 'Not needed (prepaid)'
    when lc.action ilike 'processed%' then 'Confirmed'
    when lc.action ilike 'cancel%' then 'Cancelled'
    when lc.action ilike 'under review%' then 'Under Review'
    when lc.action is not null and lc.action <> '' then 'Other: ' || lc.action
    when w.status = 'Packed' then 'Confirmed'          -- packed without a logged call
    else 'Not called yet'
  end as call_stage,
  -- Overall stage across the whole flow
  case
    when o.cancelled_at is not null or lc.action ilike 'cancel%' or w.status = 'Cancelled' then 'Cancelled'
    when w.status = 'Packed' then 'Packed'
    when w.status = 'On Hold' then 'On Hold'
    when o.payment_type = 'COD' and coalesce(lc.action,'') not ilike 'processed%' then
      case when lc.action ilike 'under review%' then 'Under Review' else 'Not called yet' end
    else 'Ready to pack'
  end as stage
from orders o
left join last_call lc on lc.order_no = o.order_no
left join call_counts cc on cc.order_no = o.order_no
left join warehouse w on w.order_no = o.order_no;

-- All dashboard numbers for a date range in one call.
-- p_payment: null = all, 'COD' or 'Prepaid'
create or replace function dashboard_summary(p_from date, p_to date, p_payment text default null)
returns json language sql stable as $$
with f as materialized (
  select * from order_status
  where order_date between p_from and p_to
    and (p_payment is null or payment_type = p_payment)
), c as materialized (
  select * from calls where call_date between p_from and p_to
)
select json_build_object(
  'kpis', (select json_build_object(
      'total_orders',  count(*),
      'total_value',   coalesce(sum(total),0),
      'cod',           count(*) filter (where payment_type = 'COD'),
      'cod_value',     coalesce(sum(total) filter (where payment_type = 'COD'),0),
      'prepaid',       count(*) filter (where payment_type = 'Prepaid'),
      'prepaid_value', coalesce(sum(total) filter (where payment_type = 'Prepaid'),0),
      'cod_confirmed', count(*) filter (where payment_type = 'COD' and call_stage = 'Confirmed'),
      'cod_cancelled', count(*) filter (where payment_type = 'COD' and call_stage = 'Cancelled'),
      'cod_under_review', count(*) filter (where payment_type = 'COD' and call_stage = 'Under Review'),
      'cod_not_called',   count(*) filter (where payment_type = 'COD' and call_stage = 'Not called yet'),
      'packed',        count(*) filter (where stage = 'Packed'),
      'packed_cod',    count(*) filter (where stage = 'Packed' and payment_type = 'COD'),
      'packed_prepaid',count(*) filter (where stage = 'Packed' and payment_type = 'Prepaid'),
      'ready_to_pack', count(*) filter (where stage = 'Ready to pack'),
      'on_hold',       count(*) filter (where stage = 'On Hold'),
      'cancelled',     count(*) filter (where stage = 'Cancelled')
  ) from f),
  'daily', (select coalesce(json_agg(d order by d.day), '[]') from (
      select order_date as day,
             count(*) filter (where payment_type = 'COD') as cod,
             count(*) filter (where payment_type = 'Prepaid') as prepaid,
             count(*) filter (where stage = 'Packed') as packed,
             count(*) filter (where stage in ('Not called yet','Under Review','Ready to pack','On Hold')) as remaining
      from f group by order_date) d),
  'stages', (select coalesce(json_agg(s order by s.n desc), '[]') from (
      select stage, count(*) as n from f group by stage) s),
  'agents', (select coalesce(json_agg(a order by a.calls desc), '[]') from (
      select coalesce(nullif(initcap(trim(agent)),''),'Unknown') as agent,
             count(*) as calls,
             count(distinct order_no) as orders,
             count(*) filter (where action ilike 'processed%') as confirmed,
             count(*) filter (where action ilike 'cancel%') as cancelled,
             count(*) filter (where action ilike 'under review%') as under_review
      from c group by 1) a),
  'packers', (select coalesce(json_agg(p order by p.packed desc), '[]') from (
      select coalesce(nullif(initcap(trim(packed_by)),''),'Unknown') as packed_by, count(*) as packed
      from f where stage = 'Packed' group by 1) p),
  'couriers', (select coalesce(json_agg(x order by x.n desc), '[]') from (
      select coalesce(nullif(courier,''),'Not set') as courier, count(*) as n,
             count(*) filter (where payment_type = 'COD') as cod
      from f where stage = 'Packed' group by 1) x),
  'hold_reasons', (select coalesce(json_agg(h order by h.n desc), '[]') from (
      select coalesce(nullif(issue_reason,''), nullif(warehouse_remark,''), 'No reason given') as reason, count(*) as n
      from f where stage = 'On Hold' group by 1) h),
  'states', (select coalesce(json_agg(s order by s.n desc), '[]') from (
      select coalesce(nullif(initcap(state),''),'Unknown') as state, count(*) as n,
             count(*) filter (where payment_type = 'COD') as cod,
             count(*) filter (where call_stage = 'Cancelled') as cancelled
      from f group by 1 order by 2 desc limit 15) s),
  'products', (select coalesce(json_agg(p order by p.qty desc), '[]') from (
      select coalesce(nullif(i.name,''), i.sku) as product, sum(i.quantity) as qty, count(distinct i.order_no) as orders
      from order_items i join f on f.order_no = i.order_no
      group by 1 order by 2 desc limit 15) p)
);
$$;

-- Only the dashboard server (service key) may use these; block the public anon key.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on order_status from anon, authenticated;
    revoke execute on function dashboard_summary(date, date, text) from public, anon, authenticated;
    grant execute on function dashboard_summary(date, date, text) to service_role;
  end if;
end $$;
-- Order dashboard: users, permissions and settings (sheet links).
-- Run after 03. Paste into Supabase > SQL Editor > New query > Run. Safe to re-run.

create table if not exists app_users (
  id            bigint generated always as identity primary key,
  username      text not null unique,            -- login name, lower case
  display_name  text not null,                   -- shown in the dashboard and written to the sheets
  password_hash text not null,                   -- PBKDF2, never the plain password
  role          text not null default 'viewer',  -- admin, manager, caller, warehouse, viewer
  permissions   text[] not null default '{}',    -- overview, calls_view, calls_edit, warehouse_view, warehouse_edit, orders, export, settings
  active        boolean not null default true,
  session_version int not null default 1,        -- bump to log a user out everywhere
  last_login_at timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
drop trigger if exists app_users_touch on app_users;
create trigger app_users_touch before update on app_users for each row execute function touch_updated_at();

create table if not exists app_settings (
  key        text primary key,                   -- e.g. sheets, sync_status
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by text
);

alter table app_users enable row level security;
alter table app_settings enable row level security;
-- Order dashboard: connected sheets (any Google Sheet added by link), phone clean-up and data-issue checks.
-- Run after 04. Paste into Supabase > SQL Editor > New query > Run. Safe to re-run.

-- ------------------------------------------------------------------ phone numbers
-- "+91 98765 43210", "098765-43210", "919876543210" -> "9876543210"
create or replace function norm_phone(t text) returns text language sql immutable as $$
  select case
    when d = '' then null
    when length(d) = 12 and d like '91%' then substr(d, 3)
    when length(d) = 11 and d like '0%' then substr(d, 2)
    else d end
  from (select regexp_replace(coalesce(t, ''), '\D', '', 'g') as d) x
$$;

-- Clean the numbers already in the database (new rows are cleaned by the app).
update orders set phone = norm_phone(phone) where phone is distinct from norm_phone(phone);
update calls  set phone = norm_phone(phone) where phone is distinct from norm_phone(phone);
create index if not exists orders_phone_idx on orders (phone);

-- ------------------------------------------------------------------ connected sheets
create table if not exists linked_sheets (
  id             bigint generated always as identity primary key,
  name           text not null,                        -- shown in the dashboard
  url            text not null,                        -- the link as pasted
  spreadsheet_id text not null,
  tab            text not null,                        -- tab name at the bottom of the sheet
  header_row     int,                                  -- null = find it automatically
  headers        text[] not null default '{}',         -- filled in by the sync
  mapping        jsonb not null default '{}',          -- dashboard field -> sheet column, e.g. {"order_no":"Order Id"}
  view           jsonb not null default '{}',          -- columns shown, chart, duplicate rule, entry form, drop-down choices
  active         boolean not null default true,
  row_count      int not null default 0,
  last_sync_at   timestamptz,
  last_error     text,
  created_by     text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
drop trigger if exists linked_sheets_touch on linked_sheets;
create trigger linked_sheets_touch before update on linked_sheets for each row execute function touch_updated_at();

-- One row per sheet row. The whole row is kept in data; the mapped columns are cleaned into their own fields.
create table if not exists linked_rows (
  id          bigint generated by default as identity primary key,   -- "by default" so re-cleaning can upsert by id
  linked_id   bigint not null references linked_sheets(id) on delete cascade,
  row_no      int,                                     -- row in the sheet; null until a dashboard entry is written there
  data        jsonb not null default '{}',             -- {"Header": "value", ...}
  order_no    text,                                    -- cleaned to #OD-12345
  phone       text,                                    -- cleaned to 10 digits
  person      text,
  row_date    date,
  amount      numeric(12,2),
  status      text,
  category    text,
  dup_key     text,                                    -- value that must be unique in this sheet (see view.unique_by)
  search      text generated always as (lower(data::text)) stored,
  sheet_dirty boolean not null default false,          -- added in the dashboard, not yet written to the sheet
  created_by  text,
  updated_at  timestamptz not null default now(),
  unique (linked_id, row_no)
);
create index if not exists linked_rows_date_idx on linked_rows (linked_id, row_date);
create index if not exists linked_rows_dup_idx on linked_rows (linked_id, dup_key) where dup_key is not null;
create index if not exists linked_rows_order_idx on linked_rows (order_no);
create index if not exists linked_rows_dirty_idx on linked_rows (sheet_dirty) where sheet_dirty;
drop trigger if exists linked_rows_touch on linked_rows;
create trigger linked_rows_touch before update on linked_rows for each row execute function touch_updated_at();

alter table linked_sheets enable row level security;
alter table linked_rows enable row level security;

-- Numbers and charts for one connected sheet, with the page's filters.
create or replace function linked_summary(
  p_id bigint, p_from date default null, p_to date default null, p_q text default null,
  p_status text default null, p_category text default null, p_group text default null
) returns json language sql stable as $$
with f as materialized (
  select * from linked_rows
  where linked_id = p_id
    and (p_from is null or row_date >= p_from)
    and (p_to is null or row_date <= p_to)
    and (p_q is null or search like '%' || lower(p_q) || '%')
    and (p_status is null or coalesce(status, 'Blank') = p_status)
    and (p_category is null or coalesce(category, 'Blank') = p_category)
), d as (
  select dup_key from f where dup_key is not null group by dup_key having count(*) > 1
)
select json_build_object(
  'total',     (select count(*) from f),
  'orders',    (select count(distinct order_no) from f),
  'people',    (select count(distinct phone) from f),
  'amount',    (select coalesce(sum(amount), 0) from f),
  'dup_keys',  (select count(*) from d),
  'dup_rows',  (select count(*) from f where dup_key in (select dup_key from d)),
  'no_order',  (select count(*) from f where order_no is null),
  'by_status', (select coalesce(json_agg(x order by x.n desc), '[]') from (
      select coalesce(status, 'Blank') as k, count(*) as n, coalesce(sum(amount), 0) as amount from f group by 1 order by 2 desc limit 20) x),
  'by_category', (select coalesce(json_agg(x order by x.n desc), '[]') from (
      select coalesce(category, 'Blank') as k, count(*) as n, coalesce(sum(amount), 0) as amount from f group by 1 order by 2 desc limit 20) x),
  'by_group', (select coalesce(json_agg(x order by x.n desc), '[]') from (
      select coalesce(nullif(initcap(trim(data ->> p_group)), ''), 'Blank') as k, count(*) as n, coalesce(sum(amount), 0) as amount
      from f where p_group is not null group by 1 order by 2 desc limit 20) x),
  'daily', (select coalesce(json_agg(x order by x.day), '[]') from (
      select row_date as day, count(*) as n, coalesce(sum(amount), 0) as amount from f where row_date is not null group by 1) x)
);
$$;

-- Values that appear more than once in a connected sheet, for the "Repeats" tab.
create or replace function linked_repeat_keys(p_id bigint) returns table (dup_key text, n bigint) language sql stable as $$
  select dup_key, count(*) from linked_rows where linked_id = p_id and dup_key is not null
  group by dup_key having count(*) > 1 order by 2 desc, 1 limit 2000
$$;

-- ------------------------------------------------------------------ data issues
-- The checks behind the "Data issues" page. Each list is capped at p_limit rows; counts are exact.
drop function if exists data_issues();
create or replace function data_issues(p_limit int default 500) returns json language sql stable as $$
with
cancelled_packed as (
  select order_no, created_at, customer_name, phone, payment_type, last_call_action, warehouse_status, cancelled_at
  from order_status
  where warehouse_status = 'Packed' and (cancelled_at is not null or last_call_action ilike 'cancel%')
),
conflicting_calls as (
  select c.order_no, string_agg(distinct c.action, ' / ') as actions, count(*) as calls,
         string_agg(distinct c.agent, ', ') as agents, max(c.call_date) as last_call
  from calls c
  group by c.order_no
  having bool_or(c.action ilike 'processed%') and bool_or(c.action ilike 'cancel%')
),
cod_packed_no_call as (
  select order_no, created_at, customer_name, phone, total, pack_date, packed_by
  from order_status where payment_type = 'COD' and warehouse_status = 'Packed' and call_count = 0
),
waiting_long as (
  select order_no, created_at, customer_name, phone, total, call_stage
  from order_status
  where payment_type = 'COD' and call_stage in ('Not called yet', 'Under Review') and stage <> 'Cancelled'
    and created_at < now() - interval '48 hours'
),
calls_unknown_order as (
  select c.order_no, c.call_date, c.customer_name, c.phone, c.agent, c.action, c.sheet_row
  from calls c left join orders o on o.order_no = c.order_no where o.order_no is null
),
warehouse_unknown_order as (
  select w.order_no, w.status, w.pack_date, w.packed_by, w.sheet_row
  from warehouse w left join orders o on o.order_no = w.order_no where o.order_no is null
),
duplicate_calls as (
  select order_no, attempt, call_date, count(*) as times, string_agg(distinct agent, ', ') as agents,
         string_agg(sheet_row::text, ', ' order by sheet_row) as sheet_rows
  from calls group by order_no, attempt, call_date having count(*) > 1
),
repeat_customer_same_day as (
  select phone, (created_at at time zone 'Asia/Kolkata')::date as day, count(*) as orders,
         string_agg(order_no, ', ' order by created_at) as order_nos, max(customer_name) as customer_name
  from orders where phone is not null and cancelled_at is null
  group by 1, 2 having count(*) > 1
)
select json_build_object(
  'cancelled_packed',        json_build_object('n', (select count(*) from cancelled_packed),        'rows', (select coalesce(json_agg(x), '[]') from (select * from cancelled_packed order by created_at desc limit p_limit) x)),
  'conflicting_calls',       json_build_object('n', (select count(*) from conflicting_calls),       'rows', (select coalesce(json_agg(x), '[]') from (select * from conflicting_calls order by last_call desc nulls last limit p_limit) x)),
  'cod_packed_no_call',      json_build_object('n', (select count(*) from cod_packed_no_call),      'rows', (select coalesce(json_agg(x), '[]') from (select * from cod_packed_no_call order by created_at desc limit p_limit) x)),
  'waiting_long',            json_build_object('n', (select count(*) from waiting_long),            'rows', (select coalesce(json_agg(x), '[]') from (select * from waiting_long order by created_at limit p_limit) x)),
  'calls_unknown_order',     json_build_object('n', (select count(*) from calls_unknown_order),     'rows', (select coalesce(json_agg(x), '[]') from (select * from calls_unknown_order order by call_date desc nulls last limit p_limit) x)),
  'warehouse_unknown_order', json_build_object('n', (select count(*) from warehouse_unknown_order), 'rows', (select coalesce(json_agg(x), '[]') from (select * from warehouse_unknown_order order by pack_date desc nulls last limit p_limit) x)),
  'duplicate_calls',         json_build_object('n', (select count(*) from duplicate_calls),         'rows', (select coalesce(json_agg(x), '[]') from (select * from duplicate_calls order by call_date desc nulls last limit p_limit) x)),
  'repeat_customer_same_day',json_build_object('n', (select count(*) from repeat_customer_same_day),'rows', (select coalesce(json_agg(x), '[]') from (select * from repeat_customer_same_day order by day desc limit p_limit) x))
);
$$;

-- Give existing people the new permissions their role now includes (admins already have everything).
update app_users set permissions = array(select distinct unnest(permissions || '{sheets,sheets_entry}'::text[]))
  where role in ('manager', 'caller') and not permissions @> '{sheets,sheets_entry}';
update app_users set permissions = array(select distinct unnest(permissions || '{sheets}'::text[]))
  where role = 'viewer' and not permissions @> '{sheets}';

-- Only the dashboard server (service key) may use these; block the public anon key.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on linked_sheets, linked_rows from anon, authenticated;
    revoke execute on function linked_summary(bigint, date, date, text, text, text, text) from public, anon, authenticated;
    revoke execute on function data_issues(int) from public, anon, authenticated;
    revoke execute on function linked_repeat_keys(bigint) from public, anon, authenticated;
    grant execute on function linked_repeat_keys(bigint) to service_role;
    grant execute on function linked_summary(bigint, date, date, text, text, text, text) to service_role;
    grant execute on function data_issues(int) to service_role;
  end if;
end $$;
