-- Settings > Database: rows, storage and the biggest tables, read straight from the database (admins only).
create or replace function public.db_status()
returns json
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare
  result json;
begin
  if not public.is_admin() then
    raise exception 'Only admins can see the database status';
  end if;
  select json_build_object(
    'checked_at', now(),
    'rows', json_build_object(
      'cs_calls',   (select count(*) from public.cs_calls),
      'wh_orders',  (select count(*) from public.wh_orders),
      'rto_calls',  (select count(*) from public.rto_calls),
      'orders',     (select count(*) from public.orders),
      'sheet_rows', (select count(*) from public.sheet_rows),
      'order_events', (select count(*) from public.order_events)
    ),
    'extra_rows', coalesce((select json_object_agg(source, n) from (select source, count(*) n from public.sheet_rows group by source) x), '{}'::json),
    'db_bytes', pg_database_size(current_database()),
    'app_bytes', (select coalesce(sum(pg_total_relation_size(c.oid)), 0)
                    from pg_class c join pg_namespace n on n.oid = c.relnamespace
                   where n.nspname = 'public' and c.relkind in ('r', 'm', 'p')),
    'tables', (select coalesce(json_agg(t order by t.bytes desc), '[]'::json) from (
                 select c.relname as name, pg_total_relation_size(c.oid) as bytes
                   from pg_class c join pg_namespace n on n.oid = c.relnamespace
                  where n.nspname = 'public' and c.relkind in ('r', 'm', 'p')
                  order by 2 desc) t),
    'first_copy', (select min(applied_at) from public.schema_migrations),
    'last_sheet_sync', (select max(synced_at) from public.sync_state where source like 'sheet:%' or source like 'extra:%'),
    'migrations', (select count(*) from public.schema_migrations)
  ) into result;
  return result;
end $$;

revoke all on function public.db_status() from public, anon;
grant execute on function public.db_status() to authenticated;
