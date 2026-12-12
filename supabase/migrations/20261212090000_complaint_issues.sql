-- Complaints get a product and an issue (e.g. Janeu / Length), so the dashboard can count complaints by common issue.
-- They are also copied into the "Complaint Sheet " tab of the call sheet: sheet_dirty marks rows the sheet still needs.

alter table public.complaints add column if not exists product text;
alter table public.complaints add column if not exists issue text;
alter table public.complaints add column if not exists sheet_row integer;
alter table public.complaints add column if not exists sheet_dirty boolean not null default true;
alter table public.complaints add column if not exists sheet_at timestamptz;
alter table public.complaints add column if not exists sheet_error text;
create index if not exists complaints_sheet_idx on public.complaints (id) where sheet_dirty;
create index if not exists complaints_issue_idx on public.complaints (product, issue);

-- Any change other than the sheet bookkeeping itself means the sheet row needs rewriting.
create or replace function public.complaints_mark_dirty() returns trigger language plpgsql as $$
begin
  if new.sheet_dirty is not distinct from old.sheet_dirty
     and new.sheet_row is not distinct from old.sheet_row
     and new.sheet_at is not distinct from old.sheet_at then
    new.sheet_dirty := true;
  end if;
  return new;
end $$;
drop trigger if exists complaints_mark_dirty on public.complaints;
create trigger complaints_mark_dirty before update on public.complaints
  for each row execute function public.complaints_mark_dirty();

-- Same spelling for the same issue: "length", "Length " and "LENGTH" all count as one.
create or replace function public.tidy_label(p text) returns text language sql immutable as $$
  select nullif(regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g'), '')
$$;

-- The spelling already used for this product, if any ("janeu" -> "Janeu").
create or replace function public.complaint_product(p text) returns text language sql stable security definer set search_path = public as $$
  select coalesce((select c.product from public.complaints c where lower(c.product) = lower(public.tidy_label(p)) order by c.id limit 1),
                  public.tidy_label(p))
$$;
revoke all on function public.complaint_product(text) from public, anon;

drop function if exists public.add_complaint(text, text, text);
create or replace function public.add_complaint(p_order_key text, p_category text, p_details text,
                                                p_product text default null, p_issue text default null)
returns public.complaints language plpgsql security definer set search_path = public as $$
declare r public.complaints; o public.orders; s record; v_issue text; v_product text;
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  if coalesce(btrim(p_category), '') = '' then raise exception 'Choose a complaint type'; end if;
  select * into o from public.orders where order_key = btrim(p_order_key);
  if not found then raise exception 'Order % not found', p_order_key; end if;
  select * into s from public.v_order_status where order_key = o.order_key;
  v_product := public.complaint_product(p_product);
  v_issue := public.tidy_label(p_issue);
  -- reuse the spelling already used for this product's issue
  if v_issue is not null then
    select c.issue into v_issue from public.complaints c
     where lower(c.issue) = lower(v_issue) and lower(coalesce(c.product, '')) = lower(coalesce(v_product, ''))
     order by c.id limit 1;
    if v_issue is null then v_issue := public.tidy_label(p_issue); end if;
  end if;
  insert into public.complaints (order_key, order_name, order_date, payment_type, total, customer_name, phone, email, address,
                                 city, state, pincode, items, skus, wh_processed, wh_status, logistic_partner, processed_date,
                                 cs_action, category, details, product, issue, created_by_name)
  values (o.order_key, o.order_name, o.order_date, o.payment_type, o.total, o.customer_name, o.phone, o.email, o.address,
          o.city, o.state, o.pincode, o.items, o.skus, coalesce(s.wh_processed, false), s.wh_status, s.logistic_partner,
          s.processed_date, s.cs_action, btrim(p_category), nullif(btrim(coalesce(p_details, '')), ''), v_product, v_issue,
          public.staff_name())
  returning * into r;
  return r;
end $$;
revoke all on function public.add_complaint(text, text, text, text, text) from public, anon;
grant execute on function public.add_complaint(text, text, text, text, text) to authenticated;

-- Set or change the product and issue of a complaint (e.g. one added before these fields existed).
create or replace function public.set_complaint_issue(p_id bigint, p_product text, p_issue text)
returns public.complaints language plpgsql security definer set search_path = public as $$
declare r public.complaints; v_product text := public.complaint_product(p_product); v_issue text := public.tidy_label(p_issue); v_same text;
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  if v_issue is not null then
    select c.issue into v_same from public.complaints c
     where lower(c.issue) = lower(v_issue) and lower(coalesce(c.product, '')) = lower(coalesce(v_product, '')) and c.id <> p_id
     order by c.id limit 1;
    v_issue := coalesce(v_same, v_issue);
  end if;
  update public.complaints set product = v_product, issue = v_issue, updated_at = now() where id = p_id returning * into r;
  if not found then raise exception 'Complaint not found'; end if;
  return r;
end $$;
revoke all on function public.set_complaint_issue(bigint, text, text) from public, anon;
grant execute on function public.set_complaint_issue(bigint, text, text) to authenticated;
