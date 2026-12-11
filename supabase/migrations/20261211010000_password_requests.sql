-- "Forgot password? Ask an admin": the sign-in page files a request, admins see it in Settings > Users
-- and set a new password there. Requests only record an email; nothing about the account is revealed.
create table if not exists public.password_requests (
  id          bigint generated always as identity primary key,
  email       text not null,
  user_id     uuid,
  created_at  timestamptz not null default now(),
  handled_at  timestamptz,
  handled_by  text
);
create index if not exists password_requests_open on public.password_requests (created_at) where handled_at is null;
alter table public.password_requests enable row level security;
drop policy if exists "admin reads" on public.password_requests;
create policy "admin reads" on public.password_requests for select to authenticated using (public.is_admin());
drop policy if exists "admin updates" on public.password_requests;
create policy "admin updates" on public.password_requests for update to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, update on public.password_requests to authenticated;
grant all on public.password_requests to service_role;

-- Anyone may call this from the sign-in page. It always answers the same way, so it can't be used to
-- find out which emails have a login, and it keeps at most one open request per person.
create or replace function public.request_password_reset(p_email text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  e text := lower(trim(coalesce(p_email, '')));
  uid uuid;
begin
  if e = '' or length(e) > 200 then return; end if;
  select user_id into uid from public.staff where lower(email) = e and active limit 1;
  if uid is null then return; end if;
  if exists (select 1 from public.password_requests where user_id = uid and handled_at is null) then return; end if;
  insert into public.password_requests (email, user_id) values (e, uid);
end $$;
revoke all on function public.request_password_reset(text) from public;
grant execute on function public.request_password_reset(text) to anon, authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.password_requests;
    exception when duplicate_object then null;
    end;
  end if;
end $$;
