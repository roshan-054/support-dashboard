-- AiSensy confirmed only when a Shopify tag says "confirmed" (e.g. AiSensy_COD_Confirmed), not when it only says a
-- confirmation was sent, is pending, failed, was refused or "not confirmed". The AiSensy sheet rule is unchanged.
create or replace view public.v_aisensy_confirmed with (security_invoker = true) as
  select order_key
  from public.sheet_rows
  where source ilike '%aisensy%' and order_key is not null and data::text ilike '%confirm%'
  union
  select o.order_key
  from public.orders o
  where exists (select 1 from unnest(o.tags) t
                 where t ilike '%aisensy%' and t ilike '%confirmed%'
                   and t !~* '(not|unconfirm|cancel|fail|pending|reject|sent|declin)');
grant select on public.v_aisensy_confirmed to authenticated, service_role;
