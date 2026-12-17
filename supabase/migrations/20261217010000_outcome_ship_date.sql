-- Customer history: "Delivered" is counted from the day the order was shipped (warehouse processed date), not the
-- order date. An order placed on 6 Dec but packed on 16 Dec is In transit until 26 Dec, not Delivered at once.
-- Without a warehouse date (shipped in Shopify only), the order date is used as before.
create or replace function public.order_outcome(p_key text, p_date date, p_cancelled timestamptz, p_fulfillment text)
returns text language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from public.returns r where r.order_key = p_key) then 'returned'
    when p_cancelled is not null then 'cancelled'
    when coalesce(p_fulfillment, '') ilike '%fulfilled%' and coalesce(p_fulfillment, '') not ilike 'unfulfilled%'
         or exists (select 1 from public.wh_orders w where w.order_key = p_key and w.processed)
      then case when coalesce((select max(w.processed_date) from public.wh_orders w where w.order_key = p_key and w.processed), p_date)
                     <= (now() at time zone 'Asia/Kolkata')::date - 10
                then 'delivered' else 'in_transit' end
    when (select c.action_norm from public.cs_calls c where c.order_key = p_key order by c.row_num desc limit 1) = 'Cancel'
      then 'cancelled'
    else 'not_shipped'
  end;
$$;
revoke all on function public.order_outcome(text, date, timestamptz, text) from public, anon;
