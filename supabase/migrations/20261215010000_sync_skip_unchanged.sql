-- Every sheet sync sent every row again with a new sync_id, so each CS edit rewrote the whole call sheet copy
-- (thousands of rows, plus their triggers and live-update messages). That load made the dashboard's own queries
-- hit the statement timeout. Now a row whose data did not change is left alone, and rows gone from the sheet are
-- removed by row number (sync_prune) instead of by sync_id.

create or replace function public.skip_unchanged_row()
returns trigger language plpgsql as $$
begin
  -- TG_ARGV: columns to ignore (sync bookkeeping and generated columns, which are not computed yet here)
  if (to_jsonb(new) - tg_argv::text[]) = (to_jsonb(old) - tg_argv::text[]) then
    return null; -- nothing changed: skip the write
  end if;
  return new;
end $$;

drop trigger if exists zz_skip_unchanged on public.cs_calls;
create trigger zz_skip_unchanged before update on public.cs_calls
  for each row execute function public.skip_unchanged_row('sync_id', 'synced_at', 'order_key', 'action_norm');
drop trigger if exists zz_skip_unchanged on public.wh_orders;
create trigger zz_skip_unchanged before update on public.wh_orders
  for each row execute function public.skip_unchanged_row('sync_id', 'synced_at', 'order_key', 'processed');
drop trigger if exists zz_skip_unchanged on public.rto_calls;
create trigger zz_skip_unchanged before update on public.rto_calls
  for each row execute function public.skip_unchanged_row('sync_id', 'synced_at', 'order_key');
drop trigger if exists zz_skip_unchanged on public.sheet_rows;
create trigger zz_skip_unchanged before update on public.sheet_rows
  for each row execute function public.skip_unchanged_row('sync_id', 'synced_at');

-- Remove rows that are no longer in the sheet: every row number not in p_rows (for sheet_rows, of one source).
create or replace function public.sync_prune(p_table text, p_rows int[], p_source text default null)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if p_table not in ('cs_calls', 'wh_orders', 'rto_calls', 'sheet_rows') then
    raise exception 'sync_prune: table % not allowed', p_table;
  end if;
  -- an empty list would wipe the table: never do that (an empty sheet keeps the old copy)
  if coalesce(array_length(p_rows, 1), 0) = 0 then raise exception 'sync_prune: no rows given'; end if;
  if p_table = 'sheet_rows' then
    if p_source is null then raise exception 'sync_prune: source needed for sheet_rows'; end if;
    delete from public.sheet_rows where source = p_source and not (row_num = any(p_rows));
  else
    execute format('delete from public.%I where not (row_num = any($1))', p_table) using p_rows;
  end if;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.sync_prune(text, int[], text) from public, anon, authenticated;
grant execute on function public.sync_prune(text, int[], text) to service_role;
