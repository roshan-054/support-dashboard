-- Complaints: support records a customer complaint against an order. The order's details are copied in when the
-- complaint is added (name, phone, address, payment, products, warehouse status), so the record stays complete.

-- Shopify line items with quantity and product title (filled when an order is opened or a complaint is added).
alter table public.orders add column if not exists items jsonb;

create table if not exists public.complaints (
  id             bigint generated always as identity primary key,
  order_key      text not null,
  order_name     text,
  order_date     date,
  payment_type   text,
  total          numeric(12,2),
  customer_name  text,
  phone          text,
  email          text,
  address        text,
  city           text,
  state          text,
  pincode        text,
  items          jsonb,        -- [{ sku, title, qty }]
  skus           text[],
  wh_processed   boolean,
  wh_status      text,
  logistic_partner text,
  processed_date date,
  cs_action      text,
  category       text not null,
  details        text,
  status         text not null default 'open' check (status in ('open', 'resolved')),
  resolution     text,
  created_by     uuid default auth.uid(),
  created_by_name text,
  created_at     timestamptz not null default now(),
  resolved_at    timestamptz,
  resolved_by_name text,
  updated_at     timestamptz not null default now()
);
create index if not exists complaints_status_idx on public.complaints (status, created_at desc);
create index if not exists complaints_order_idx on public.complaints (order_key);

alter table public.complaints enable row level security;
drop policy if exists "staff read" on public.complaints;
create policy "staff read" on public.complaints for select to authenticated using ((select public.is_staff()));
revoke all on public.complaints from anon;
grant select on public.complaints to authenticated;
grant all on public.complaints to service_role;

create or replace function public.staff_name() returns text
language sql stable security definer set search_path = public as $$
  select coalesce(nullif(btrim(name), ''), email) from public.staff where user_id = auth.uid()
$$;

create or replace function public.add_complaint(p_order_key text, p_category text, p_details text)
returns public.complaints language plpgsql security definer set search_path = public as $$
declare r public.complaints; o public.orders; s record;
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  if coalesce(btrim(p_category), '') = '' then raise exception 'Choose a complaint type'; end if;
  select * into o from public.orders where order_key = btrim(p_order_key);
  if not found then raise exception 'Order % not found', p_order_key; end if;
  select * into s from public.v_order_status where order_key = o.order_key;
  insert into public.complaints (order_key, order_name, order_date, payment_type, total, customer_name, phone, email, address,
                                 city, state, pincode, items, skus, wh_processed, wh_status, logistic_partner, processed_date,
                                 cs_action, category, details, created_by_name)
  values (o.order_key, o.order_name, o.order_date, o.payment_type, o.total, o.customer_name, o.phone, o.email, o.address,
          o.city, o.state, o.pincode, o.items, o.skus, coalesce(s.wh_processed, false), s.wh_status, s.logistic_partner,
          s.processed_date, s.cs_action, btrim(p_category), nullif(btrim(coalesce(p_details, '')), ''), public.staff_name())
  returning * into r;
  return r;
end $$;
revoke all on function public.add_complaint(text, text, text) from public, anon;
grant execute on function public.add_complaint(text, text, text) to authenticated;

create or replace function public.set_complaint_status(p_id bigint, p_status text, p_resolution text)
returns public.complaints language plpgsql security definer set search_path = public as $$
declare r public.complaints;
begin
  if not public.is_staff() then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_status not in ('open', 'resolved') then raise exception 'Unknown status'; end if;
  update public.complaints set
    status = p_status,
    resolution = case when p_status = 'resolved' then nullif(btrim(coalesce(p_resolution, '')), '') else resolution end,
    resolved_at = case when p_status = 'resolved' then now() else null end,
    resolved_by_name = case when p_status = 'resolved' then public.staff_name() else null end,
    updated_at = now()
  where id = p_id
  returning * into r;
  if not found then raise exception 'Complaint not found'; end if;
  return r;
end $$;
revoke all on function public.set_complaint_status(bigint, text, text) from public, anon;
grant execute on function public.set_complaint_status(bigint, text, text) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.complaints;
    exception when duplicate_object then null;
    end;
  end if;
end $$;
