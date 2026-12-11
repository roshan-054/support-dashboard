-- AiSensy confirmations also come from Shopify order tags (e.g. "AiSensy_COD_Confirmed"), which the Shopify
-- sync already stores in orders.tags. An order counts as confirmed if either source says so.
create or replace view public.v_aisensy_confirmed with (security_invoker = true) as
  select order_key
  from public.sheet_rows
  where source ilike '%aisensy%' and order_key is not null and data::text ilike '%confirm%'
  union
  select o.order_key
  from public.orders o
  where exists (select 1 from unnest(o.tags) t where t ilike '%aisensy%' and t ilike '%confirm%');
grant select on public.v_aisensy_confirmed to authenticated, service_role;
