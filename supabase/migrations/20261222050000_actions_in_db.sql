-- Everything else Apps Script did, inside Supabase: database updates from GitHub, Settings, users, order details,
-- courier tracking and filling in returned orders. The dashboard calls app_action(); the timers are at the end.

------------------------------------------------------------------------------------------------
-- Database updates: new files listed in supabase/migrations/index.json on the main branch run once, in order
------------------------------------------------------------------------------------------------
create or replace function public.app_repo() returns text language sql immutable as $$
  select 'https://raw.githubusercontent.com/roshan-054/support-dashboard/main/'
$$;

create or replace function public.app_repo_file(p_path text)
returns text language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  r := gs_http('GET', app_repo() || p_path || '?t=' || extract(epoch from now())::bigint, '{}', null, null);
  if (r->>'status')::int <> 200 then raise exception 'GitHub answered % for %', r->>'status', p_path; end if;
  return r->>'body';
end $$;

create or replace function public.app_update()
returns jsonb language plpgsql security definer set search_path = public as $$
declare idx jsonb; f text; v text; q text; done text[] := '{}'; m text;
begin
  if not pg_try_advisory_xact_lock(724004) then return '{"applied": []}'; end if;
  begin
    idx := app_repo_file('supabase/migrations/index.json')::jsonb;
    for f in select x from jsonb_array_elements_text(idx) x order by x loop
      v := regexp_replace(f, '\.sql$', '');
      continue when exists (select 1 from schema_migrations where version = v);
      q := app_repo_file('supabase/migrations/' || f);
      begin
        execute q;
        insert into schema_migrations (version) values (v);
      exception when others then raise exception '%: %', f, sqlerrm;
      end;
      done := done || v;
    end loop;
    update sync_config set code_at = now(), code_version = (select max(version) from schema_migrations);
    delete from sync_state where source = 'updates' and message like 'Error%';
  exception when others then
    m := 'Error: ' || left(sqlerrm, 300);
    if (select message from sync_state where source = 'updates') is distinct from m then perform sync_note('updates', null, m); end if;
    return jsonb_build_object('applied', to_jsonb(done), 'error', m, 'index', idx);
  end;
  if cardinality(done) > 0 then notify pgrst, 'reload schema'; end if;
  return jsonb_build_object('applied', to_jsonb(done), 'index', idx);
end $$;

------------------------------------------------------------------------------------------------
-- Settings
------------------------------------------------------------------------------------------------
create or replace function public.app_mask(p text) returns text language sql immutable as $$
  select case when coalesce(p, '') = '' then '' when length(p) > 8 then left(p, 4) || '…' || right(p, 4) else '••••' end
$$;

create or replace function public.sheet_id(p text) returns text language sql immutable as $$
  select coalesce(substring(btrim(p) from '/d/([a-zA-Z0-9_-]{20,})'), substring(btrim(p) from '^[a-zA-Z0-9_-]{20,}$'))
$$;

-- What the Settings pages show. No secrets: only the first and last letters of a token.
create or replace function public.app_status()
returns jsonb language plpgsql security definer set search_path = public as $$
declare c sync_config; sh shopify_sync; s jsonb := app_secret('shopify_sync'); applied jsonb;
begin
  select * into c from sync_config; select * into sh from shopify_sync;
  select coalesce(jsonb_agg(version order by version), '[]') into applied from schema_migrations;
  return jsonb_build_object(
    'home', case when c.home then 'supabase' else 'apps-script' end,
    'google', jsonb_build_object('email', c.google_email),
    'sheets', jsonb_build_object('calls', coalesce(c.calls_sheet, ''), 'warehouse', coalesce(c.warehouse_sheet, ''), 'extra', c.extra),
    'shopify', jsonb_build_object('store', coalesce(sh.store, ''), 'mode', case when s ? 'token' then 'token' when s ? 'client_id' then 'client' else '' end,
       'token', app_mask(s->>'token'), 'clientId', app_mask(s->>'client_id'), 'includeCustomer', c.include_customer),
    'database', jsonb_build_object('index', applied, 'applied', applied, 'pending', '[]'::jsonb,
       'error', (select message from sync_state where source = 'updates' and message like 'Error%')),
    'lastRun', (select jsonb_build_object('at', max(checked_at), 'result', null) from sync_sources),
    'compare', app_compare(),
    'script', jsonb_build_object('version', coalesce(c.code_version, ''), 'loadedAt', c.code_at));
