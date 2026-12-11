-- Shipping pincode from Shopify (city and state columns already exist), for "returns by area" on Logistics.
alter table public.orders add column if not exists pincode text;
create index if not exists orders_pincode_idx on public.orders (pincode);
