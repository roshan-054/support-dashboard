-- Branding (Settings > Branding): app name, subtitle, logo and favicon, editable by admins from the dashboard.
-- Everyone can read it, including the sign-in page before login: it holds nothing private.
create table if not exists public.branding (
  id          int primary key default 1 check (id = 1),
  name        text check (char_length(name) <= 60),
  subtitle    text check (char_length(subtitle) <= 80),
  logo        text check (logo is null or (logo like 'data:image/%' and octet_length(logo) <= 400000)),
  favicon     text check (favicon is null or (favicon like 'data:image/%' and octet_length(favicon) <= 200000)),
  updated_at  timestamptz not null default now(),
  updated_by  text
);
alter table public.branding enable row level security;
drop policy if exists "anyone reads" on public.branding;
create policy "anyone reads" on public.branding for select to anon, authenticated using (true);
drop policy if exists "admin inserts" on public.branding;
create policy "admin inserts" on public.branding for insert to authenticated with check (public.is_admin());
drop policy if exists "admin updates" on public.branding;
create policy "admin updates" on public.branding for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "admin deletes" on public.branding;
create policy "admin deletes" on public.branding for delete to authenticated using (public.is_admin());
grant select on public.branding to anon, authenticated;
grant insert, update, delete on public.branding to authenticated;
grant all on public.branding to service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.branding;
    exception when duplicate_object then null;
    end;
  end if;
end $$;
