-- Supabase refuses an UPDATE or DELETE without a WHERE clause when the call comes from the dashboard
-- (the safeupdate module), also inside functions. The same functions as before, with the missing clauses.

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

create or replace function public.shopify_sync_configure(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if coalesce(p->>'store', '') !~* '^[a-z0-9][a-z0-9.-]+$' then raise exception 'Store address is not valid'; end if;
  if (select sig from shopify_sync) = 'dashboard' then return shopify_sync_status() || jsonb_build_object('sig', p->>'sig'); end if;
  perform app_secret_save('shopify_sync', jsonb_strip_nulls(jsonb_build_object('token', p->>'token', 'client_id', p->>'client_id', 'client_secret', p->>'client_secret')));
  update shopify_sync set store = p->>'store', api_version = p->>'api_version', fields = p->>'fields', flags = coalesce(p->'flags', '{}'),
         sig = p->>'sig', last_ok_at = null, last_error = null
   where id = 1;
  return shopify_sync_status();
end $$;

create or replace function public.sheets_pull(p_all boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c sync_config; s jsonb; out jsonb := '{}'; k text; m text;
begin
  select * into c from sync_config;
  if not c.home then return '"not set up"'; end if;
  if not pg_try_advisory_xact_lock(724002) then return '"already running"'; end if;
  for s in select e from jsonb_array_elements(gs_sources()) e loop
    k := 'sheet:' || (s->>'table');
    begin m := sheet_pull_main(s); exception when others then m := 'Error: ' || sqlerrm; perform sync_failed(k, sqlerrm); end;
    out := out || jsonb_build_object(k, m);
  end loop;
  if p_all or c.extra_at is null or c.extra_at < now() - interval '4 minutes 30 seconds' then
    for s in select e from jsonb_array_elements(c.extra) e loop
      k := 'extra:' || (s->>'name');
      begin m := sheet_pull_extra(s); exception when others then m := 'Error: ' || sqlerrm; perform sync_failed(k, sqlerrm); end;
      out := out || jsonb_build_object(k, m);
    end loop;
    update sync_config set extra_at = now() where id = 1;
  end if;
  -- "still syncing" for the side menu
  if not exists (select 1 from sync_state where source = 'heartbeat' and synced_at > now() - interval '110 seconds') then
    perform sync_note('heartbeat', null, 'ok');
  end if;
  return out;
end $$;

create or replace function public.push_complaints()
returns text language plpgsql security definer set search_path = public as $$
declare cfg sync_config; x jsonb; sh text; v_tab text; hr int; t jsonb; hv jsonb; hd jsonb; place text; names constant text[] := array['S.NO', 'Complaint Date', 'Complaint ID',
          'Order Id', 'Order Date', 'Customer Name', 'Mobile No.', 'Email Id', 'Address', 'Products', 'Product', 'Issue', 'Complaint Type', 'Details', 'Payment',
          'Warehouse Status', 'Status', 'Resolution', 'Resolved Date', 'Added By', 'Resolved By', 'Proof Links'];
        miss text[]; w int; ids text[]; c complaints; at int; last int; cells jsonb := '[]'; m jsonb; kept complaints[] := '{}'; ats int[] := '{}'; n int := 0; gone int := 0; idc int;
begin
  select * into cfg from sync_config;
  select e into x from jsonb_array_elements(cfg.extra) e where (e->>'name') || ' ' || (e->>'tab') ~* 'complaint' limit 1;
  sh := coalesce(x->>'sheetId', cfg.calls_sheet); v_tab := x->>'tab'; hr := case when x is null then 2 else greatest(1, coalesce((x->>'headerRow')::int, 1)) end;
  if sh is null then return 'skipped (call sheet not set)'; end if;
  place := concat_ws('|', sh, v_tab, hr);
  if not exists (select 1 from complaints where sheet_dirty) and cfg.complaints_place is not distinct from place and cfg.complaints_at > now() - interval '5 minutes' then return 'none'; end if;

  t := gs_tab(sh, v_tab, case when v_tab is null then '^complaint' end);
  hv := coalesce(gs_get(sh, gs_range(t->>'title', hr || ':' || hr))::jsonb#>'{values,0}', '[]');
  if not gs_header(hv) ?| names then hv := '[]'; end if; -- empty, or just a title: our headers from column A
  hd := gs_header(hv); w := jsonb_array_length(hv);
  select array_agg(k order by i) into miss from unnest(names) with ordinality y(k, i) where not hd ? k;
  if miss is not null then
    if w + cardinality(miss) > (t->>'cols')::int then
      perform gs_call('POST', gs_enc(sh) || ':batchUpdate', jsonb_build_object('requests', jsonb_build_array(jsonb_build_object('appendDimension',
        jsonb_build_object('sheetId', (t->>'gid')::bigint, 'dimension', 'COLUMNS', 'length', w + cardinality(miss) - (t->>'cols')::int)))));
    end if;
    perform gs_write(sh, jsonb_build_array(jsonb_build_object('range', gs_range(t->>'title', gs_col(w + 1) || hr), 'values', jsonb_build_array(to_jsonb(miss)))));
    hd := gs_header(hv || to_jsonb(miss));
  end if;
  idc := (hd->>'Complaint ID')::int;
  select array_agg(btrim(coalesce(v->>0, '')) order by i) into ids from jsonb_array_elements(coalesce(gs_get(sh, gs_range(t->>'title', gs_col(idc) || (hr + 1) || ':' || gs_col(idc)))::jsonb->'values', '[]')) with ordinality y(v, i);
  ids := coalesce(ids, '{}');
  -- a new place, or rows lost from the tab by hand: write those complaints again
  update complaints c1 set sheet_dirty = true, sheet_row = null where not c1.sheet_dirty and c1.deleted_at is null
     and (cfg.complaints_place is distinct from place or not ('C-' || c1.id = any(ids)));
  update sync_config set complaints_place = place, complaints_at = now() where id = 1;

  -- removed in the dashboard: delete their rows, lowest first
  for c in select k.* from complaints k where k.sheet_dirty and k.deleted_at is not null order by array_position(ids, 'C-' || k.id) desc nulls last loop
    at := array_position(ids, 'C-' || c.id);
    if at is not null then
      perform gs_delete_row(sh, (t->>'gid')::bigint, at + hr);
      ids := ids[1:at - 1] || ids[at + 1:];
      gone := gone + 1;
    end if;
    update complaints set sheet_dirty = false, sheet_row = null, sheet_at = now(), sheet_error = null where id = c.id;
  end loop;

  select coalesce(max(i), 0) into last from unnest(ids) with ordinality y(v, i) where v <> '';
  m := master_names();
  for c in select k.* from complaints k where k.sheet_dirty and k.deleted_at is null order by k.id limit 200 loop
    at := array_position(ids, 'C-' || c.id);
    if at is null then last := last + 1; at := last; ids[at] := 'C-' || c.id; end if;
    cells := cells || (select jsonb_agg(jsonb_build_object('range', gs_range(t->>'title', gs_col((hd->>k.key)::int) || (at + hr)), 'values',
               jsonb_build_array(jsonb_build_array(gs_typed(k.value))))) from jsonb_each_text(complaint_cells(c, m)) k where hd ? k.key);
    kept := kept || c; ats := ats || (at + hr); n := n + 1;
  end loop;
  if n + gone > 0 and cardinality(ids) > 0 then -- S.NO 1, 2, 3... down the rows that hold a complaint
    cells := cells || jsonb_build_array(jsonb_build_object('range', gs_range(t->>'title', gs_col((hd->>'S.NO')::int) || (hr + 1)), 'values',
      (select jsonb_agg(jsonb_build_array(case when coalesce(v, '') <> '' then to_jsonb(k) else '""'::jsonb end) order by i)
         from (select v, i, count(*) filter (where coalesce(v, '') <> '') over (order by i) as k from unnest(ids) with ordinality y(v, i)) z)));
  end if;
  perform gs_need_rows(sh, t, last + hr);
  perform gs_write(sh, cells);
  -- a complaint changed again meanwhile stays marked for the next run
  for i in 1..n loop
    update complaints set sheet_dirty = false, sheet_row = ats[i], sheet_at = now(), sheet_error = null where id = kept[i].id and updated_at = kept[i].updated_at;
  end loop;
  return n || ' written, ' || gone || ' removed in the complaints tab';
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
    update sync_config set code_at = now(), code_version = (select max(version) from schema_migrations) where id = 1;
    delete from sync_state where source = 'updates' and message like 'Error%';
  exception when others then
    m := 'Error: ' || left(sqlerrm, 300);
    if (select message from sync_state where source = 'updates') is distinct from m then perform sync_note('updates', null, m); end if;
    return jsonb_build_object('applied', to_jsonb(done), 'error', m, 'index', idx);
  end;
  if cardinality(done) > 0 then notify pgrst, 'reload schema'; end if;
  return jsonb_build_object('applied', to_jsonb(done), 'index', idx);
end $$;

create or replace function public.app_seed()
returns void language plpgsql security definer set search_path = public as $$
declare d jsonb;
begin
  select data into d from app_settings where id = 1;
  update sync_config set calls_sheet = coalesce(calls_sheet, nullif(d#>>'{sheets,calls}', '')), warehouse_sheet = coalesce(warehouse_sheet, nullif(d#>>'{sheets,warehouse}', '')),
         extra = case when extra = '[]' and jsonb_typeof(d#>'{sheets,extra}') = 'array' then d#>'{sheets,extra}' else extra end,
         include_customer = include_customer or coalesce((d#>>'{shopify,includeCustomer}')::boolean, false)
   where not home;
  update shopify_sync set store = coalesce(store, nullif(regexp_replace(regexp_replace(btrim(d#>>'{shopify,store}'), '^https?://', ''), '/.*$', ''), '')) where id = 1;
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
    update sync_config set google_email = v_email where id = 1;
  end if;
  perform app_seed();
  chk := app_sheet_check();
  -- switch over once both main sheets open; the sync then starts within a minute
  if (select count(*) from sync_config c, jsonb_array_elements(chk) e where e->>'id' in (c.calls_sheet, c.warehouse_sheet) and e->>'error' is null)
     = (select count(distinct x) from sync_config c, unnest(array[c.calls_sheet, c.warehouse_sheet]) x)
     and (select calls_sheet is not null and warehouse_sheet is not null from sync_config) then
    update sync_config set home = true where id = 1;
    delete from sync_sources where source is not null;
  end if;
  return jsonb_build_object('checks', chk, 'on', (select home from sync_config), 'status', app_status());
end $$;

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
  update shopify_sync set store = v_store, api_version = v where id = 1;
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
  update sync_config set include_customer = cust where id = 1;
  update shopify_sync set fields = fl, flags = jsonb_build_object('customer', cust, 'address', true, 'line', f_line, 'items', true, 'ship', true),
         sig = 'dashboard', last_ok_at = null, last_error = null
   where id = 1;
  return app_status();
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
          if nm = 'calls' then update sync_config set calls_sheet = t where id = 1; else update sync_config set warehouse_sheet = t where id = 1; end if;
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
        update sync_config set extra_at = null, extra = (select coalesce(jsonb_agg(e), '[]') from jsonb_array_elements(extra) e where e->>'name' <> nm) || jsonb_build_array(x) where id = 1;
        r := jsonb_build_object('result', 'its rows arrive within a minute or two', 'status', app_status());
      when 'removeSource' then
        nm := p->>'name';
        update sync_config set extra = (select coalesce(jsonb_agg(e), '[]') from jsonb_array_elements(extra) e where e->>'name' <> nm) where id = 1;
        delete from sheet_rows where source = nm;
        delete from sync_state where source = 'extra:' || nm;
        delete from sync_sources where source = 'extra:' || nm;
        r := app_status();
      when 'resetShopifySync' then delete from sync_state where source = 'shopify:orders'; r := app_status();
      when 'syncNow' then update sync_config set extra_at = null where id = 1; r := '{"result": "queued"}';
      when 'resyncSheets' then update sync_sources set hash = null where source ~ '^(sheet|extra):'; update sync_config set extra_at = null where id = 1; r := jsonb_build_object('result', 'queued');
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
