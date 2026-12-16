-- Make calls: edit the support remark of an order's latest call, and mark a remark as solved.

-- Remark edits wait here until Apps Script writes them into the REMARKS cell of the call sheet row.
create table if not exists public.remark_edits (
  id              bigserial primary key,
  order_key       text not null,
  sheet_row       integer,
  remark          text,
  created_at      timestamptz not null default now(),
  created_by_name text,
  applied_at      timestamptz,
  error           text
);
create index if not exists remark_edits_pending_idx on public.remark_edits (id) where applied_at is null and error is null;
alter table public.remark_edits enable row level security;
drop policy if exists remark_edits_read on public.remark_edits;
create policy remark_edits_read on public.remark_edits for select to authenticated using ((select public.is_staff()));
grant select on public.remark_edits to authenticated;
grant all on public.remark_edits to service_role;
grant usage, select on sequence public.remark_edits_id_seq to service_role;

-- An order whose remark was dealt with. snapshot = the remarks when it was solved: a new remark brings it back.
create table if not exists public.remark_solved (
  order_key       text primary key,
  snapshot        text,
  solved_at       timestamptz not null default now(),
  solved_by_name  text
);
alter table public.remark_solved enable row level security;
drop policy if exists remark_solved_read on public.remark_solved;
create policy remark_solved_read on public.remark_solved for select to authenticated using ((select public.is_staff()));
grant select on public.remark_solved to authenticated;
grant all on public.remark_solved to service_role;

create or replace function public.edit_call_remark(p_order_key text, p_remark text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_key text := btrim(coalesce(p_order_key, '')); v_remark text := nullif(btrim(coalesce(p_remark, '')), '');
        e public.call_entries; v_row integer;
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into e from public.call_entries where order_key = v_key and undone_at is null order by id desc limit 1;
  -- a call logged here that is not in the sheet yet: it goes in with the new remark
  if e.id is not null and e.sheet_row is null then
    update public.call_entries set remarks = v_remark where id = e.id;
    return jsonb_build_object('pending', true);
  end if;
  select max(row_num) into v_row from public.cs_calls where order_key = v_key;
  v_row := greatest(v_row, e.sheet_row);
  if v_row is null then raise exception 'This order has no call yet. Log a call with the remark.'; end if;
  update public.cs_calls set remarks = v_remark where row_num = v_row;
  update public.call_entries set remarks = v_remark where order_key = v_key and sheet_row = v_row;
  insert into public.remark_edits (order_key, sheet_row, remark, created_by_name) values (v_key, v_row, v_remark, public.staff_name());
  return jsonb_build_object('sheet_row', v_row);
end $$;
revoke all on function public.edit_call_remark(text, text) from public, anon;
grant execute on function public.edit_call_remark(text, text) to authenticated;

create or replace function public.set_remark_solved(p_order_key text, p_solved boolean, p_snapshot text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_solved then
    insert into public.remark_solved (order_key, snapshot, solved_by_name) values (btrim(p_order_key), p_snapshot, public.staff_name())
    on conflict (order_key) do update set snapshot = excluded.snapshot, solved_at = now(), solved_by_name = excluded.solved_by_name;
  else
    delete from public.remark_solved where order_key = btrim(p_order_key);
  end if;
end $$;
revoke all on function public.set_remark_solved(text, boolean, text) from public, anon;
grant execute on function public.set_remark_solved(text, boolean, text) to authenticated;
