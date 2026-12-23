-- A call saved before the page had loaded the customer has no name or phone. Look them up here (saved orders first, then
-- Shopify), so the call sheet always gets them, and fill the rows that are already in the sheet without them.
alter table public.call_entries add column if not exists customer_tries int not null default 0;     -- Shopify lookups so far (3 at most)
alter table public.call_entries add column if not exists customer_next  timestamptz;                -- no lookup before this
alter table public.call_entries add column if not exists customer_dirty boolean not null default false; -- found later: the sheet row needs it

create or replace function public.call_customers()
returns text language plpgsql security definer set search_path = public as $$
declare e record; n int := 0; k int;
begin
  for i in 1..2 loop -- 1: from the saved orders, 2: after asking Shopify
    update call_entries c
       set customer_name = coalesce(c.customer_name, o.customer_name),
           phone = coalesce(c.phone, case when o.phone10 is not null then '+91 ' || left(o.phone10, 5) || ' ' || right(o.phone10, 5) else o.phone end),
           customer_dirty = c.sheet_row is not null
      from (select order_key, nullif(btrim(customer_name), '') as customer_name, nullif(btrim(phone), '') as phone, phone10 from orders) o
     where o.order_key = c.order_key and c.undone_at is null and c.created_at > now() - interval '90 days'
       and ((c.customer_name is null and o.customer_name is not null) or (c.phone is null and o.phone is not null));
    get diagnostics k = row_count;
    n := n + k;
    exit when i = 2;
    for e in select order_key from call_entries
              where (customer_name is null or phone is null) and undone_at is null and created_at > now() - interval '90 days'
                and customer_tries < 3 and coalesce(customer_next, '-infinity') < now()
              group by order_key order by max(id) desc limit 2 loop
      begin perform app_order_details(e.order_key); exception when others then null; end;
      update call_entries set customer_tries = customer_tries + 1, customer_next = now() + interval '5 minutes'
       where order_key = e.order_key and (customer_name is null or phone is null);
    end loop;
  end loop;
  return case when n = 0 then 'none' else n || ' call(s) got their customer details' end;
end $$;

-- Only empty cells are filled: what someone typed in the sheet stays.
create or replace function public.push_call_customers()
returns text language plpgsql security definer set search_path = public as $$
declare sh text; t jsonb; hd jsonb; ids jsonb; col jsonb; e record; h text; v text; at int; cells jsonb := '[]'; done bigint[] := '{}';
begin
  if not exists (select 1 from call_entries where customer_dirty) then return 'none'; end if;
  select array_agg(id) into done from call_entries where customer_dirty;
  select calls_sheet into sh from sync_config;
  t := gs_tab(sh, 'Order_confirmation_call');
  hd := gs_header(gs_get(sh, gs_range(t->>'title', '2:2'))::jsonb#>'{values,0}');
  if not hd ? 'Order Id' then raise exception 'No "Order Id" column in row 2 of Order_confirmation_call'; end if;
  ids := coalesce(gs_get(sh, gs_range(t->>'title', gs_col((hd->>'Order Id')::int) || '3:' || gs_col((hd->>'Order Id')::int)))::jsonb->'values', '[]');
  foreach h in array array['Customer Name', 'Mobile No.'] loop
    continue when not hd ? h;
    col := coalesce(gs_get(sh, gs_range(t->>'title', gs_col((hd->>h)::int) || '3:' || gs_col((hd->>h)::int)))::jsonb->'values', '[]');
    for e in select distinct on (order_key) order_key, customer_name, phone from call_entries where id = any(done) and undone_at is null order by order_key, id desc loop
      v := case h when 'Customer Name' then e.customer_name else e.phone end;
      continue when v is null;
      -- the rows of this order that the dashboard wrote; a row typed by hand has no call here and is left alone
      for at in select i::int + 2 from jsonb_array_elements(ids) with ordinality x(r, i)
                 where order_key(r->>0) = e.order_key and gs_text(col->(i::int - 1)->>0) is null
                   and exists (select 1 from call_entries c where c.order_key = e.order_key and c.sheet_row = i::int + 2) loop
        cells := cells || jsonb_build_array(jsonb_build_object('range', gs_range(t->>'title', gs_col((hd->>h)::int) || at), 'values', jsonb_build_array(jsonb_build_array(gs_typed(v)))));
      end loop;
    end loop;
  end loop;
  perform gs_write(sh, cells);
  update call_entries set customer_dirty = false where id = any(done);
  return jsonb_array_length(cells) || ' empty customer cell(s) filled in the call sheet';
end $$;
revoke all on function public.call_customers(), public.push_call_customers() from public, anon, authenticated;

-- As before, with the two steps above added
create or replace function public.sheets_push()
returns jsonb language plpgsql security definer set search_path = public as $$
declare f text; m text; out jsonb := '{}';
begin
  if not (select home from sync_config) then return '"not set up"'; end if;
  if not pg_try_advisory_xact_lock(724003) then return '"already running"'; end if;
  foreach f in array array['call_customers', 'push_calls', 'push_call_customers', 'push_undone', 'push_remarks', 'push_complaints'] loop
    -- after an error, wait a minute before trying that one again
    continue when exists (select 1 from sync_sources where source = f and error is not null and checked_at > now() - interval '1 minute');
    begin
      execute format('select public.%I()', f) into m;
      if m <> 'none' then
        delete from sync_sources where source = f;
        if exists (select 1 from sync_state where source = 'sheet:write' and message like 'Error%') then perform sync_note('sheet:write', null, 'ok'); end if;
      end if;
    exception when others then
      m := 'Error: ' || left(sqlerrm, 300);
      insert into sync_sources (source, checked_at, error) values (f, now(), m) on conflict (source) do update set checked_at = excluded.checked_at, error = excluded.error;
      if (select message from sync_state where source = 'sheet:write') is distinct from m then perform sync_note('sheet:write', null, m); end if;
    end;
    out := out || jsonb_build_object(f, m);
  end loop;
  return out;
end $$;
