-- An order without a delivery address (Shopify: "Shipping not required") uses its billing address, marked as such.
alter table public.orders add column if not exists address_is_billing boolean not null default false;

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
      address_is_billing = t.address_is_billing and coalesce(excluded.address, excluded.city, excluded.pincode) is null,
      customer_name = case when f_cust then coalesce(excluded.customer_name, t.customer_name) else t.customer_name end,
      email   = case when f_cust and p_nodes->0 ? 'email' then coalesce(excluded.email, t.email) else t.email end,
      phone   = case when f_cust then coalesce(excluded.phone, t.phone) else t.phone end;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.app_order_details(p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare tok text := shopify_db_token(); k text := regexp_replace(coalesce(p_key, ''), '[^\w-]', '', 'g'); q text; n jsonb; s jsonb; c jsonb; o jsonb; blocked jsonb := '[]'; d jsonb;
        base constant text := 'id name tags lineItems(first: 30) { nodes { sku title quantity } }';
        addr constant text := 'name phone address1 address2 city province zip'; b jsonb; a jsonb; v_phone text; v_id text;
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
  -- a product marked "shipping not required" leaves only a billing address on the order
  a := case when coalesce(nullif(s->>'address1', ''), nullif(s->>'city', ''), nullif(s->>'zip', '')) is null and coalesce(nullif(b->>'address1', ''), nullif(b->>'city', ''), nullif(b->>'zip', '')) is not null then b else s end;
  select x into v_phone from unnest(array[s->>'phone', n->>'phone', b->>'phone', c#>>'{defaultPhoneNumber,phoneNumber}', c->>'phone', c#>>'{defaultAddress,phone}',
      (select f->>'value' from jsonb_array_elements(case when jsonb_typeof(n->'customAttributes') = 'array' then n->'customAttributes' else '[]' end) f
        where f->>'key' ~* 'phone|mobile|whatsapp|contact' and length(regexp_replace(f->>'value', '\D', '', 'g')) between 10 and 13 limit 1)]) with ordinality u(x, i)
   where btrim(coalesce(x, '')) <> '' order by i limit 1;
  v_id := substring(n->>'id' from '(\d+)$');
  o := jsonb_build_object(
    'address', nullif(concat_ws(', ', nullif(btrim(a->>'address1'), ''), nullif(btrim(a->>'address2'), '')), ''), 'email', nullif(lower(btrim(n->>'email')), ''),
    'city', nullif(a->>'city', ''), 'state', nullif(a->>'province', ''), 'pincode', nullif(regexp_replace(a->>'zip', '\s+', '', 'g'), ''),
    'customer_name', coalesce(nullif(s->>'name', ''), nullif(c->>'displayName', ''), nullif(b->>'name', '')), 'phone', v_phone, 'blocked', blocked,
    'tags', case when jsonb_typeof(n->'tags') = 'array' then n->'tags' else '[]' end,
    'address_is_billing', a = b and a <> s,
    'url', (select 'https://' || store || '/admin/orders/' || v_id from shopify_sync where v_id is not null),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('sku', nullif(btrim(x->>'sku'), ''), 'title', nullif(x->>'title', ''), 'qty', greatest(1, coalesce((x->>'quantity')::int, 1))) order by i), '[]')
                from jsonb_array_elements(coalesce(n#>'{lineItems,nodes}', '[]')) with ordinality t(x, i)));
  update orders t set address_is_billing = case when o->>'address' is null and o->>'city' is null then t.address_is_billing else (o->>'address_is_billing')::boolean end, address = coalesce(o->>'address', t.address), email = coalesce(o->>'email', t.email), city = coalesce(o->>'city', t.city), state = coalesce(o->>'state', t.state),
         pincode = coalesce(o->>'pincode', t.pincode), customer_name = coalesce(o->>'customer_name', t.customer_name), phone = coalesce(o->>'phone', t.phone),
         tags = array(select jsonb_array_elements_text(o->'tags')),
         skus = case when coalesce(t.skus, '{}') = '{}' then array(select x->>'sku' from jsonb_array_elements(o->'items') x where x->>'sku' is not null) else t.skus end,
         items = case when jsonb_array_length(o->'items') > 0 then o->'items' else t.items end where t.order_key = k;
  return o;
end $$;

-- ask again now for the orders that were already looked up without this
delete from public.shopify_detail_checks where order_key is not null;
