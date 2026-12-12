-- Customer email from Shopify, so Make calls can find any order by email.
alter table public.orders add column if not exists email text;
create index if not exists orders_email_idx on public.orders (lower(email));
create index if not exists orders_name_idx on public.orders (order_name);