end $$;

-- Rows each sheet had at the last read (a minute ago at most) against rows held here
create or replace function public.app_compare()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('at', coalesce(max(s.checked_at), now()), 'sources', coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'key', x.k, 'label', x.l, 'db', x.n, 'error', s.error)) || jsonb_build_object('sheet', s.rows) order by x.o), '[]'))
    from (select 'sheet:cs_calls' k, 'Order_confirmation_call' l, (select count(*) from cs_calls) n, 1 o
          union all select 'sheet:wh_orders', 'Website', (select count(*) from wh_orders), 2
          union all select 'sheet:rto_calls', 'RTO Calls', (select count(*) from rto_calls), 3
          union all select 'extra:' || (e->>'name'), (e->>'label') || ' (' || (e->>'tab') || ')',
                    (select count(*) from sheet_rows r where r.source = e->>'name'), 4 from sync_config c, jsonb_array_elements(c.extra) e) x
    left join sync_sources s on s.source = x.k
$$;

create or replace function public.app_publish()
returns void language plpgsql security definer set search_path = public as $$
declare s jsonb;
begin
  if not (select home from sync_config) then return; end if;
  s := app_status();
  insert into app_settings (id, data, updated_at) values (1, s, now())
  on conflict (id) do update set data = excluded.data, updated_at = now()
   where (app_settings.data - 'lastRun' - 'compare') is distinct from (excluded.data - 'lastRun' - 'compare') or app_settings.updated_at < now() - interval '30 minutes';
end $$;

