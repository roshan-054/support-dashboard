-- The Google Sheets sync inside Supabase, without Apps Script. Postgres signs in to Google with a service account
-- (its key is kept in Supabase Vault), reads the sheets every minute and writes dashboard calls, undos, remarks and
-- complaints back. Nothing runs until an admin adds the key in Settings > Google Sheets ("home" below).

create table if not exists public.sync_config (
  id               int primary key default 1 check (id = 1),
  google_email     text,                          -- the service account the sheets are shared with
  home             boolean not null default false, -- true: this database runs the sync, and Apps Script retires
  calls_sheet      text,
  warehouse_sheet  text,
  extra            jsonb not null default '[]',   -- More sheets: [{name, label, sheetId, tab, headerRow, includePersonal, columns}]
  include_customer boolean not null default false,
  extra_at         timestamptz,
  complaints_at    timestamptz,
  complaints_place text,
  code_version     text,
  code_at          timestamptz
);
insert into public.sync_config (id) values (1) on conflict do nothing;

-- What was last read from each sheet tab, so an unchanged tab costs nothing.
create table if not exists public.sync_sources (
  source text primary key, hash text, rows int, checked_at timestamptz, error text
);
-- Real tab names and ids (a tab may be written with stray spaces).
create table if not exists public.sync_tabs (
  sheet_id text, tab text, title text not null, gid bigint not null, primary key (sheet_id, tab)
);
do $$
declare t text;
begin
  foreach t in array array['sync_config', 'sync_sources', 'sync_tabs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
end $$;

------------------------------------------------------------------------------------------------
-- Secrets (Supabase Vault)
------------------------------------------------------------------------------------------------
create or replace function public.app_secret(p_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s jsonb;
begin
  execute 'select decrypted_secret::jsonb from vault.decrypted_secrets where name = $1' into s using p_name;
  return s;
end $$;

create or replace function public.app_secret_save(p_name text, p_value jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  execute 'select id from vault.secrets where name = $1' into v_id using p_name;
  if v_id is null then execute 'select vault.create_secret($1, $2)' using p_value::text, p_name;
  else execute 'select vault.update_secret($1, $2)' using v_id, p_value::text; end if;
end $$;

------------------------------------------------------------------------------------------------
-- Signing in to Google: a JWT signed with the service account's RSA key (RS256), swapped for a 1-hour token
------------------------------------------------------------------------------------------------
create or replace function public.g_bytes_num(b bytea) returns numeric language plpgsql immutable as $$
declare n numeric := 0; i int := 0; l int := length(b);
begin
  while i < l loop
    if l - i >= 4 then
      n := n * 4294967296 + (get_byte(b, i)::bigint * 16777216 + get_byte(b, i + 1) * 65536 + get_byte(b, i + 2) * 256 + get_byte(b, i + 3));
      i := i + 4;
    else
      n := n * 256 + get_byte(b, i);
      i := i + 1;
    end if;
  end loop;
  return n;
end $$;

create or replace function public.g_num_bytes(n numeric, len int) returns bytea language plpgsql immutable as $$
declare b bytea := ''; p numeric := 281474976710656; -- 6 bytes at a time
begin
  while length(b) < len loop
    b := decode(lpad(to_hex(mod(n, p)::bigint), 12, '0'), 'hex') || b;
    n := div(n, p);
  end loop;
  return substr(b, length(b) - len + 1);
end $$;

-- The integers in a "BEGIN PRIVATE KEY" (PKCS#8) file, in order: 0, 0, n, e, d, p, q, ...
create or replace function public.g_rsa_ints(pem text) returns numeric[] language plpgsql immutable as $$
declare b bytea := decode(regexp_replace(pem, '-----[^-]+-----|\s', '', 'g'), 'base64');
        i int := 0; t int; l int; k int; r numeric[] := '{}';
begin
  while i < length(b) loop
    t := get_byte(b, i); l := get_byte(b, i + 1); i := i + 2;
    if l > 127 then
      k := l - 128; l := 0;
      for j in 1..k loop l := l * 256 + get_byte(b, i); i := i + 1; end loop;
    end if;
    if t = 2 then r := r || g_bytes_num(substr(b, i + 1, l)); i := i + l;
    elsif t not in (48, 4) then i := i + l; -- a sequence or octet string: go inside it
    end if;
  end loop;
  return r;
end $$;

create or replace function public.g_rs256(msg text, pem text) returns bytea language plpgsql immutable set search_path = public as $$
declare a numeric[] := g_rsa_ints(pem); n numeric := a[3]; d bytea; len int := 256; m numeric; r numeric := 1; e bytea;
begin
  while n >= power(2::numeric, len * 8) loop len := len + 64; end loop;
  e := decode('3031300d060960864801650304020105000420', 'hex') || sha256(convert_to(msg, 'UTF8'));
  m := g_bytes_num(decode('0001' || repeat('ff', len - length(e) - 3) || '00', 'hex') || e);
  d := g_num_bytes(a[5], len);
  for i in 0..len - 1 loop
    for j in reverse 7..0 loop
      r := mod(r * r, n);
      if (get_byte(d, i) >> j) & 1 = 1 then r := mod(r * m, n); end if;
    end loop;
  end loop;
  return g_num_bytes(r, len);
end $$;

create or replace function public.g_b64url(b bytea) returns text language sql immutable as $$
  select rtrim(translate(encode(b, 'base64'), E'+/\n', '-_'), '=')
$$;

create or replace function public.gs_token_url() returns text language sql immutable as $$ select 'https://oauth2.googleapis.com/token' $$;
create or replace function public.gs_api() returns text language sql immutable as $$ select 'https://sheets.googleapis.com' $$;

create or replace function public.gs_http(p_method text, p_url text, p_headers jsonb, p_type text, p_body text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare r jsonb;
begin
  perform http_set_curlopt('CURLOPT_TIMEOUT_MS', '30000');
  perform http_set_curlopt('CURLOPT_CONNECTTIMEOUT_MS', '8000');
  execute 'select jsonb_build_object(''status'', x.status, ''body'', x.content) from http(($1, $2,
             (select array_agg(http_header(key, value)) from jsonb_each_text($3)), $4, $5)::http_request) x'
    into r using p_method, p_url, p_headers, p_type, p_body;
  return r;
end $$;

create or replace function public.gs_token()
returns text language plpgsql security definer set search_path = public as $$
declare s jsonb := app_secret('google_sheets'); t bigint := extract(epoch from now())::bigint; j text; r jsonb; b jsonb;
begin
  if s is null then raise exception 'Add the Google key file in Settings > Google Sheets first'; end if;
  if s->>'token' is not null and (s->>'until')::bigint > t + 300 then return s->>'token'; end if;
  j := g_b64url(convert_to('{"alg":"RS256","typ":"JWT"}', 'UTF8')) || '.' || g_b64url(convert_to(json_build_object(
         'iss', s->>'email', 'scope', 'https://www.googleapis.com/auth/spreadsheets', 'aud', 'https://oauth2.googleapis.com/token',
         'iat', t - 30, 'exp', t + 3500)::text, 'UTF8'));
  j := j || '.' || g_b64url(g_rs256(j, s->>'key'));
  r := gs_http('POST', gs_token_url(), '{}', 'application/x-www-form-urlencoded',
         'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' || j);
  b := case when r->>'body' like '{%' then (r->>'body')::jsonb else '{}' end;
  if b->>'access_token' is null then
    raise exception 'Google did not accept the key: %', coalesce(b->>'error_description', 'status ' || (r->>'status'));
  end if;
  perform app_secret_save('google_sheets', s || jsonb_build_object('token', b->>'access_token', 'until', t + coalesce((b->>'expires_in')::int, 3600)));
  return b->>'access_token';
end $$;

-- One Google Sheets request. p_path starts after /v4/spreadsheets/. Returns the answer as text.
create or replace function public.gs_call(p_method text, p_path text, p_body jsonb default null)
returns text language plpgsql security definer set search_path = public as $$
declare r jsonb; st int; m text; tok text := gs_token();
begin
  for i in 1..3 loop
    r := gs_http(p_method, gs_api() || '/v4/spreadsheets/' || p_path, jsonb_build_object('Authorization', 'Bearer ' || tok),
                 case when p_body is not null then 'application/json' end, p_body::text);
    st := (r->>'status')::int;
    if st < 300 then return r->>'body'; end if;
    -- a write that failed on Google's side may still have gone through: only reads and "too many requests" are repeated
    exit when not (st = 429 or (st >= 500 and p_method = 'GET')) or i = 3;
    perform pg_sleep(2 * i);
  end loop;
  begin m := (r->>'body')::jsonb#>>'{error,message}'; exception when others then m := null; end;
  if st = 403 and m !~* 'disabled|not been used' then
    raise exception 'Google refused: share this sheet with % as Editor (%)', (select google_email from sync_config), m;
  end if;
  raise exception 'Google Sheets %: %', st, left(coalesce(m, 'no details'), 200);
end $$;

------------------------------------------------------------------------------------------------
-- Reading a tab
------------------------------------------------------------------------------------------------
create or replace function public.gs_enc(p text) returns text language sql immutable as $$
  select coalesce(string_agg(case when c ~ '^[A-Za-z0-9._~-]$' then c
           else upper(regexp_replace(encode(convert_to(c, 'UTF8'), 'hex'), '(..)', '%\1', 'g')) end, '' order by i), '')
    from regexp_split_to_table(p, '') with ordinality s(c, i)
$$;

-- 1 -> A, 27 -> AA
create or replace function public.gs_col(n int) returns text language plpgsql immutable as $$
declare r text := '';
begin
  while n > 0 loop r := chr(65 + (n - 1) % 26) || r; n := (n - 1) / 26; end loop;
  return r;
end $$;

-- {title, gid, rows, cols} of a tab. p_tab may be a pattern (p_like) for "the tab that starts with complaint".
create or replace function public.gs_tab(p_sheet text, p_tab text, p_like text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  select jsonb_build_object('title', x->>'title', 'gid', (x->>'sheetId')::bigint,
           'rows', (x#>>'{gridProperties,rowCount}')::int, 'cols', (x#>>'{gridProperties,columnCount}')::int) into r
    from (select e->'properties' as x, i from jsonb_array_elements(
            gs_call('GET', gs_enc(p_sheet) || '?fields=sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))')::jsonb->'sheets')
            with ordinality t(e, i)) y
   where case when p_like is not null then btrim(x->>'title') ~* p_like else lower(btrim(x->>'title')) = lower(btrim(p_tab)) end
   order by (x->>'title' = p_tab) desc nulls last, i limit 1;
  if r is null then raise exception 'Tab "%" not found', coalesce(p_tab, 'Complaint Sheet'); end if;
  if p_tab is not null then
    insert into sync_tabs (sheet_id, tab, title, gid) values (p_sheet, p_tab, r->>'title', (r->>'gid')::bigint)
    on conflict (sheet_id, tab) do update set title = excluded.title, gid = excluded.gid;
  end if;
  return r;
end $$;

create or replace function public.gs_range(p_title text, p_cells text default null) returns text language sql immutable as $$
  select '''' || replace(p_title, '''', '''''') || '''' || coalesce('!' || p_cells, '')
$$;

create or replace function public.gs_get(p_sheet text, p_range text, p_dates text default 'SERIAL_NUMBER')
returns text language sql security definer set search_path = public as $$
  select gs_call('GET', gs_enc(p_sheet) || '/values/' || gs_enc(p_range)
    || '?majorDimension=ROWS&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=' || p_dates)
$$;

-- Google gives a date cell as a plain number. Read a second time with dates as text: a number that turned into text is
-- a date, and becomes "2026-12-22". If anything else differs, the sheet was edited in between: leave it for the next run.
create or replace function public.gs_dates(a jsonb, b jsonb)
returns jsonb language plpgsql immutable as $$
declare r jsonb; bad int;
begin
  a := coalesce(a, '[]'); b := coalesce(b, '[]');
  if a = b then return a; end if;
  if jsonb_array_length(a) <> jsonb_array_length(b) then raise exception 'The sheet changed while it was read; trying again in a minute'; end if;
  select jsonb_agg(row_v order by n), sum(row_bad) into r, bad from (
    select x.n, coalesce(c.v, '[]') as row_v, coalesce(c.bad, 0) as row_bad
      from (select e as ra, n from jsonb_array_elements(a) with ordinality t(e, n)) x
      join (select e as rb, n from jsonb_array_elements(b) with ordinality t(e, n)) y using (n)
      left join lateral (
        select jsonb_agg(case when jsonb_typeof(v) = 'number' and jsonb_typeof(rb->(i::int - 1)) = 'string'
                              then to_jsonb((date '1899-12-30' + floor(v::text::numeric)::int)::text) else v end order by i) as v,
               count(*) filter (where v is distinct from rb->(i::int - 1)
                 and not (jsonb_typeof(v) = 'number' and jsonb_typeof(rb->(i::int - 1)) = 'string')) as bad
          from jsonb_array_elements(ra) with ordinality u(v, i)) c on true) z;
  if bad > 0 then raise exception 'The sheet changed while it was read; trying again in a minute'; end if;
  return r;
end $$;

-- The cells of a range, dates as "2026-12-22".
create or replace function public.gs_read(p_sheet text, p_range text)
returns jsonb language sql security definer set search_path = public as $$
  select gs_dates(gs_get(p_sheet, p_range)::jsonb->'values', gs_get(p_sheet, p_range, 'FORMATTED_STRING')::jsonb->'values')
$$;

create or replace function public.gs_text(p text) returns text language sql immutable as $$
  select nullif(btrim(regexp_replace(replace(p, chr(160), ' '), '\s+', ' ', 'g')), '')
$$;
create or replace function public.gs_head(p text) returns text language sql immutable as $$
  select regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]', '', 'g')
$$;
create or replace function public.gs_num(p text) returns numeric language sql immutable as $$
  select case when regexp_replace(p, '[,₹\s]', '', 'g') ~ '^-?\d+(\.\d+)?$' then regexp_replace(p, '[,₹\s]', '', 'g')::numeric end
$$;

-- Typed dates: 9-Dec-2026, 2-Jan-26, 29 Sept 2026, 05/10/2026 (day first), 2026-12-09, 07-Apr (this year, or last year
-- if that would be in the future), and Google's day numbers.
create or replace function public.gs_date(p text, p_today date default null)
returns date language plpgsql stable as $$
declare s text := regexp_replace(lower(btrim(coalesce(p, ''))), '(\d)(st|nd|rd|th)\M', '\1', 'g');
        m text[]; d int; mo int; y int; t date := coalesce(p_today, (now() at time zone 'Asia/Kolkata')::date); r date;
        names constant text := 'janfebmaraprmayjunjulaugsepoctnovdec';
begin
  if s = '' then return null; end if;
  if s ~ '^\d+(\.\d+)?$' then
    if s::numeric > 20000 and s::numeric < 80000 then return date '1899-12-30' + floor(s::numeric)::int; end if;
    return null;
  end if;
  m := regexp_match(s, '^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})');
  if m is not null then y := m[1]; mo := m[2]; d := m[3];
  else
    m := regexp_match(s, '^(\d{1,2})[-/. ]+([a-z]{3,9})\.?(?:[-/., ]+(\d{2,4}))?$');
    if m is not null then d := m[1]; mo := position(left(m[2], 3) in names); y := m[3];
    else
      m := regexp_match(s, '^([a-z]{3,9})\.?[-/ ]+(\d{1,2}),?[-/ ]+(\d{2,4})$');
      if m is not null then mo := position(left(m[1], 3) in names); d := m[2]; y := m[3];
      else
        m := regexp_match(s, '^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$');
        if m is null then return null; end if;
        d := m[1]; mo := -m[2]::int; y := m[3];
      end if;
    end if;
    if mo < 0 then mo := -mo; elsif mo % 3 = 1 then mo := (mo + 2) / 3; else return null; end if;
  end if;
  if mo not between 1 and 12 or d not between 1 and 31 then return null; end if;
  begin
    if y is null then
      y := extract(year from t);
      if to_char(y, 'FM0000') || '-' || to_char(mo, 'FM00') || '-' || to_char(d, 'FM00') > t::text then y := y - 1; end if;
    elsif y < 100 then y := y + 2000; end if;
    if y < 2000 or y > extract(year from t) + 1 then return null; end if;
    r := make_date(y, mo, d);
  exception when others then return null; -- e.g. 31-Feb
  end;
  return r;
end $$;

------------------------------------------------------------------------------------------------
-- Sheets -> database
------------------------------------------------------------------------------------------------
create or replace function public.gs_sources() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_array(
    jsonb_build_object('table', 'cs_calls', 'sheet', calls_sheet, 'tab', 'Order_confirmation_call', 'head', 2, 'required', '["order_raw","calling_date"]'::jsonb,
      'columns', '{"calling_date":"Calling_Date","order_raw":"Order Id","platform":"Platform","reason":"Reason to call","call_attempt":"Call Attempts","customer_response":"Customer Response","call_done_by":"Call Done by","action":"Action on Order","remarks":"REMARKS","ticket_id":"Ticked ID","status":"Status"}'::jsonb),
    jsonb_build_object('table', 'wh_orders', 'sheet', warehouse_sheet, 'tab', 'Website', 'head', 1, 'required', '["order_raw"]'::jsonb,
      'columns', '{"order_date":"Order_Date","order_raw":"ORDER ID","cs_action_status":"CS_Order Action_Status","qty":"QTY","processed_by":"Processed_By","process_status":"Order Process Status","packed_by":"Packed By","logistic_partner":"Logistic Partner","remark":"Remark","shipping_charges":"Shipping Charges","processed_date":"Processed Date"}'::jsonb),
    jsonb_build_object('table', 'rto_calls', 'sheet', calls_sheet, 'tab', 'RTO Calls', 'head', 2, 'required', '["order_raw"]'::jsonb,
      'columns', '{"rto_date":"Date","platform":"Platform","calling_date":"Calling Date","order_raw":"Order id","reason":"Reason","rto_status":"RTO Status","previous_calling_status":"Previous Calling Status","current_status":"Current Status","cod_prepaid":"COD/ Prepaid"}'::jsonb))
  from sync_config
$$;

create or replace function public.sync_note(p_source text, p_rows int, p_message text)
returns void language sql security definer set search_path = public as $$
  insert into sync_state (source, rows, message, synced_at) values (p_source, p_rows, p_message, now())
  on conflict (source) do update set rows = coalesce(excluded.rows, sync_state.rows), message = excluded.message, synced_at = excluded.synced_at
$$;

-- A tab as text (for the "did it change" check). The tab's real name is looked up once and again if it stops working.
create or replace function public.gs_get_tab(p_sheet text, p_tab text, out title text, out body text)
language plpgsql security definer set search_path = public as $$
begin
  select t.title into title from sync_tabs t where t.sheet_id = p_sheet and t.tab = p_tab;
  if title is not null then
    begin
      body := gs_get(p_sheet, gs_range(title));
      return;
    exception when others then
      if sqlerrm !~ '^Google Sheets 400' then raise; end if;
    end;
  end if;
  title := gs_tab(p_sheet, p_tab)->>'title';
  body := gs_get(p_sheet, gs_range(title));
end $$;

-- Sheet cells -> [{row_num, field: value, ...}]
create or replace function public.gs_rows(v jsonb, s jsonb)
returns jsonb language plpgsql stable set search_path = public as $$
declare h int := (s->>'head')::int; miss text; r jsonb; m jsonb;
begin
  select string_agg('"' || c.value || '"', ', ') filter (where x.i is null), jsonb_object_agg(c.key, x.i) into miss, m
    from jsonb_each_text(s->'columns') c
    left join lateral (select min(i) - 1 as i from jsonb_array_elements_text(v->(h - 1)) with ordinality t(e, i) where gs_head(e) = gs_head(c.value)) x on true;
  if miss is not null then raise exception 'Column % not found in %', miss, s->>'tab'; end if;
  select coalesce(jsonb_agg(o || jsonb_build_object('row_num', n) order by n), '[]') into r from (
    select t.n, (select jsonb_object_agg(k.key, case
                   when k.key in ('calling_date', 'order_date', 'processed_date', 'rto_date') then to_jsonb(gs_date(t.e->>(k.value::int)))
                   when k.key in ('qty', 'shipping_charges') then to_jsonb(gs_num(t.e->>(k.value::int)))
                   else to_jsonb(gs_text(t.e->>(k.value::int))) end) from jsonb_each_text(m) k) as o
      from jsonb_array_elements(v) with ordinality t(e, n) where t.n > h and jsonb_array_length(t.e) > 0) z
   where exists (select 1 from jsonb_array_elements_text(s->'required') q where jsonb_typeof(o->q) <> 'null');
  return r;
end $$;

create or replace function public.sheet_pull_main(s jsonb)
returns text language plpgsql security definer set search_path = public as $$
declare v_title text; v_body text; h text; src sync_sources; r jsonb; tbl text := s->>'table'; cols text; sets text; tc text; pc text; n int;
begin
  if coalesce(s->>'sheet', '') = '' then return 'skipped (sheet link not set)'; end if;
  select * into src from sync_sources where source = 'sheet:' || tbl;
  select g.title, g.body into v_title, v_body from gs_get_tab(s->>'sheet', s->>'tab') g;
  h := md5(s->>'sheet' || v_body);
  if src.hash = h and src.error is null then
    update sync_sources set checked_at = now() where source = src.source;
    return 'no changes';
  end if;
  r := gs_rows(gs_dates(v_body::jsonb->'values', gs_get(s->>'sheet', gs_range(v_title), 'FORMATTED_STRING')::jsonb->'values'), s);
  n := jsonb_array_length(r);
  if n = 0 then raise exception 'No rows found in %, nothing synced (the old copy is kept)', s->>'tab'; end if;
  select string_agg(format('%I', k), ', '), string_agg(format('%1$I = excluded.%1$I', k), ', '),
         string_agg(format('t.%I', k), ', '), string_agg(format('p.%I', k), ', ')
    into cols, sets, tc, pc from jsonb_object_keys(s->'columns') k;
  -- only new and changed rows are written
  execute format('insert into public.%1$I (row_num, %2$s, sync_id, synced_at)
    select p.row_num, %5$s, ''db'', now() from jsonb_populate_recordset(null::public.%1$I, $1) p
     where not exists (select 1 from public.%1$I t where t.row_num = p.row_num and row(%4$s) is not distinct from row(%5$s))
    on conflict (row_num) do update set %3$s, sync_id = excluded.sync_id, synced_at = excluded.synced_at', tbl, cols, sets, tc, pc) using r;
  perform sync_prune(tbl, (select array_agg((e->>'row_num')::int) from jsonb_array_elements(r) e), null);
  insert into sync_sources values ('sheet:' || tbl, h, n, now(), null)
  on conflict (source) do update set hash = excluded.hash, rows = excluded.rows, checked_at = excluded.checked_at, error = null;
  perform sync_note('sheet:' || tbl, n, 'ok');
  return n || ' rows';
end $$;

-- More sheets: every row kept under the sheet's own column names. Customer details stay out unless asked for.
create or replace function public.gs_extra_header(v jsonb, p_row int, p_personal boolean)
returns table (i int, h text) language sql immutable set search_path = public as $$
  select (n - 1)::int, x from (select n, gs_text(e) as x from jsonb_array_elements_text(coalesce(v->(p_row - 1), '[]')) with ordinality t(e, n)) y
   where x is not null and (p_personal or x !~* 'name|mobile|phone|contact|e-?mail|address|pin\s*code' or x ~* 'order|product|sku|item|courier|logistic')
$$;

create or replace function public.sheet_pull_extra(x jsonb)
returns text language plpgsql security definer set search_path = public as $$
declare v_title text; v_body text; h text; src sync_sources; v jsonb; nm text := x->>'name'; hr int := greatest(1, coalesce((x->>'headerRow')::int, 1));
        pers boolean := coalesce((x->>'includePersonal')::boolean, false); v_rows int[]; oc int;
begin
  select * into src from sync_sources where source = 'extra:' || nm;
  select g.title, g.body into v_title, v_body from gs_get_tab(x->>'sheetId', x->>'tab') g;
  h := md5(x::text || v_body);
  if src.hash = h and src.error is null then
    update sync_sources set checked_at = now() where source = src.source;
    return 'no changes';
  end if;
  v := gs_dates(v_body::jsonb->'values', gs_get(x->>'sheetId', gs_range(v_title), 'FORMATTED_STRING')::jsonb->'values');
  select min(g.i) into oc from gs_extra_header(v, hr, pers) g where g.h ~* '^order\s*(id|no|number|#)?$';
  with r as materialized (
    select t.n::int as row_num, d.data, order_key(t.e->>oc) as order_key
      from jsonb_array_elements(v) with ordinality t(e, n)
      cross join lateral (select jsonb_object_agg(g.h, gs_text(t.e->>g.i) order by g.i) filter (where gs_text(t.e->>g.i) is not null) as data
                            from gs_extra_header(v, hr, pers) g) d
     where t.n > hr and d.data is not null
  ), w as (
    insert into sheet_rows (source, row_num, data, order_key, sync_id, synced_at)
    select nm, r.row_num, r.data, r.order_key, 'db', now() from r
     where not exists (select 1 from sheet_rows s where s.source = nm and s.row_num = r.row_num and s.data = r.data and s.order_key is not distinct from r.order_key)
    on conflict (source, row_num) do update set data = excluded.data, order_key = excluded.order_key, sync_id = excluded.sync_id, synced_at = excluded.synced_at
    returning 1
  ) select array_agg(r.row_num) into v_rows from r;
  if v_rows is not null then perform sync_prune('sheet_rows', v_rows, nm); end if;
  insert into sync_sources values ('extra:' || nm, h, coalesce(cardinality(v_rows), 0), now(), null)
  on conflict (source) do update set hash = excluded.hash, rows = excluded.rows, checked_at = excluded.checked_at, error = null;
  perform sync_note('extra:' || nm, coalesce(cardinality(v_rows), 0), 'ok');
  return coalesce(cardinality(v_rows), 0) || ' rows';
end $$;

-- An error is shown once, not on every run (each change makes open pages reload), and cleared by the next good read.
create or replace function public.sync_failed(p_source text, p_error text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_error like 'The sheet changed while%' then return; end if;
  if (select error from sync_sources where source = p_source) is distinct from left(p_error, 300) then
    perform sync_note(p_source, null, 'Error: ' || left(p_error, 300));
  end if;
  insert into sync_sources (source, checked_at, error) values (p_source, now(), left(p_error, 300))
  on conflict (source) do update set checked_at = excluded.checked_at, error = excluded.error;
end $$;

-- Every minute. The main tabs each time, More sheets every 5 minutes.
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
    update sync_config set extra_at = now();
  end if;
  -- "still syncing" for the side menu
  if not exists (select 1 from sync_state where source = 'heartbeat' and synced_at > now() - interval '110 seconds') then
    perform sync_note('heartbeat', null, 'ok');
  end if;
  return out;
end $$;

------------------------------------------------------------------------------------------------
-- Dashboard -> sheets
------------------------------------------------------------------------------------------------
create or replace function public.sheet_date(d date) returns text language sql immutable as $$ select to_char(d, 'FMDD-Mon-YYYY') $$;

-- Text goes in as if typed, so dates become dates. A leading = + - @ would make a formula: keep such text as text.
create or replace function public.gs_typed(p text) returns jsonb language sql immutable as $$
  select to_jsonb(case when p ~ '^[=+@''-]' then '''' || p else coalesce(p, '') end)
$$;

-- p_cells: [{"range": "'Tab'!A1", "values": [["x"]]}, ...] written in one go (all or nothing)
create or replace function public.gs_write(p_sheet text, p_cells jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if jsonb_array_length(coalesce(p_cells, '[]')) = 0 then return; end if;
  perform gs_call('POST', gs_enc(p_sheet) || '/values:batchUpdate', jsonb_build_object('valueInputOption', 'USER_ENTERED', 'data', p_cells));
end $$;

create or replace function public.gs_need_rows(p_sheet text, t jsonb, p_last int)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_last > (t->>'rows')::int then
    perform gs_call('POST', gs_enc(p_sheet) || ':batchUpdate', jsonb_build_object('requests', jsonb_build_array(jsonb_build_object(
      'appendDimension', jsonb_build_object('sheetId', (t->>'gid')::bigint, 'dimension', 'ROWS', 'length', p_last - (t->>'rows')::int + 100)))));
  end if;
end $$;

create or replace function public.gs_delete_row(p_sheet text, p_gid bigint, p_row int)
returns void language sql security definer set search_path = public as $$
  select gs_call('POST', gs_enc(p_sheet) || ':batchUpdate', jsonb_build_object('requests', jsonb_build_array(jsonb_build_object('deleteDimension',
    jsonb_build_object('range', jsonb_build_object('sheetId', p_gid, 'dimension', 'ROWS', 'startIndex', p_row - 1, 'endIndex', p_row))))));
$$;

-- A header row -> column number of each name (first one wins)
create or replace function public.gs_header(v jsonb) returns jsonb language sql immutable as $$
  select coalesce(jsonb_object_agg(h, i), '{}') from (
    select btrim(e) as h, min(n) as i from jsonb_array_elements_text(coalesce(v, '[]')) with ordinality t(e, n) where btrim(e) <> '' group by 1) x
$$;

create or replace function public.call_cells(e public.call_entries) returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('Calling_Date', sheet_date(e.calling_date), 'Order Id', coalesce(nullif(e.order_name, ''), e.order_key),
    'Customer Name', coalesce(e.customer_name, ''), 'Mobile No.', coalesce(e.phone, ''), 'Email Id', coalesce(e.email, ''), 'Platform', coalesce(e.platform, ''),
    'Reason to call', coalesce(e.reason, ''), 'Call Attempts', coalesce(e.call_attempt, ''), 'Customer Response', coalesce(e.customer_response, ''),
    'Call Done by', coalesce(e.call_done_by, ''), 'Action on Order', coalesce(e.action, ''), 'REMARKS', coalesce(e.remarks, ''),
    'Ticked ID', coalesce(e.ticket_id, ''), 'Status', coalesce(e.status, ''))
$$;

-- Logged calls -> new rows under the last order in the call sheet
create or replace function public.push_calls()
returns text language plpgsql security definer set search_path = public as $$
declare sh text; t jsonb; hd jsonb; ids jsonb; snos jsonb; near jsonb; e call_entries; cells jsonb := '[]'; c jsonb;
        idc int; sc int; last int := 2; sno numeric; at int; n int := 0; v_ids bigint[] := '{}'; v_at int[] := '{}'; hit int; near_from int;
begin
  if not exists (select 1 from call_entries where sheet_row is null and sheet_error is null and undone_at is null) then return 'none'; end if;
  select calls_sheet into sh from sync_config;
  t := gs_tab(sh, 'Order_confirmation_call');
  hd := gs_header(gs_get(sh, gs_range(t->>'title', '2:2'))::jsonb#>'{values,0}');
  idc := (hd->>'Order Id')::int; sc := (hd->>'S.NO')::int;
  if idc is null then raise exception 'No "Order Id" column in row 2 of Order_confirmation_call'; end if;
  ids := coalesce(gs_get(sh, gs_range(t->>'title', gs_col(idc) || '3:' || gs_col(idc)))::jsonb->'values', '[]');
  select coalesce(max(i) + 2, 2) into last from jsonb_array_elements(ids) with ordinality x(v, i) where btrim(coalesce(v->>0, '')) <> '';
  if sc is not null and last > 2 then
    snos := coalesce(gs_get(sh, gs_range(t->>'title', gs_col(sc) || '3:' || gs_col(sc) || last))::jsonb->'values', '[]');
    select gs_num(v->>0) + (last - 2 - i) into sno from jsonb_array_elements(snos) with ordinality x(v, i) where gs_num(v->>0) is not null order by i desc limit 1;
  end if;
  -- the newest rows: if an earlier run wrote a call but was cut off before saving that, the call is found here and not added twice
  near_from := greatest(3, last - 60);
  near := case when last >= 3 then gs_read(sh, gs_range(t->>'title', near_from || ':' || last)) else '[]' end;
  for e in select * from call_entries where sheet_row is null and sheet_error is null and undone_at is null order by id limit 100 loop
    c := call_cells(e);
    select near_from + i::int - 1 into hit from jsonb_array_elements(near) with ordinality x(r, i)
     where not exists (select 1 from call_entries o where o.sheet_row = near_from + i::int - 1 and o.undone_at is null)
       and not (near_from + i::int - 1 = any(v_at))
       and not exists (select 1 from jsonb_each_text(c) k where hd ? k.key and
             case when k.key = 'Calling_Date' then gs_date(r->>((hd->>k.key)::int - 1)) is distinct from e.calling_date
                  else coalesce(gs_text(r->>((hd->>k.key)::int - 1)), '') <> coalesce(gs_text(k.value), '') end)
     order by i desc limit 1;
    if hit is not null then at := hit;
    else
      n := n + 1; at := last + n;
      if sno > 0 then c := c || jsonb_build_object('S.NO', (sno + n)::text); end if;
      cells := cells || (select jsonb_agg(jsonb_build_object('range', gs_range(t->>'title', gs_col((hd->>k.key)::int) || at), 'values',
                 jsonb_build_array(jsonb_build_array(gs_typed(k.value))))) from jsonb_each_text(c) k where hd ? k.key);
    end if;
    v_ids := v_ids || e.id; v_at := v_at || at;
  end loop;
  perform gs_need_rows(sh, t, last + n);
  perform gs_write(sh, cells);
  update call_entries c1 set sheet_row = x.r, sheet_at = now() from unnest(v_ids, v_at) x(i, r) where c1.id = x.i;
  return cardinality(v_ids) || ' call(s) added to the sheet';
end $$;

-- Undone calls -> their rows deleted from the call sheet, after checking the row still holds that call
create or replace function public.push_undone()
returns text language plpgsql security definer set search_path = public as $$
declare sh text; t jsonb; v jsonb; hd jsonb; e call_entries; at int; n int := 0;
begin
  if not exists (select 1 from call_entries where undone_at is not null and sheet_removed_at is null) then return 'none'; end if;
  update call_entries set sheet_removed_at = now(), sheet_error = null where undone_at is not null and sheet_removed_at is null and sheet_row is null;
  select calls_sheet into sh from sync_config;
  -- one row a time, read fresh each time: deleting moves the rows below it
  for e in select * from call_entries where undone_at is not null and sheet_removed_at is null order by id limit 5 loop
    if t is null then t := gs_tab(sh, 'Order_confirmation_call'); end if;
    v := gs_read(sh, gs_range(t->>'title'));
    hd := gs_header(v->1);
    if not hd ? 'Order Id' then raise exception 'No "Order Id" column in row 2 of Order_confirmation_call'; end if;
    select i into at from jsonb_array_elements(v) with ordinality x(r, i)
     where i >= 3 and order_key(r->>((hd->>'Order Id')::int - 1)) = e.order_key
       and (not hd ? 'Call Done by' or coalesce(btrim(r->>((hd->>'Call Done by')::int - 1)), '') = coalesce(btrim(e.call_done_by), ''))
       and (not hd ? 'Action on Order' or coalesce(btrim(r->>((hd->>'Action on Order')::int - 1)), '') = coalesce(btrim(e.action), ''))
       and (not hd ? 'Calling_Date' or gs_date(r->>((hd->>'Calling_Date')::int - 1)) = e.calling_date)
     order by (i = e.sheet_row) desc, i desc limit 1;
    if at is not null then perform gs_delete_row(sh, (t->>'gid')::bigint, at); n := n + 1; end if;
    update call_entries set sheet_removed_at = now(), sheet_error = case when at is null then 'Undo: row not found in the call sheet' end where id = e.id;
    if at is not null then update call_entries set sheet_row = sheet_row - 1 where sheet_row > at; end if;
  end loop;
  return n || ' undone call(s) removed from the sheet';
end $$;

-- Remarks edited in the dashboard -> the REMARKS cell of that order's row
create or replace function public.push_remarks()
returns text language plpgsql security definer set search_path = public as $$
declare sh text; t jsonb; hd jsonb; ids jsonb; x remark_edits; at int; idc int; rc int; cells jsonb := '[]'; done bigint[] := '{}'; ats int[] := '{}';
begin
  if not exists (select 1 from remark_edits where applied_at is null and error is null) then return 'none'; end if;
  select calls_sheet into sh from sync_config;
  t := gs_tab(sh, 'Order_confirmation_call');
  hd := gs_header(gs_get(sh, gs_range(t->>'title', '2:2'))::jsonb#>'{values,0}');
  idc := (hd->>'Order Id')::int;
  select min(value::int) into rc from jsonb_each_text(hd) where key ~* '^remarks?$';
  if idc is null or rc is null then raise exception 'No "Order Id" or "REMARKS" column in row 2 of Order_confirmation_call'; end if;
  ids := coalesce(gs_get(sh, gs_range(t->>'title', gs_col(idc) || '3:' || gs_col(idc)))::jsonb->'values', '[]');
  for x in select * from remark_edits where applied_at is null and error is null order by id limit 100 loop
    select i + 2 into at from jsonb_array_elements(ids) with ordinality y(v, i) where order_key(v->>0) = x.order_key
     order by (i + 2 = x.sheet_row) desc nulls last, i desc limit 1;
    if at is null then update remark_edits set error = 'Order not found in the call sheet' where id = x.id; continue; end if;
    cells := cells || jsonb_build_array(jsonb_build_object('range', gs_range(t->>'title', gs_col(rc) || at), 'values', jsonb_build_array(jsonb_build_array(gs_typed(x.remark)))));
    done := done || x.id; ats := ats || at;
  end loop;
  perform gs_write(sh, cells);
  update remark_edits r set applied_at = now(), sheet_row = y.a from unnest(done, ats) y(i, a) where r.id = y.i;
  return cardinality(done) || ' remark(s) updated in the sheet';
end $$;

-- Short product names from the Master_UE sheet (SKU -> name)
create or replace function public.master_names() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare sk text; nk text; one jsonb; r jsonb;
begin
  select data into one from sheet_rows where source ilike '%master%' order by row_num limit 1;
  if one is null then return '{}'; end if;
  select k into sk from jsonb_object_keys(one) k where k ~* 'sku' order by k ~* '^\s*(product\s*)?sku\s*(code|id)?\s*$' desc limit 1;
  select k into nk from jsonb_object_keys(one) k where k is distinct from sk and k ~* 'product\s*name|item\s*name|^\s*name\s*$|title|product'
   order by k ~* 'product\s*name|item\s*name|^\s*name\s*$|title' desc limit 1;
  if sk is null or nk is null then return '{}'; end if;
  select coalesce(jsonb_object_agg(s, n), '{}') into r from (
    select distinct on (1) upper(btrim(data->>sk)) as s, btrim(data->>nk) as n from sheet_rows
     where source ilike '%master%' and btrim(coalesce(data->>sk, '')) <> '' and btrim(coalesce(data->>nk, '')) <> '' order by 1, row_num) x;
  return r;
end $$;

create or replace function public.complaint_cells(c public.complaints, m jsonb) returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'Complaint Date', to_char(c.created_at at time zone 'Asia/Kolkata', 'FMDD-Mon-YYYY HH24:MI'), 'Complaint ID', 'C-' || c.id,
    'Order Id', coalesce(nullif(c.order_name, ''), c.order_key), 'Order Date', coalesce(sheet_date(c.order_date), ''), 'Customer Name', coalesce(c.customer_name, ''),
    'Mobile No.', coalesce(c.phone, ''), 'Email Id', coalesce(c.email, ''),
    'Address', concat_ws(', ', nullif(c.address, ''), nullif(c.city, ''), nullif(c.state, ''), nullif(c.pincode, '')),
    'Products', coalesce(
      (select string_agg(coalesce(m->>upper(btrim(i->>'sku')), nullif(i->>'title', ''), nullif(i->>'sku', ''), 'Item') || ' x ' || coalesce(nullif(i->>'qty', '0'), '1'), ', ' order by n)
         from jsonb_array_elements(case when jsonb_typeof(c.items) = 'array' then c.items else '[]' end) with ordinality y(i, n)),
      (select string_agg(coalesce(m->>upper(btrim(k)), k), ', ' order by n) from unnest(c.skus) with ordinality y(k, n)), ''),
    'Product', coalesce(c.product, ''), 'Issue', coalesce(c.issue, ''), 'Complaint Type', coalesce(c.category, ''), 'Details', coalesce(c.details, ''),
    'Payment', concat_ws(' · ', nullif(c.payment_type, ''), 'Rs ' || round(c.total)),
    'Warehouse Status', case when c.wh_processed then concat_ws(' · ', 'Processed', sheet_date(c.processed_date), nullif(c.logistic_partner, '')) else coalesce(nullif(c.wh_status, ''), 'Not processed') end,
    'Status', case when c.status = 'resolved' then 'Resolved' else 'Not resolved' end, 'Resolution', coalesce(c.resolution, ''),
    'Resolved Date', case when c.status = 'resolved' then coalesce(to_char(c.resolved_at at time zone 'Asia/Kolkata', 'FMDD-Mon-YYYY HH24:MI'), '') else '' end)
  || jsonb_build_object('Added By', coalesce(c.created_by_name, ''), 'Resolved By', case when c.status = 'resolved' then coalesce(c.resolved_by_name, '') else '' end,
    'Proof Links', coalesce((select string_agg(case when p->>'kind' = 'image' then 'Image: ' else 'Video: ' end || (p->>'url'), E'\n' order by n)
       from jsonb_array_elements(case when jsonb_typeof(to_jsonb(c)->'proof') = 'array' then to_jsonb(c)->'proof' else '[]' end) with ordinality y(p, n) where coalesce(p->>'url', '') <> ''), ''))
$$;

-- Complaints -> one row each in the complaints tab, found again by Complaint ID, so the team can sort the tab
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
  update sync_config set complaints_place = place, complaints_at = now();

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

-- Every 10 seconds; does nothing (and asks Google nothing) when there is nothing to write.
create or replace function public.sheets_push()
returns jsonb language plpgsql security definer set search_path = public as $$
declare f text; m text; out jsonb := '{}';
begin
  if not (select home from sync_config) then return '"not set up"'; end if;
  if not pg_try_advisory_xact_lock(724003) then return '"already running"'; end if;
  foreach f in array array['push_calls', 'push_undone', 'push_remarks', 'push_complaints'] loop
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
