-- Make calls: the lists shown in the Log call form (callers, actions, reasons, responses), edited by admins in
-- Settings > Make calls. One row; an empty or missing list falls back to the built-in one.
create table if not exists public.call_settings (
  id         int primary key default 1 check (id = 1),
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.call_settings enable row level security;
drop policy if exists "staff read" on public.call_settings;
create policy "staff read" on public.call_settings for select to authenticated using (public.is_staff());
drop policy if exists "admin inserts" on public.call_settings;
create policy "admin inserts" on public.call_settings for insert to authenticated with check (public.is_admin());
drop policy if exists "admin updates" on public.call_settings;
create policy "admin updates" on public.call_settings for update to authenticated using (public.is_admin()) with check (public.is_admin());
revoke all on public.call_settings from anon;
grant select, insert, update on public.call_settings to authenticated;
grant all on public.call_settings to service_role;
