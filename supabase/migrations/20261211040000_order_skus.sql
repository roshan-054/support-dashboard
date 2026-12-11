-- Line-item SKUs from Shopify, so the dashboard can name products from the Master_UE sheet.
alter table public.orders add column if not exists skus text[];
