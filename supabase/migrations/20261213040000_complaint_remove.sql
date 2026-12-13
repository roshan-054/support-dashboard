-- Remove a complaint entered by mistake (and undo that). The row stays, marked deleted, so Apps Script can take it
-- out of the complaints sheet; the dashboard hides it.
alter table public.complaints add column if not exists deleted_at timestamptz;
alter table public.complaints add column if not exists deleted_by_name text;

create or replace function public.remove_complaint(p_id bigint, p_remove boolean default true)
returns public.complaints language plpgsql security definer set search_path = public as $$
declare r public.complaints;
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.complaints set
    deleted_at = case when p_remove then now() else null end,
    deleted_by_name = case when p_remove then public.staff_name() else null end,
    updated_at = now()
  where id = p_id
  returning * into r;
  if not found then raise exception 'Complaint not found'; end if;
  return r;
end $$;
revoke all on function public.remove_complaint(bigint, boolean) from public, anon;
grant execute on function public.remove_complaint(bigint, boolean) to authenticated;