-- Sheet links and the store address that Apps Script had published: nobody types them again.
create or replace function public.app_seed()
returns void language plpgsql security definer set search_path = public as $$
declare d jsonb;
begin
  select data into d from app_settings where id = 1;
  update sync_config set calls_sheet = coalesce(calls_sheet, nullif(d#>>'{sheets,calls}', '')), warehouse_sheet = coalesce(warehouse_sheet, nullif(d#>>'{sheets,warehouse}', '')),
         extra = case when extra = '[]' and jsonb_typeof(d#>'{sheets,extra}') = 'array' then d#>'{sheets,extra}' else extra end,
         include_customer = include_customer or coalesce((d#>>'{shopify,includeCustomer}')::boolean, false)
   where not home;
  update shopify_sync set store = coalesce(store, nullif(regexp_replace(regexp_replace(btrim(d#>>'{shopify,store}'), '^https?://', ''), '/.*$', ''), ''));
end $$;
select public.app_seed();

-- Can the key open each sheet? One line per sheet for the admin.
create or replace function public.app_sheet_check()
returns jsonb language plpgsql security definer set search_path = public as $$
declare r record; out jsonb := '[]'; m text;
begin
  for r in select distinct on (id) * from (
      select calls_sheet as id, 'Customer support sheet' as label, 1 as o from sync_config
      union all select warehouse_sheet, 'Warehouse sheet', 2 from sync_config
      union all select e->>'sheetId', e->>'label', 3 from sync_config c, jsonb_array_elements(c.extra) e) x where coalesce(id, '') <> '' order by id, o loop
    begin
      perform gs_call('GET', gs_enc(r.id) || '?fields=properties.title');
      m := null;
    exception when others then m := sqlerrm; end;
    out := out || jsonb_build_array(jsonb_build_object('label', r.label, 'id', r.id, 'error', m));
  end loop;
  return out;
end $$;

create or replace function public.app_save_google(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_email text := btrim(p->>'email'); k text := p->>'key'; old jsonb := app_secret('google_sheets'); chk jsonb;
begin
  if v_email is null and k is null then
    if old is null then raise exception 'Choose the key file first'; end if;
  else
    if coalesce(v_email, '') !~ '^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$' or coalesce(k, '') !~ 'BEGIN PRIVATE KEY' then
      raise exception 'That is not a Google service account key file (JSON)';
    end if;
    perform app_secret_save('google_sheets', jsonb_build_object('email', v_email, 'key', k));
    perform gs_token(); -- fails here if Google refuses the key
    update sync_config set google_email = v_email;
  end if;
  perform app_seed();
  chk := app_sheet_check();
  -- switch over once both main sheets open; the sync then starts within a minute
  if (select count(*) from sync_config c, jsonb_array_elements(chk) e where e->>'id' in (c.calls_sheet, c.warehouse_sheet) and e->>'error' is null)
     = (select count(distinct x) from sync_config c, unnest(array[c.calls_sheet, c.warehouse_sheet]) x)
     and (select calls_sheet is not null and warehouse_sheet is not null from sync_config) then
    update sync_config set home = true;
    delete from sync_sources;
  end if;
  return jsonb_build_object('checks', chk, 'on', (select home from sync_config), 'status', app_status());
end $$;

-- Tries the new access first and keeps the old one if Shopify refuses it.
create or replace function public.app_save_shopify(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_store text; s jsonb := app_secret('shopify_sync'); cust boolean; tok text; f_line boolean := true; f_mail boolean := false; fl text; v constant text := '2026-10';
begin
  select coalesce(nullif(regexp_replace(regexp_replace(btrim(p->>'store'), '^https?://', ''), '/.*$', ''), ''), store) into v_store from shopify_sync;
  if coalesce(v_store, '') !~* '^[a-z0-9][a-z0-9.-]+$' then raise exception 'Store address is not valid'; end if;
  if nullif(btrim(p->>'token'), '') is not null then s := jsonb_build_object('token', btrim(p->>'token'));
  elsif nullif(btrim(p->>'clientId'), '') is not null and nullif(btrim(p->>'clientSecret'), '') is not null then
    s := jsonb_build_object('client_id', btrim(p->>'clientId'), 'client_secret', btrim(p->>'clientSecret'));
  end if;
  if s is null then raise exception 'Enter the Shopify access token (or the client ID and secret)'; end if;
  select coalesce((p->>'includeCustomer')::boolean, include_customer) into cust from sync_config;
  perform app_secret_save('shopify_sync', s - 'made' - 'until');
  update shopify_sync set store = v_store, api_version = v;
  tok := shopify_db_token();
  perform shopify_graphql(tok, '{ shop { name } }', '{}');
  -- what this app may read: a refusal here must never stop the order sync
  begin perform shopify_graphql(tok, '{ orders(first: 1) { nodes { shippingAddress { address1 address2 } } } }', '{}'); exception when others then f_line := false; end;
  if cust then
    begin perform shopify_graphql(tok, '{ orders(first: 1) { nodes { email } } }', '{}'); f_mail := true; exception when others then f_mail := false; end;
  end if;
  fl := 'id name createdAt updatedAt cancelledAt displayFinancialStatus displayFulfillmentStatus paymentGatewayNames tags totalPriceSet { shopMoney { amount } }'
     || ' shippingAddress { ' || case when cust then 'name phone ' else '' end || 'city province zip' || case when f_line then ' address1 address2' else '' end || ' }'
     || case when cust then ' customer { displayName phone }' else '' end || case when f_mail then ' email' else '' end
     || ' lineItems(first: 10) { nodes { sku } } discountCodes fulfillments(first: 5) { status displayStatus createdAt deliveredAt }';
  update sync_config set include_customer = cust;
  update shopify_sync set fields = fl, flags = jsonb_build_object('customer', cust, 'address', true, 'line', f_line, 'items', true, 'ship', true),
         sig = 'dashboard', last_ok_at = null, last_error = null;
  return app_status();
end $$;

-- Apps Script handed its Shopify settings over with this; once an admin set them here, it can't replace them.
create or replace function public.shopify_sync_configure(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if coalesce(p->>'store', '') !~* '^[a-z0-9][a-z0-9.-]+$' then raise exception 'Store address is not valid'; end if;
  if (select sig from shopify_sync) = 'dashboard' then return shopify_sync_status() || jsonb_build_object('sig', p->>'sig'); end if;
  perform app_secret_save('shopify_sync', jsonb_strip_nulls(jsonb_build_object('token', p->>'token', 'client_id', p->>'client_id', 'client_secret', p->>'client_secret')));
  update shopify_sync set store = p->>'store', api_version = p->>'api_version', fields = p->>'fields', flags = coalesce(p->'flags', '{}'),
         sig = p->>'sig', last_ok_at = null, last_error = null;
  return shopify_sync_status();
end $$;
create or replace function public.shopify_sync_status()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('ready', ready, 'sig', sig, 'last_ok_at', last_ok_at, 'error', last_error, 'note', note,
           'home', case when (select home from sync_config) then 'supabase' else 'apps-script' end) from shopify_sync
$$;

------------------------------------------------------------------------------------------------
-- Users
------------------------------------------------------------------------------------------------
create extension if not exists pgcrypto with schema extensions;
create or replace function public.app_password() returns text language sql volatile set search_path = public, extensions as $$
  select string_agg(substr('abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + (('x' || encode(gen_random_bytes(4), 'hex'))::bit(32)::bigint % 56)::int, 1), '')
    from generate_series(1, 14)
$$;

create or replace function public.app_set_password(p_user uuid, p_password text)
returns text language plpgsql security definer set search_path = public, extensions as $$
declare pw text := coalesce(nullif(p_password, ''), app_password());
begin
  if length(pw) < 8 then raise exception 'Password must be at least 8 characters'; end if;
  update auth.users set encrypted_password = crypt(pw, gen_salt('bf', 10)), email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now() where id = p_user;
  if not found then raise exception 'User not found'; end if;
  return pw;
end $$;

create or replace function public.app_add_user(p jsonb)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v_email text := lower(btrim(p->>'email')); v_id uuid; pw text := coalesce(nullif(p->>'password', ''), app_password());
begin
  if coalesce(v_email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid email'; end if;
  if coalesce(p->>'role', '') not in ('admin', 'cs', 'warehouse', 'viewer') then raise exception 'Unknown role'; end if;
  if length(pw) < 8 then raise exception 'Password must be at least 8 characters'; end if;
  select id into v_id from auth.users where lower(email) = v_email;
  if v_id is not null then perform app_set_password(v_id, pw);
  else
    v_id := gen_random_uuid();
    insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                            confirmation_token, recovery_token, email_change_token_new, email_change)
    values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', v_email, crypt(pw, gen_salt('bf', 10)), now(),
            '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');
    insert into auth.identities (id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
    values (gen_random_uuid(), v_id::text, v_id, jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true), 'email', now(), now(), now());
  end if;
  insert into staff (user_id, email, role, name, active) values (v_id, v_email, p->>'role', nullif(p->>'name', ''), true)
  on conflict (user_id) do update set email = excluded.email, role = excluded.role, name = excluded.name, active = true;
  return jsonb_build_object('email', v_email, 'password', pw);
end $$;

------------------------------------------------------------------------------------------------
-- One order, straight from Shopify
------------------------------------------------------------------------------------------------
create or replace function public.app_order_query(p_key text) returns text language sql stable security definer set search_path = public as $$
  select to_json('name:"' || replace(coalesce((select order_name from orders where order_key = p_key), p_key), '"', '') || '"')::text
$$;

create or replace function public.app_order_details(p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare tok text := shopify_db_token(); k text := regexp_replace(coalesce(p_key, ''), '[^\w-]', '', 'g'); q text; n jsonb; s jsonb; c jsonb; o jsonb; blocked jsonb := '[]'; d jsonb;
        base constant text := 'id name lineItems(first: 30) { nodes { sku title quantity } }';
begin
  if k = '' then raise exception 'Order missing'; end if;
  q := '{ orders(first: 1, query: ' || app_order_query(k) || ') { nodes { ' || base;
  begin
    d := shopify_graphql(tok, q || ' email shippingAddress { name phone address1 address2 city province zip } customer { displayName phone } } } }', '{}');
  exception when others then
    if sqlerrm !~* 'access|approved|denied|protected|email|address' then raise; end if;
    begin
      d := shopify_graphql(tok, q || ' shippingAddress { name phone address1 address2 city province zip } customer { displayName phone } } } }', '{}');
      blocked := '["email"]';
    exception when others then
      d := shopify_graphql(tok, q || ' shippingAddress { city province zip } } } }', '{}');
      blocked := '["email", "address"]';
    end;
  end;
  n := d#>'{orders,nodes,0}';
  if n is null then raise exception 'Shopify has no order %', k; end if;
  s := coalesce(nullif(n->'shippingAddress', 'null'), '{}'); c := coalesce(nullif(n->'customer', 'null'), '{}');
  o := jsonb_build_object(
    'address', nullif(concat_ws(', ', nullif(btrim(s->>'address1'), ''), nullif(btrim(s->>'address2'), '')), ''), 'email', nullif(lower(btrim(n->>'email')), ''),
    'city', nullif(s->>'city', ''), 'state', nullif(s->>'province', ''), 'pincode', nullif(regexp_replace(s->>'zip', '\s+', '', 'g'), ''),
    'customer_name', coalesce(nullif(s->>'name', ''), nullif(c->>'displayName', '')), 'phone', coalesce(nullif(s->>'phone', ''), nullif(c->>'phone', '')), 'blocked', blocked,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('sku', nullif(btrim(x->>'sku'), ''), 'title', nullif(x->>'title', ''), 'qty', greatest(1, coalesce((x->>'quantity')::int, 1))) order by i), '[]')
                from jsonb_array_elements(coalesce(n#>'{lineItems,nodes}', '[]')) with ordinality t(x, i)));
  update orders t set address = coalesce(o->>'address', t.address), email = coalesce(o->>'email', t.email), city = coalesce(o->>'city', t.city), state = coalesce(o->>'state', t.state),
         pincode = coalesce(o->>'pincode', t.pincode), customer_name = coalesce(o->>'customer_name', t.customer_name), phone = coalesce(o->>'phone', t.phone),
         items = case when jsonb_array_length(o->'items') > 0 then o->'items' else t.items end where t.order_key = k;
  return o;
end $$;

create or replace function public.app_order_tracking(p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare tok text := shopify_db_token(); k text := regexp_replace(coalesce(p_key, ''), '[^\w-]', '', 'g'); h text; n jsonb; d jsonb;
        ship constant text := 'fulfillments(first: 10) { name status displayStatus createdAt updatedAt inTransitAt deliveredAt estimatedDeliveryAt trackingInfo(first: 5) { company number url }';
begin
  if k = '' then raise exception 'Order missing'; end if;
  h := '{ orders(first: 1, query: ' || app_order_query(k) || ') { nodes { name displayFinancialStatus displayFulfillmentStatus paymentGatewayNames ' || ship;
  begin
    d := shopify_graphql(tok, h || ' events(first: 1, sortKey: HAPPENED_AT, reverse: true) { nodes { status happenedAt message city province } } }'
           || ' transactions(first: 10) { kind status gateway processedAt createdAt amountSet { shopMoney { amount } } } } } }', '{}');
  exception when others then -- events or payments may not be readable with this app's access: keep the shipment basics
    d := shopify_graphql(tok, h || ' } } } }', '{}');
  end;
  n := d#>'{orders,nodes,0}';
  if n is null then raise exception 'Shopify has no order %', k; end if;
  update orders o set financial_status = n->>'displayFinancialStatus', fulfillment_status = n->>'displayFulfillmentStatus', ship_status = s.status, delivered_at = s.delivered_at
    from shopify_ship(n->'fulfillments') s where o.order_key = k;
  return jsonb_build_object('financial_status', n->>'displayFinancialStatus', 'fulfillment_status', n->>'displayFulfillmentStatus',
    'gateways', coalesce(n->'paymentGatewayNames', '[]'), 'events', jsonb_typeof(n->'transactions') = 'array',
    'shipments', (select coalesce(jsonb_agg(jsonb_build_object('name', f->>'name', 'status', f->>'status', 'display_status', f->>'displayStatus', 'created_at', f->>'createdAt',
        'updated_at', f->>'updatedAt', 'in_transit_at', f->>'inTransitAt', 'delivered_at', f->>'deliveredAt', 'estimated_at', f->>'estimatedDeliveryAt',
        'tracking', (select coalesce(jsonb_agg(jsonb_build_object('company', t->>'company', 'number', t->>'number', 'url', t->>'url')), '[]') from jsonb_array_elements(coalesce(nullif(f->'trackingInfo', 'null'), '[]')) t),
        'last_event', (select jsonb_build_object('status', e->>'status', 'at', e->>'happenedAt', 'message', e->>'message',
           'place', nullif(concat_ws(', ', nullif(e->>'city', ''), nullif(e->>'province', '')), '')) from (select f#>'{events,nodes,0}' as e) y where jsonb_typeof(e) = 'object')) order by i), '[]')
      from jsonb_array_elements(coalesce(nullif(n->'fulfillments', 'null'), '[]')) with ordinality z(f, i)),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('kind', t->>'kind', 'status', t->>'status', 'gateway', t->>'gateway', 'at', coalesce(t->>'processedAt', t->>'createdAt'),
        'amount', (t#>>'{amountSet,shopMoney,amount}')::numeric) order by i), '[]') from jsonb_array_elements(coalesce(nullif(n->'transactions', 'null'), '[]')) with ordinality z(t, i)));
end $$;

-- Returned orders with no address yet: asked for by name, every 30 minutes
create or replace function public.shopify_fill_returns()
returns text language plpgsql security definer set search_path = public as $$
declare c shopify_sync; names text[]; tok text; n int := 0; d jsonb; m text;
begin
  select * into c from shopify_sync;
  if not c.ready or c.sig is distinct from 'dashboard' then return 'not set up'; end if;
  select array_agg(order_name) into names from (select distinct o.order_name, o.order_key from returns r join orders o on o.order_key = r.order_key
     where o.pincode is null and o.order_name is not null order by o.order_key desc limit 500) x;
  if names is not null then
    begin
      tok := shopify_db_token();
      for i in 0..(cardinality(names) - 1) / 50 loop
        d := shopify_graphql(tok, 'query($q: String!) { orders(first: 50, query: $q) { nodes { ' || c.fields || ' } } }',
               jsonb_build_object('q', (select string_agg('name:"' || replace(x, '"', '') || '"', ' OR ') from unnest(names[i * 50 + 1:i * 50 + 50]) x)));
        n := n + shopify_save_orders(d#>'{orders,nodes}', c.flags);
      end loop;
      m := case when n < cardinality(names) then (cardinality(names) - n) || ' not found in Shopify' else 'ok' end;
    exception when others then m := 'Error: ' || left(sqlerrm, 300); end;
  else m := 'ok'; end if;
  if (select message from sync_state where source = 'shopify:returns') is distinct from m then perform sync_note('shopify:returns', n, m); end if;
  return m;
end $$;

------------------------------------------------------------------------------------------------
-- What the dashboard calls. Staff actions for any signed-in staff member, the rest for admins only.
-- "home": false tells the dashboard that Apps Script still runs the sync, so it asks Apps Script instead.
------------------------------------------------------------------------------------------------
create or replace function public.app_run_sql(p_sql text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare q text := regexp_replace(btrim(coalesce(p_sql, '')), ';\s*$', ''); r jsonb; n int;
begin
  if q = '' then raise exception 'Type some SQL first'; end if;
  if q ~* '^\s*(select|with|table|values)\M' and q !~ ';' then
    begin
      execute 'select coalesce(jsonb_agg(to_jsonb(t)), ''[]'') from (select * from (' || q || E'\n) a limit 500) t' into r;
      return jsonb_build_object('rows', r, 'count', jsonb_array_length(r));
    exception when feature_not_supported or syntax_error then null; -- e.g. WITH ... UPDATE: run as it is
    end;
  end if;
  execute q;
  get diagnostics n = row_count;
  return jsonb_build_object('rows', '[]'::jsonb, 'count', n);
end $$;

create or replace function public.app_action(p_action text, p jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = public as $$
declare c sync_config; r jsonb; x jsonb; nm text; t text; v_detail text;
begin
  if not is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into c from sync_config;
  if not c.home and p_action not in ('status', 'saveGoogle', 'saveShopify') and not (p_action in ('orderDetails', 'orderTracking') and (select sig is not null from shopify_sync)) then
    return '{"home": false}';
  end if;
  if p_action in ('syncCalls', 'syncRemarks', 'syncComplaints') then return '{"ok": true, "data": {"queued": true}}'; end if; -- written within 10 seconds by the timer
  begin
    if p_action = 'orderDetails' then return jsonb_build_object('ok', true, 'data', app_order_details(p->>'orderKey')); end if;
    if p_action = 'orderTracking' then return jsonb_build_object('ok', true, 'data', app_order_tracking(p->>'orderKey')); end if;
    if not is_admin() then raise exception 'Only admins can do this'; end if;
    case p_action
      when 'status' then r := app_status();
      when 'saveGoogle' then r := app_save_google(p);
      when 'saveShopify' then r := app_save_shopify(p);
      when 'saveSheets' then
        foreach nm in array array['calls', 'warehouse'] loop
          continue when p->>nm is null;
          t := sheet_id(p->>nm);
          if t is null then raise exception 'That does not look like a Google Sheet link: %', p->>nm; end if;
          perform gs_tab(t, case nm when 'calls' then 'Order_confirmation_call' else 'Website' end); -- fails early if it can't be opened
          if nm = 'calls' then update sync_config set calls_sheet = t; else update sync_config set warehouse_sheet = t; end if;
        end loop;
        r := app_status();
      when 'listTabs' then
        t := sheet_id(p->>'link');
        if t is null then raise exception 'That does not look like a Google Sheet link'; end if;
        x := gs_call('GET', gs_enc(t) || '?fields=properties.title,sheets.properties.title')::jsonb;
        r := jsonb_build_object('title', x#>>'{properties,title}', 'tabs', (select jsonb_agg(e#>>'{properties,title}' order by i) from jsonb_array_elements(x->'sheets') with ordinality y(e, i)));
      when 'addSource' then
        nm := left(btrim(regexp_replace(lower(coalesce(p->>'name', '')), '[^a-z0-9]+', '_', 'g'), '_'), 40);
        if nm = '' then raise exception 'Give the sheet a short name, e.g. aisensy'; end if;
        t := sheet_id(p->>'link');
        if t is null then raise exception 'That does not look like a Google Sheet link'; end if;
        if coalesce(btrim(p->>'tab'), '') = '' then raise exception 'Pick the tab to sync'; end if;
        x := jsonb_build_object('name', nm, 'label', btrim(p->>'name'), 'sheetId', t, 'tab', btrim(p->>'tab'), 'headerRow', greatest(1, coalesce((p->>'headerRow')::int, 1)), 'includePersonal', coalesce((p->>'includePersonal')::boolean, false));
        x := x || jsonb_build_object('columns', (select coalesce(jsonb_agg(g.h order by g.i), '[]') from gs_extra_header(jsonb_build_array(
               gs_get(t, gs_range(gs_tab(t, x->>'tab')->>'title', (x->>'headerRow') || ':' || (x->>'headerRow')))::jsonb#>'{values,0}'), 1, (x->>'includePersonal')::boolean) g));
        if x->'columns' = '[]' then raise exception 'Row % of "%" has no column names', x->>'headerRow', x->>'tab'; end if;
        update sync_config set extra_at = null, extra = (select coalesce(jsonb_agg(e), '[]') from jsonb_array_elements(extra) e where e->>'name' <> nm) || jsonb_build_array(x);
        r := jsonb_build_object('result', 'its rows arrive within a minute or two', 'status', app_status());
      when 'removeSource' then
        nm := p->>'name';
        update sync_config set extra = (select coalesce(jsonb_agg(e), '[]') from jsonb_array_elements(extra) e where e->>'name' <> nm);
        delete from sheet_rows where source = nm;
        delete from sync_state where source = 'extra:' || nm;
        delete from sync_sources where source = 'extra:' || nm;
        r := app_status();
      when 'resetShopifySync' then delete from sync_state where source = 'shopify:orders'; r := app_status();
      when 'syncNow' then update sync_config set extra_at = null; r := '{"result": "queued"}';
      when 'resyncSheets' then update sync_sources set hash = null where source ~ '^(sheet|extra):'; update sync_config set extra_at = null; r := jsonb_build_object('result', 'queued');
      when 'compare' then r := app_compare();
      when 'applyUpdates' then
        r := app_update();
        if r ? 'error' then raise exception '%', substr(r->>'error', 8); end if;
      when 'runSql' then r := app_run_sql(p->>'sql');
      when 'addUser' then r := app_add_user(p);
      when 'resetPassword' then r := jsonb_build_object('password', app_set_password((p->>'userId')::uuid, p->>'password'));
      when 'updateUser' then
        if p ? 'role' and coalesce(p->>'role', '') not in ('admin', 'cs', 'warehouse', 'viewer') then raise exception 'Unknown role'; end if;
        update staff set role = coalesce(p->>'role', role), active = coalesce((p->>'active')::boolean, active), name = case when p ? 'name' then nullif(p->>'name', '') else name end where user_id = (p->>'userId')::uuid;
        r := '{"ok": true}';
      else raise exception 'Unknown action';
    end case;
    r := jsonb_build_object('ok', true, 'data', r);
  exception when others then r := jsonb_build_object('ok', false, 'error', sqlerrm);
  end;
  if p_action <> 'status' then
    v_detail := case p_action when 'runSql' then p->>'sql' when 'saveShopify' then 'store ' || coalesce(p->>'store', '') when 'saveGoogle' then coalesce(p->>'email', '')
                  else jsonb_strip_nulls(jsonb_build_object('email', p->'email', 'role', p->'role', 'userId', p->'userId', 'name', p->'name', 'tab', p->'tab'))::text end;
    insert into admin_log (email, action, detail, ok) values ((select email from staff where user_id = auth.uid()), p_action, left(v_detail || coalesce(E'\n' || (r->>'error'), ''), 4000), (r->>'ok')::boolean);
    perform app_publish();
  end if;
  return r;
end $$;

------------------------------------------------------------------------------------------------
-- Nothing here is for the public API except app_action
------------------------------------------------------------------------------------------------
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.pronamespace = 'public'::regnamespace
     and (p.proname ~ '^(app_|gs_|g_|push_|sheets?_|sync_note|sync_failed|shopify_|master_names|complaint_cells|call_cells)') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
grant execute on function public.app_action(text, jsonb) to authenticated;
grant execute on function public.shopify_sync_status(), public.shopify_sync_configure(jsonb) to service_role;

------------------------------------------------------------------------------------------------
-- Timers
------------------------------------------------------------------------------------------------
do $$
begin
  perform cron.schedule('sheets-pull', '* * * * *', 'select public.sheets_pull()');
  begin
    perform cron.schedule('sheets-push', '10 seconds', 'select public.sheets_push()');
  exception when others then -- an older pg_cron without second timers
    perform cron.schedule('sheets-push', '* * * * *', 'select public.sheets_push()');
  end;
  perform cron.schedule('shopify-returns', '7,37 * * * *', 'select public.shopify_fill_returns()');
  perform cron.schedule('app-update', '*/5 * * * *', 'select public.app_update()');
  perform cron.schedule('app-publish', '*/5 * * * *', 'select public.app_publish()');
  perform cron.schedule('shopify-cron-log', '17 * * * *', 'delete from cron.job_run_details where end_time < now() - interval ''1 day''');
exception when others then
  raise notice 'Timers not set: %', sqlerrm; -- the note in Settings says why (shopify_sync.note)
end $$;
