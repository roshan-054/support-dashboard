-- Settings the dashboard can read straight from the database (no secrets: tokens are masked).
-- Apps Script writes this row after every sync and every Settings change.
create table if not exists public.app_settings (
  id          int primary key default 1 check (id = 1),
  data        jsonb not null,
  updated_at  timestamptz not null default now()
);
alter table public.app_settings enable row level security;
drop policy if exists "admin read" on public.app_settings;
create policy "admin read" on public.app_settings for select to authenticated using (public.is_admin());
grant select on public.app_settings to authenticated;
grant all on public.app_settings to service_role;

-- Live updates: the dashboard listens to sync_state and reloads when a sync lands.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.sync_state;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.app_settings;
    exception when duplicate_object then null;
    end;
  end if;
end $$;
