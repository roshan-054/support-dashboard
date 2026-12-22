-- Shopify orders sync inside Supabase (pg_cron + the http extension), so it no longer uses Google's daily
-- web-request limit. Apps Script hands over the store, the fields to read and the token (kept in Supabase Vault),
-- then only checks that it is still running; if it stops, Apps Script does the Shopify sync again.

create table if not exists public.shopify_sync (
  id          int primary key default 1 check (id = 1),
  store       text,
  api_version text,
  fields      text,                           -- GraphQL order fields, chosen by Apps Script (depends on what the app may read)
  flags       jsonb not null default '{}',    -- {customer, address, line, items, ship}
  sig         text,                           -- fingerprint of what Apps Script last handed over
  ready       boolean not null default false, -- extensions and timers are in place
  note        text,
  last_ok_at  timestamptz,
  last_error  text
);
insert into public.shopify_sync (id) values (1) on conflict do nothing;
alter table public.shopify_sync enable row level security;
revoke all on public.shopify_sync from public, anon, authenticated;
grant select on public.shopify_sync to service_role;

-- When each shipped order's courier status was last asked for.
create table if not exists public.shopify_ship_checks (order_key text primary key, checked_at timestamptz not null default now());
alter table public.shopify_ship_checks enable row level security;
revoke all on public.shopify_ship_checks from public, anon, authenticated;

create or replace function public.shopify_base(p_store text) returns text language sql immutable as $$ select 'https://' || p_store $$;

-- One web request. Returns {status, body}.
create or replace function public.shopify_http(p_url text, p_headers jsonb, p_body text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare r jsonb;
begin
  perform http_set_curlopt('CURLOPT_TIMEOUT_MS', '25000');
  perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT_MS', '8000');
  execute 'select jsonb_build_object(''status'', x.status, ''body'', x.content) from http((''POST'', $1,
             (select array_agg(http_header(key, value)) from jsonb_each_text($2)), ''application/json'', $3)::http_request) x'
    into r using p_url, p_headers, p_body;
  return r;
end $$;

-- The access token: the saved one, or one made from the client id and secret (renewed before it runs out).
create or replace function public.shopify_db_token()
returns text language plpgsql security definer set search_path = public as $$
declare s jsonb; v_id uuid; r jsonb; b jsonb; v_store text;
begin
  execute 'select id, decrypted_secret::jsonb from vault.decrypted_secrets where name = ''shopify_sync''' into v_id, s;
  if s is null then raise exception 'No Shopify token saved'; end if;
  if s->>'token' is not null then return s->>'token'; end if;
  if s->>'made' is not null and (s->>'until')::timestamptz > now() + interval '10 minutes' then return s->>'made'; end if;
  select store into v_store from shopify_sync;
  r := shopify_http(shopify_base(v_store) || '/admin/oauth/access_token', '{}',
         jsonb_build_object('grant_type', 'client_credentials', 'client_id', s->>'client_id', 'client_secret', s->>'client_secret')::text);
  if (r->>'status')::int >= 300 then raise exception 'Shopify login failed (%)', r->>'status'; end if;
  b := (r->>'body')::jsonb;
  if b->>'access_token' is null then raise exception 'Shopify login gave no token'; end if;
  s := s || jsonb_build_object('made', b->>'access_token', 'until', now() + make_interval(secs => coalesce((b->>'expires_in')::int, 21600)));
  execute 'select vault.update_secret($1, $2)' using v_id, s::text;
  return b->>'access_token';
end $$;

