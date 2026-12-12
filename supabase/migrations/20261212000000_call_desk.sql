-- Call desk: customer support logs calls in the dashboard. Each call is saved here first (the dashboard shows it
-- at once), then Apps Script appends it to the call sheet (Order_confirmation_call) and records the sheet row.
create table if not exists public.call_entries (
  id                bigserial primary key,
  order_key         text not null,
  order_name        text,
  calling_date      date not null default ((now() at time zone 'Asia/Kolkata')::date),
  platform          text default 'Website',
  reason            text,
  call_attempt      text,
  customer_response text,
  call_done_by      text,
  action            text,
  action_norm       text generated always as (public.cs_action_norm(action)) stored,
  remarks           text,
  ticket_id         text,
  status            text default 'Done',
  customer_name     text,
  phone             text,
  email             text,
  created_by        uuid references public.staff(user_id) on delete set null,
  created_at        timestamptz not null default now(),
  sheet_row         int,
  sheet_at          timestamptz,
  sheet_error       text
);
create index if not exists call_entries_order_idx on public.call_entries (order_key, id desc);
create index if not exists call_entries_pending_idx on public.call_entries (id) where sheet_row is null;

alter table public.call_entries enable row level security;
drop policy if exists "staff read" on public.call_entries;
create policy "staff read" on public.call_entries for select to authenticated using (public.is_staff());
revoke all on public.call_entries from anon;
grant select on public.call_entries to authenticated;
grant all on public.call_entries to service_role;
grant usage, select on sequence public.call_entries_id_seq to service_role;

-- Any active staff member can log a call (the sheet keeps its own "Call Done by" list).
create or replace function public.log_call(p jsonb)
returns public.call_entries language plpgsql security definer set search_path = public as $$
declare r public.call_entries;
begin
  if not public.is_staff() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if coalesce(btrim(p->>'order_key'), '') = '' then
    raise exception 'order missing';
  end if;
  insert into public.call_entries (order_key, order_name, platform, reason, call_attempt, customer_response, call_done_by,
                                   action, remarks, ticket_id, status, customer_name, phone, email, created_by)
  values (btrim(p->>'order_key'), nullif(btrim(p->>'order_name'), ''), coalesce(nullif(p->>'platform', ''), 'Website'),
          nullif(p->>'reason', ''), nullif(p->>'call_attempt', ''), nullif(p->>'customer_response', ''),
          nullif(p->>'call_done_by', ''), nullif(p->>'action', ''), nullif(p->>'remarks', ''), nullif(p->>'ticket_id', ''),
          coalesce(nullif(p->>'status', ''), 'Done'), nullif(p->>'customer_name', ''), nullif(p->>'phone', ''),
          nullif(p->>'email', ''), auth.uid())
  returning * into r;
  return r;
end $$;
revoke all on function public.log_call(jsonb) from public, anon;
grant execute on function public.log_call(jsonb) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.call_entries;
    exception when duplicate_object then null;
    end;
  end if;
end $$;
