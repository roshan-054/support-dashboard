-- Proof for a complaint: links to videos and images (Google Drive, YouTube, WhatsApp media, …) the customer sent.
-- Stored as [{ "url": "https://…", "kind": "video" | "image" }]. Changing it marks the sheet row dirty
-- (complaints_mark_dirty), so the "Proof Links" column of the complaints tab is rewritten on the next sync.
alter table public.complaints add column if not exists proof jsonb not null default '[]'::jsonb;

create or replace function public.set_complaint_proof(p_id bigint, p_proof jsonb)
returns public.complaints language plpgsql security definer set search_path = public as $$
declare r public.complaints; v jsonb := '[]'::jsonb; e jsonb; u text; k text;
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_proof is not null and jsonb_typeof(p_proof) <> 'array' then raise exception 'Proof must be a list of links'; end if;
  for e in select * from jsonb_array_elements(coalesce(p_proof, '[]'::jsonb)) loop
    u := btrim(coalesce(e->>'url', ''));
    if u = '' then continue; end if;
    -- only web links, so nothing else can be opened from the table
    if u !~* '^https?://\S+$' then raise exception 'Not a web link: %', left(u, 80); end if;
    k := case when e->>'kind' = 'image' then 'image' else 'video' end;
    v := v || jsonb_build_array(jsonb_build_object('url', u, 'kind', k));
  end loop;
  if jsonb_array_length(v) > 20 then raise exception 'At most 20 proof links per complaint'; end if;
  update public.complaints set proof = v, updated_at = now() where id = p_id returning * into r;
  if not found then raise exception 'Complaint not found'; end if;
  return r;
end $$;
revoke all on function public.set_complaint_proof(bigint, jsonb) from public, anon;
grant execute on function public.set_complaint_proof(bigint, jsonb) to authenticated;
