-- Customer history: an order that support marked Cancel (latest call in the call sheet) and that never shipped
-- counts as Cancelled, like a Shopify cancellation. A cancelled order that shipped anyway keeps its shipped status.
create or replace function public.order_outcome(p_key text, p_date date, p_cancelled timestamptz, p_fulfillment text)
returns text language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from public.returns r where r.order_key = p_key) then 'returned'
    when p_cancelled is not null then 'cancelled'
    when coalesce(p_fulfillment, '') ilike '%fulfilled%' and coalesce(p_fulfillment, '') not ilike 'unfulfilled%'
         or exists (select 1 from public.wh_orders w where w.order_key = p_key and w.processed)
      then case when p_date <= (now() at time zone 'Asia/Kolkata')::date - 10 then 'delivered' else 'in_transit' end
    when (select c.action_norm from public.cs_calls c where c.order_key = p_key order by c.row_num desc limit 1) = 'Cancel'
      then 'cancelled'
    else 'not_shipped'
  end;
$$;
revoke all on function public.order_outcome(text, date, timestamptz, text) from public, anon;
