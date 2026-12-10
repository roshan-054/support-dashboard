-- 1) AiSensy confirmations: rows of an extra sheet whose name contains "aisensy" (Settings > Google Sheets >
--    More sheets) and whose row mentions "confirm". One row per order.
create or replace view public.v_aisensy_confirmed with (security_invoker = true) as
  select distinct order_key
  from public.sheet_rows
  where source ilike '%aisensy%' and order_key is not null and data::text ilike '%confirm%';
grant select on public.v_aisensy_confirmed to authenticated, service_role;

-- 2) Extra numbers for the dashboard (kept apart from dashboard() so each can change on its own).
create or replace function public.dashboard_extra(p_from date, p_to date)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare result jsonb;
begin
  if not public.is_staff() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  with
  o as (
    select s.order_key, s.order_date, s.payment_type,
           (a.order_key is not null) as aisensy,
           exists (select 1 from cs_calls c where c.order_key = s.order_key) as called
    from v_order_status s
    left join v_aisensy_confirmed a on a.order_key = s.order_key
    where s.order_date between p_from and p_to
  )
  select jsonb_build_object(
    'aisensy_source', exists (select 1 from sheet_rows where source ilike '%aisensy%'),
    'calls_by_order_date', (select coalesce(jsonb_agg(x order by x.date), '[]') from (
        select order_date as date,
               count(*) as orders,
               count(*) filter (where payment_type = 'COD') as cod,
               count(*) filter (where payment_type = 'COD' and aisensy) as aisensy,
               count(*) filter (where payment_type = 'COD' and not aisensy) as need_call,
               count(*) filter (where payment_type = 'COD' and not aisensy and called) as called,
               count(*) filter (where payment_type = 'COD' and not aisensy and not called) as remaining
        from o group by order_date) x)
  ) into result;
  return result;
end $$;
revoke all on function public.dashboard_extra(date, date) from public, anon;
grant execute on function public.dashboard_extra(date, date) to authenticated;

-- 3) The rows behind every count, for "click a number to see the orders".
create or replace function public.drill(p_from date, p_to date)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare result jsonb;
begin
  if not public.is_staff() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select jsonb_build_object(
    -- every order with an order date in the range, with its latest call and warehouse row
    'orders', (select coalesce(jsonb_agg(x order by x.order_date, x.order_key), '[]') from (
        select s.order_date, s.order_key, s.order_name, s.payment_type, s.cs_action, s.call_attempt, s.call_done_by,
               s.calling_date, s.customer_response, c.remarks as cs_remark, s.wh_processed, s.wh_status,
               s.logistic_partner, s.processed_date, s.wh_remark,
               (a.order_key is not null) as aisensy,
               (select count(*) from cs_calls cc where cc.order_key = s.order_key) as calls
        from v_order_status s
        left join v_call_latest c on c.order_key = s.order_key
        left join v_aisensy_confirmed a on a.order_key = s.order_key
        where s.order_date between p_from and p_to) x),
    -- every call with a calling date in the range
    'calls', (select coalesce(jsonb_agg(x order by x.calling_date, x.row_num), '[]') from (
        select c.row_num, c.calling_date, c.order_key, coalesce(o.order_name, c.order_raw) as order_name,
               o.order_date, o.payment_type, coalesce(nullif(btrim(c.reason), ''), '(blank)') as reason,
               coalesce(c.action_norm, '(blank)') as action, c.call_attempt, c.call_done_by, c.customer_response,
               c.remarks as cs_remark, w.remark as wh_remark
        from cs_calls c
        left join orders o on o.order_key = c.order_key
        left join v_wh_latest w on w.order_key = c.order_key
        where c.calling_date between p_from and p_to) x)
  ) into result;
  return result;
end $$;
revoke all on function public.drill(date, date) from public, anon;
grant execute on function public.drill(date, date) to authenticated;
