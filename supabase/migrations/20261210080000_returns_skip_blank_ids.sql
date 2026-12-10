-- Returns with a blank order ID are left out of the report (Deepak, Dec 2026).
create or replace view public.v_returns with (security_invoker = true) as
  select r.*,
         o.order_date as order_date_shop, o.payment_type, o.order_name,
         w.logistic_partner, w.processed_date,
         coalesce(nullif(initcap(btrim(r.courier_sheet)), ''), nullif(initcap(btrim(w.logistic_partner)), ''), 'Unknown') as partner,
         coalesce(r.order_date_sheet, o.order_date) as order_date
  from public.returns r
  -- an order number from an old numbering series can repeat: only trust the match when the dates agree
  left join public.orders o on o.order_key = r.order_key
       and (r.order_date_sheet is null or abs(o.order_date - r.order_date_sheet) <= 10)
  left join public.v_wh_latest w on w.order_key = r.order_key
       and (r.order_date_sheet is null or w.processed_date is null or w.processed_date between r.order_date_sheet - 2 and r.order_date_sheet + 30)
  where r.order_key is not null;
grant select on public.v_returns to authenticated, service_role;
