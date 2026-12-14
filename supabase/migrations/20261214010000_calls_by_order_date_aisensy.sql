-- "Calls by order date": COD orders confirmed on AiSensy (and not called) no longer count as "not called yet";
-- they get their own cod_aisensy figure. Keeps set jit = off (PR 70).
create or replace function public.dashboard_extra(p_from date, p_to date)
returns jsonb language plpgsql stable security invoker set search_path = public set jit = off as $$
declare result jsonb;
begin
  if not public.is_staff() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  with
  o as (
    select s.order_key, s.order_date, s.payment_type, s.cs_action,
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
               count(*) filter (where payment_type = 'Prepaid') as prepaid,
               count(*) filter (where payment_type = 'COD') as cod,
               count(*) filter (where payment_type = 'COD' and called) as cod_called,
               -- AiSensy confirmed orders need no call: they are not "not called yet"
               count(*) filter (where payment_type = 'COD' and not called and not aisensy) as cod_not_called,
               count(*) filter (where payment_type = 'COD' and not called and aisensy) as cod_aisensy,
               count(*) filter (where payment_type = 'COD' and called and cs_action = 'Processed') as cod_confirmed,
               count(*) filter (where payment_type = 'COD' and called and cs_action = 'Cancel') as cod_cancelled,
               count(*) filter (where payment_type = 'COD' and called and cs_action = 'Under Review') as cod_review,
               count(*) filter (where payment_type = 'COD' and called and coalesce(cs_action, '') not in ('Processed', 'Cancel', 'Under Review')) as cod_other,
               count(*) filter (where payment_type = 'Prepaid' and called) as prepaid_called,
               -- kept for older dashboards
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
