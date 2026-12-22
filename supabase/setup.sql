-- Pasted once into the Supabase SQL Editor (see SETUP.md). It applies the database updates listed in
-- supabase/migrations/index.json that are still missing; the last of them sets the timers, and from then on
-- Supabase fetches new updates from this repository by itself.
create extension if not exists http with schema extensions;
create extension if not exists pg_cron;

do $$
declare
  repo constant text := 'https://raw.githubusercontent.com/roshan-054/support-dashboard/main/supabase/migrations/';
  f text; v text; code text; st int; n int := 0;
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '30000');
  select status, content into st, code from extensions.http_get(repo || 'index.json?t=' || extract(epoch from now())::bigint);
  if st <> 200 then raise exception 'GitHub answered % for index.json', st; end if;
  for f in select x from jsonb_array_elements_text(code::jsonb) x order by x loop
    v := regexp_replace(f, '\.sql$', '');
    if to_regclass('public.schema_migrations') is not null then -- a new project has no tables yet
      continue when exists (select 1 from public.schema_migrations where version = v);
    end if;
    select status, content into st, code from extensions.http_get(repo || f || '?t=' || extract(epoch from now())::bigint);
    if st <> 200 then raise exception 'GitHub answered % for %', st, f; end if;
    execute code;
    insert into public.schema_migrations (version) values (v);
    n := n + 1;
  end loop;
  raise notice '% database updates applied', n;
end $$;
notify pgrst, 'reload schema';

-- What the SQL Editor shows at the end
select 'Done. Now open the dashboard: Settings > Google Sheets.' as result,
       (select count(*) from public.schema_migrations) as updates,
       (select count(*) from cron.job where active) as timers,
       (select coalesce(note, 'ok') from public.shopify_sync) as note;
