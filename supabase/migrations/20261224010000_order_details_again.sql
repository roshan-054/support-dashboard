-- Orders with missing customer details: look in every place Shopify keeps a phone number, keep what was found when an
-- order syncs again, and read orders again that Shopify's search listed late.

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
      skus    = case when f_items and excluded.skus <> '{}' then excluded.skus else t.skus end,
      city    = case when f_addr or f_cust then coalesce(excluded.city, t.city) else t.city end,
      state   = case when f_addr or f_cust then coalesce(excluded.state, t.state) else t.state end,
      pincode = case when f_addr then coalesce(excluded.pincode, t.pincode) else t.pincode end,
      address = case when f_line then coalesce(excluded.address, t.address) else t.address end,
      customer_name = case when f_cust then coalesce(excluded.customer_name, t.customer_name) else t.customer_name end,
      email   = case when f_cust and p_nodes->0 ? 'email' then coalesce(excluded.email, t.email) else t.email end,
      phone   = case when f_cust then coalesce(excluded.phone, t.phone) else t.phone end;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.shopify_sync_orders()
returns text language plpgsql security definer set search_path = public as $$
declare c shopify_sync; st sync_state; v_since text; v_from text; v_newest text; v_after text; v_more boolean := true; v_total int := 0;
        d jsonb; tok text; v_q text; t0 timestamptz := clock_timestamp(); m text;