create or replace function public.shopify_graphql(p_token text, p_query text, p_vars jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c shopify_sync; r jsonb; b jsonb;
begin
  select * into c from shopify_sync;
  for i in 1..4 loop
    r := shopify_http(shopify_base(c.store) || '/admin/api/' || c.api_version || '/graphql.json',
           jsonb_build_object('X-Shopify-Access-Token', p_token),
           jsonb_build_object('query', p_query, 'variables', p_vars)::text);
    if (r->>'status')::int = 429 or r->>'body' like '%THROTTLED%' then perform pg_sleep(2); continue; end if;
    if (r->>'status')::int >= 300 then raise exception 'Shopify %: %', r->>'status', left(r->>'body', 200); end if;
    b := (r->>'body')::jsonb;
    if b->'errors' is not null then raise exception 'Shopify: %', left(b->>'errors', 300); end if;
    return b->'data';
  end loop;
  raise exception 'Shopify kept saying "too many requests"';
end $$;

-- Courier status from an order's shipments: the same rule as shipStatus() in apps-script/app.js.
create or replace function public.shopify_ship(p jsonb, out status text, out delivered_at timestamptz)
language sql immutable as $$
  select case when f->>'deliveredAt' is not null or f->>'displayStatus' = 'DELIVERED' then 'DELIVERED' else f->>'displayStatus' end,
         (f->>'deliveredAt')::timestamptz
    from (select null) one
    left join lateral (
      select e.f, e.n from jsonb_array_elements(case when jsonb_typeof(p) = 'array' then p else '[]' end) with ordinality e(f, n)
       where e.f->>'displayStatus' is distinct from 'CANCELED' and e.f->>'status' is distinct from 'CANCELLED'
       order by (e.f->>'deliveredAt' is not null or coalesce(e.f->>'displayStatus', '') = 'DELIVERED') desc,
                case when e.f->>'deliveredAt' is not null or e.f->>'displayStatus' = 'DELIVERED' then null else e.f->>'createdAt' end desc nulls last, e.n
       limit 1) x on true
$$;

-- Save Shopify orders: the same mapping as mapOrder() in apps-script/app.js. Columns not asked for are left alone.
create or replace function public.shopify_save_orders(p_nodes jsonb, p_flags jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
  f_cust boolean := coalesce((p_flags->>'customer')::boolean, false);
  f_addr boolean := coalesce((p_flags->>'address')::boolean, false);
  f_line boolean := coalesce((p_flags->>'line')::boolean, false);
  f_items boolean := coalesce((p_flags->>'items')::boolean, false);
begin
  insert into orders as t (order_key, order_name, shopify_id, created_at, order_date, payment_type, payment_gateways, financial_status,
      fulfillment_status, cancelled_at, total, tags, shopify_updated_at, synced_at, discount_codes, ship_status, delivered_at,
      skus, city, state, pincode, address, customer_name, email, phone)
  select distinct on (k) k, o->>'name', nullif(substring(o->>'id' from '(\d+)$'), '')::bigint, (o->>'createdAt')::timestamptz,
      ((o->>'createdAt')::timestamptz at time zone 'Asia/Kolkata')::date,
      case when exists (select 1 from unnest(gw) g where g ~* 'cash\s*on\s*delivery|\ycod\y')
             or exists (select 1 from unnest(tg) t where btrim(t) ~* '^cod$') then 'COD' else 'Prepaid' end,
      gw, o->>'displayFinancialStatus', o->>'displayFulfillmentStatus', (o->>'cancelledAt')::timestamptz,
      (o#>>'{totalPriceSet,shopMoney,amount}')::numeric, tg, (o->>'updatedAt')::timestamptz, now(),
      (select coalesce(array_agg(upper(btrim(c)) order by i), '{}') from jsonb_array_elements_text(case when jsonb_typeof(o->'discountCodes') = 'array' then o->'discountCodes' else '[]' end) with ordinality d(c, i) where btrim(c) <> ''),
      sh.status, sh.delivered_at,
      (select coalesce(array_agg(btrim(l->>'sku') order by i), '{}') from jsonb_array_elements(coalesce(o#>'{lineItems,nodes}', '[]')) with ordinality d(l, i) where btrim(coalesce(l->>'sku', '')) <> ''),
      nullif(a->>'city', ''), nullif(a->>'province', ''), nullif(regexp_replace(a->>'zip', '\s+', '', 'g'), ''),
      nullif(concat_ws(', ', nullif(btrim(a->>'address1'), ''), nullif(btrim(a->>'address2'), '')), ''),
      coalesce(nullif(a->>'name', ''), nullif(o#>>'{customer,displayName}', '')), nullif(lower(btrim(o->>'email')), ''),
      coalesce(nullif(a->>'phone', ''), nullif(o#>>'{customer,phone}', ''))
    from (
      select e as o, coalesce(substring(e->>'name' from '(\d+)\s*$'), upper(btrim(e->>'name'))) as k,
             case when jsonb_typeof(e->'shippingAddress') = 'object' then e->'shippingAddress' end as a,
             array(select jsonb_array_elements_text(case when jsonb_typeof(e->'paymentGatewayNames') = 'array' then e->'paymentGatewayNames' else '[]' end)) as gw,
             array(select jsonb_array_elements_text(case when jsonb_typeof(e->'tags') = 'array' then e->'tags' else '[]' end)) as tg
        from jsonb_array_elements(p_nodes) e where coalesce(btrim(e->>'name'), '') <> ''
    ) s cross join lateral shopify_ship(o->'fulfillments') sh
   order by k, (o->>'updatedAt')::timestamptz desc
  on conflict (order_key) do update set
      order_name = excluded.order_name, shopify_id = excluded.shopify_id, created_at = excluded.created_at, order_date = excluded.order_date,
      payment_type = excluded.payment_type, payment_gateways = excluded.payment_gateways, financial_status = excluded.financial_status,
      fulfillment_status = excluded.fulfillment_status, cancelled_at = excluded.cancelled_at, total = excluded.total, tags = excluded.tags,
      shopify_updated_at = excluded.shopify_updated_at, synced_at = excluded.synced_at,
      discount_codes = case when p_nodes#>'{0,discountCodes}' is not null then excluded.discount_codes else t.discount_codes end,
      ship_status  = case when p_nodes#>'{0,fulfillments}' is not null then excluded.ship_status else t.ship_status end,
      delivered_at = case when p_nodes#>'{0,fulfillments}' is not null then excluded.delivered_at else t.delivered_at end,
      skus    = case when f_items then excluded.skus else t.skus end,
      city    = case when f_addr or f_cust then excluded.city else t.city end,
      state   = case when f_addr or f_cust then excluded.state else t.state end,
      pincode = case when f_addr then excluded.pincode else t.pincode end,
      address = case when f_line then excluded.address else t.address end,
      customer_name = case when f_cust then excluded.customer_name else t.customer_name end,
      email   = case when f_cust and p_nodes->0 ? 'email' then excluded.email else t.email end,
      phone   = case when f_cust then excluded.phone else t.phone end;
  get diagnostics n = row_count;
  return n;
end $$;

-- New and changed orders since the last run. Progress is the same cursor Apps Script uses (sync_state).
create or replace function public.shopify_sync_orders()
returns text language plpgsql security definer set search_path = public as $$
declare c shopify_sync; st sync_state; v_since text; v_newest text; v_after text; v_more boolean := true; v_total int := 0;
        d jsonb; tok text; v_q text; t0 timestamptz := clock_timestamp(); m text;
begin
  select * into c from shopify_sync;
  if c.sig is null or not c.ready then return 'not set up'; end if;
  if not pg_try_advisory_xact_lock(724001) then return 'already running'; end if;
  begin
    select * into st from sync_state where source = 'shopify:orders';
    v_since := coalesce(st.cursor, '2026-01-01T00:00:00+05:30');
    v_newest := v_since;
    tok := shopify_db_token();
    v_q := 'query($q: String!, $after: String) { orders(first: 50, after: $after, query: $q, sortKey: UPDATED_AT) {'
        || ' pageInfo { hasNextPage endCursor } nodes { ' || c.fields || ' } } }';
    while v_more and clock_timestamp() - t0 < interval '40 seconds' loop
      d := shopify_graphql(tok, v_q, jsonb_build_object('q', 'updated_at:>=''' || v_since || '''', 'after', v_after))->'orders';
      v_total := v_total + shopify_save_orders(d->'nodes', c.flags);
      select x into m from (select e->>'updatedAt' as x from jsonb_array_elements(d->'nodes') e) y where x is not null order by x::timestamptz desc limit 1;
      if m is not null and m::timestamptz > v_newest::timestamptz then v_newest := m; end if;
      v_more := coalesce((d#>>'{pageInfo,hasNextPage}')::boolean, false);
      v_after := d#>>'{pageInfo,endCursor}';
    end loop;
    -- the newest order is read again every run: only newer data (or clearing an old error) counts as a change
    if v_newest <> v_since or v_more or st.message is distinct from 'ok' then
      insert into sync_state (source, cursor, rows, message, synced_at)
      values ('shopify:orders', v_newest, v_total, case when v_more then 'in progress' else 'ok' end, now())
      on conflict (source) do update set cursor = excluded.cursor, rows = excluded.rows, message = excluded.message, synced_at = excluded.synced_at;
    end if;
    update shopify_sync set last_ok_at = now(), last_error = null;
    return v_total || ' orders';
  exception when others then
    m := left(sqlerrm, 300);
    -- shown on the dashboard once, not every minute (each change makes open pages reload)
    if (select last_error from shopify_sync) is distinct from m then
      insert into sync_state (source, message) values ('shopify:orders', 'Error: ' || m)
      on conflict (source) do update set message = excluded.message;
    end if;
    update shopify_sync set last_error = m;
    return 'Error: ' || m;
  end;
end $$;

-- Courier status of shipped, undelivered orders (last 45 days): the 200 not asked about for longest.
create or replace function public.shopify_sync_ships()
returns text language plpgsql security definer set search_path = public as $$
declare c shopify_sync; tok text; v_names text[]; v_keys text[]; d jsonb; n int := 0; k int := 0;
begin
  select * into c from shopify_sync;
  if c.sig is null or not c.ready or not coalesce((c.flags->>'ship')::boolean, false) then return 'not set up'; end if;
  tok := shopify_db_token();
  for i in 1..4 loop
    select array_agg(order_name), array_agg(order_key) into v_names, v_keys from (
      select o.order_name, o.order_key from orders o left join shopify_ship_checks x on x.order_key = o.order_key
       where o.cancelled_at is null and o.delivered_at is null and o.fulfillment_status in ('FULFILLED', 'PARTIALLY_FULFILLED')
         and o.order_date >= (now() at time zone 'Asia/Kolkata')::date - 45
         and (x.checked_at is null or x.checked_at < now() - interval '25 minutes')
       order by x.checked_at nulls first, o.order_date limit 50) y;
    exit when v_keys is null;
    d := shopify_graphql(tok, 'query($q: String!) { orders(first: 50, query: $q) { nodes { name fulfillments(first: 5) { status displayStatus createdAt deliveredAt } } } }',
           jsonb_build_object('q', (select string_agg('name:"' || replace(x, '"', '') || '"', ' OR ') from unnest(v_names) x)));
    n := n + set_ship_status((select coalesce(jsonb_agg(jsonb_build_object('k', substring(e->>'name' from '(\d+)\s*$'), 's', s.status, 'd', s.delivered_at)), '[]')
           from jsonb_array_elements(d#>'{orders,nodes}') e cross join lateral shopify_ship(e->'fulfillments') s));
    insert into shopify_ship_checks (order_key) select unnest(v_keys) on conflict (order_key) do update set checked_at = now();
    k := k + array_length(v_keys, 1);
  end loop;
  return n || ' updated of ' || k;
end $$;

create or replace function public.shopify_sync_status()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('ready', ready, 'sig', sig, 'last_ok_at', last_ok_at, 'error', last_error, 'note', note) from shopify_sync
$$;

-- Apps Script hands over: {store, api_version, fields, flags, sig, token | client_id + client_secret}
create or replace function public.shopify_sync_configure(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; s text;
begin
  if coalesce(p->>'store', '') !~* '^[a-z0-9][a-z0-9.-]+$' then raise exception 'Store address is not valid'; end if;
  s := jsonb_strip_nulls(jsonb_build_object('token', p->>'token', 'client_id', p->>'client_id', 'client_secret', p->>'client_secret'))::text;
  execute 'select id from vault.secrets where name = ''shopify_sync''' into v_id;
  if v_id is null then execute 'select vault.create_secret($1, ''shopify_sync'', ''Shopify access for the orders sync'')' using s;
  else execute 'select vault.update_secret($1, $2)' using v_id, s; end if;
  update shopify_sync set store = p->>'store', api_version = p->>'api_version', fields = p->>'fields', flags = coalesce(p->'flags', '{}'),
         sig = p->>'sig', last_ok_at = null, last_error = null;
  return shopify_sync_status();
end $$;

do $$
declare f text;
begin
  foreach f in array array['shopify_http(text,jsonb,text)', 'shopify_db_token()', 'shopify_graphql(text,text,jsonb)', 'shopify_save_orders(jsonb,jsonb)',
      'shopify_sync_orders()', 'shopify_sync_ships()', 'shopify_sync_status()', 'shopify_sync_configure(jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end $$;
grant execute on function public.shopify_sync_status(), public.shopify_sync_configure(jsonb) to service_role;

-- Timers. If this project can't have the extensions, ready stays false and Apps Script keeps doing the Shopify sync.
do $$
begin
  create schema if not exists extensions;
  create extension if not exists http with schema extensions;
  create extension if not exists pg_cron;
  perform 1 from pg_namespace where nspname = 'vault';
  if not found then raise exception 'Supabase Vault is not available'; end if;
  perform cron.schedule('shopify-orders', '* * * * *', 'select public.shopify_sync_orders()');
  perform cron.schedule('shopify-ships', '*/5 * * * *', 'select public.shopify_sync_ships()');
  perform cron.schedule('shopify-cron-log', '17 21 * * *', 'delete from cron.job_run_details where end_time < now() - interval ''3 days''');
  update public.shopify_sync set ready = true, note = null;
exception when others then
  update public.shopify_sync set ready = false, note = left(sqlerrm, 300);
end $$;
