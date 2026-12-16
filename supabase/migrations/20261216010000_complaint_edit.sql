-- Edit a complaint after it was added: type, details, product and issue tag.
-- The complaints_mark_dirty trigger rewrites its sheet row on the next sync.
create or replace function public.edit_complaint(p_id bigint, p_category text, p_details text, p_product text, p_issue text)
returns public.complaints language plpgsql security definer set search_path = public as $$
declare r public.complaints;
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  if coalesce(btrim(p_category), '') = '' then raise exception 'Choose a complaint type'; end if;
  update public.complaints
     set category = btrim(p_category),
         details = nullif(btrim(coalesce(p_details, '')), ''),
         product = public.complaint_product(p_product),
         issue = public.tidy_label(p_issue)
   where id = p_id
  returning * into r;
  if not found then raise exception 'Complaint % not found', p_id; end if;
  return r;
end $$;
revoke all on function public.edit_complaint(bigint, text, text, text, text) from public, anon;
grant execute on function public.edit_complaint(bigint, text, text, text, text) to authenticated;