begin
  select * into c from shopify_sync;
  if c.sig is null or not c.ready then return 'not set up'; end if;
  if not pg_try_advisory_xact_lock(724001) then return 'already running'; end if;
  begin
    select * into st from sync_state where source = 'shopify:orders';
    v_since := coalesce(st.cursor, '2026-01-01T00:00:00+05:30');
    v_newest := v_since;
    -- Shopify's search can list a changed order some minutes late: read the last 15 minutes again each time
    v_from := to_char((v_since::timestamptz - interval '15 minutes') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
    tok := shopify_db_token();
    v_q := 'query($q: String!, $after: String) { orders(first: 50, after: $after, query: $q, sortKey: UPDATED_AT) {'
        || ' pageInfo { hasNextPage endCursor } nodes { ' || c.fields || ' } } }';
    while v_more and clock_timestamp() - t0 < interval '40 seconds' loop
      d := shopify_graphql(tok, v_q, jsonb_build_object('q', 'updated_at:>=''' || v_from || '''', 'after', v_after))->'orders';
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
    update shopify_sync set last_ok_at = now(), last_error = null where id = 1;
    return v_total || ' orders';
  exception when others then
    m := left(sqlerrm, 300);
    -- shown on the dashboard once, not every minute (each change makes open pages reload)
    if (select last_error from shopify_sync) is distinct from m then
      insert into sync_state (source, message) values ('shopify:orders', 'Error: ' || m)
      on conflict (source) do update set message = excluded.message;
    end if;
    update shopify_sync set last_error = m where id = 1;
    return 'Error: ' || m;
  end;
end $$;

create or replace function public.app_order_details(p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare tok text := shopify_db_token(); k text := regexp_replace(coalesce(p_key, ''), '[^\w-]', '', 'g'); q text; n jsonb; s jsonb; c jsonb; o jsonb; blocked jsonb := '[]'; d jsonb;
        base constant text := 'id name tags lineItems(first: 30) { nodes { sku title quantity } }';
        addr constant text := 'name phone address1 address2 city province zip'; b jsonb; v_phone text; v_id text;
begin
  if k = '' then raise exception 'Order missing'; end if;
  q := '{ orders(first: 1, query: ' || app_order_query(k) || ') { nodes { ' || base;
  begin
    begin -- every place Shopify may keep the phone number
      d := shopify_graphql(tok, q || ' email phone customAttributes { key value } shippingAddress { ' || addr || ' } billingAddress { ' || addr || ' }'
             || ' customer { displayName defaultPhoneNumber { phoneNumber } defaultAddress { phone } } } } }', '{}');
    exception when others then
      d := shopify_graphql(tok, q || ' email shippingAddress { ' || addr || ' } customer { displayName phone } } } }', '{}');
    end;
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
  s := coalesce(nullif(n->'shippingAddress', 'null'), '{}'); c := coalesce(nullif(n->'customer', 'null'), '{}'); b := coalesce(nullif(n->'billingAddress', 'null'), '{}');
  select x into v_phone from unnest(array[s->>'phone', n->>'phone', b->>'phone', c#>>'{defaultPhoneNumber,phoneNumber}', c->>'phone', c#>>'{defaultAddress,phone}',
      (select a->>'value' from jsonb_array_elements(case when jsonb_typeof(n->'customAttributes') = 'array' then n->'customAttributes' else '[]' end) a
        where a->>'key' ~* 'phone|mobile|whatsapp|contact' and length(regexp_replace(a->>'value', '\D', '', 'g')) between 10 and 13 limit 1)]) with ordinality u(x, i)
   where btrim(coalesce(x, '')) <> '' order by i limit 1;
  v_id := substring(n->>'id' from '(\d+)$');
  o := jsonb_build_object(
    'address', nullif(concat_ws(', ', nullif(btrim(s->>'address1'), ''), nullif(btrim(s->>'address2'), '')), ''), 'email', nullif(lower(btrim(n->>'email')), ''),
    'city', nullif(s->>'city', ''), 'state', nullif(s->>'province', ''), 'pincode', nullif(regexp_replace(s->>'zip', '\s+', '', 'g'), ''),
    'customer_name', coalesce(nullif(s->>'name', ''), nullif(c->>'displayName', ''), nullif(b->>'name', '')), 'phone', v_phone, 'blocked', blocked,
    'tags', case when jsonb_typeof(n->'tags') = 'array' then n->'tags' else '[]' end,
    -- shown when there is no delivery address, but never saved as one
    'billing', nullif(concat_ws(', ', nullif(btrim(b->>'address1'), ''), nullif(btrim(b->>'address2'), ''), nullif(b->>'city', ''), nullif(b->>'province', ''), nullif(b->>'zip', '')), ''),
    'url', (select 'https://' || store || '/admin/orders/' || v_id from shopify_sync where v_id is not null),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('sku', nullif(btrim(x->>'sku'), ''), 'title', nullif(x->>'title', ''), 'qty', greatest(1, coalesce((x->>'quantity')::int, 1))) order by i), '[]')
                from jsonb_array_elements(coalesce(n#>'{lineItems,nodes}', '[]')) with ordinality t(x, i)));
  update orders t set address = coalesce(o->>'address', t.address), email = coalesce(o->>'email', t.email), city = coalesce(o->>'city', t.city), state = coalesce(o->>'state', t.state),
         pincode = coalesce(o->>'pincode', t.pincode), customer_name = coalesce(o->>'customer_name', t.customer_name), phone = coalesce(o->>'phone', t.phone),
         tags = array(select jsonb_array_elements_text(o->'tags')),
         skus = case when coalesce(t.skus, '{}') = '{}' then array(select x->>'sku' from jsonb_array_elements(o->'items') x where x->>'sku' is not null) else t.skus end,
         items = case when jsonb_array_length(o->'items') > 0 then o->'items' else t.items end where t.order_key = k;
  return o;
end $$;

-- Orders that arrived without a phone number, address or products: ask Shopify again, order by order (4 tries over 7 hours).
create table if not exists public.shopify_detail_checks (order_key text primary key, tries int not null default 0, next_at timestamptz not null default now());
alter table public.shopify_detail_checks enable row level security;
revoke all on public.shopify_detail_checks from public, anon, authenticated;

create or replace function public.shopify_fill_details()
returns text language plpgsql security definer set search_path = public as $$
declare c shopify_sync; k text; n int := 0; t0 timestamptz := clock_timestamp();
begin
  select * into c from shopify_sync;
  if c.sig is null or not c.ready or not coalesce((c.flags->>'customer')::boolean, false) then return 'not set up'; end if;
  if not pg_try_advisory_xact_lock(724005) then return 'already running'; end if;
  for k in select o.order_key from orders o left join shopify_detail_checks x using (order_key)
            where o.created_at > now() - interval '30 days' and o.cancelled_at is null
              and (o.phone is null or o.pincode is null or (coalesce(o.skus, '{}') = '{}' and coalesce(o.items, '[]') = '[]'))
              and coalesce(x.tries, 0) < 4 and coalesce(x.next_at, '-infinity') <= now()
            order by coalesce(x.tries, 0), o.created_at desc limit 15 loop
    exit when clock_timestamp() - t0 > interval '30 seconds';
    begin perform app_order_details(k); n := n + 1; exception when others then null; end;
    insert into shopify_detail_checks as x (order_key, tries, next_at) values (k, 1, now() + interval '5 minutes')
    on conflict (order_key) do update set tries = x.tries + 1, next_at = now() + case x.tries when 1 then interval '1 hour' else interval '6 hours' end;
  end loop;
  return n || ' order(s) asked for again';
end $$;
revoke all on function public.shopify_fill_details() from public, anon, authenticated;

do $$ begin
  perform cron.schedule('shopify-details', '*/2 * * * *', 'select public.shopify_fill_details()');
exception when others then
  raise notice 'Timer not set: %', sqlerrm;
end $$;
