-- Returns / RTO analysis from the returns sheet, added in Settings > Google Sheets > More sheets (any sheet whose
-- name contains "return" or "rto", or that has a "Return Date" column). Each row is a parcel that came back to the warehouse.

-- A date written in any of the sheet's styles: 2026-12-04, 4-Dec-2026, 04-12-2026, 04/12/2026.
create or replace function public.loose_date(s text)
returns date language plpgsql immutable parallel safe as $$
declare t text := btrim(coalesce(s, ''));
begin
  if t = '' then return null; end if;
  if t ~ '^\d{4}-\d{1,2}-\d{1,2}' then return to_date(substr(t, 1, 10), 'YYYY-MM-DD'); end if;
  if t ~* '^\d{1,2}[- /.][a-z]{3,9}\.?[- /.,]+\d{4}$' then return to_date(regexp_replace(t, '[ /.,]+', '-', 'g'), 'DD-Mon-YYYY'); end if;
  if t ~* '^\d{1,2}[- /.][a-z]{3,9}\.?[- /.,]+\d{2}$' then return to_date(regexp_replace(t, '[ /.,]+', '-', 'g'), 'DD-Mon-YY'); end if;
  if t ~ '^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$' then return to_date(regexp_replace(t, '[/.]', '-', 'g'), 'DD-MM-YYYY'); end if;
  return null;
exception when others then
  return null;
end $$;

-- Returned parcels, one row per row of the returns sheet, kept in step with sheet_rows by a trigger so the
-- report does not have to pick the columns out of every row on each load.
create table if not exists public.returns (
  source           text not null,
  row_num          int not null,
  order_key        text,
  order_raw        text,
  return_date      date,
  order_date_sheet date,
  tracking_id      text,
  sku              text,
  product          text,
  qty              int,
  platform         text,
  status           text,
  return_status    text,
  damage           text,
  return_type      text,
  remark           text,
  courier_sheet    text,
  primary key (source, row_num)
);
create index if not exists returns_order_idx on public.returns (order_key);
create index if not exists returns_date_idx on public.returns (return_date);
alter table public.returns enable row level security;
drop policy if exists "staff read" on public.returns;
create policy "staff read" on public.returns for select to authenticated using (public.is_staff());
revoke all on public.returns from anon;
grant select on public.returns to authenticated;
grant all on public.returns to service_role;

create or replace function public.returns_from_sheet_row()
returns trigger language plpgsql security definer set search_path = public as $$
declare d jsonb;
begin
  if tg_op in ('DELETE', 'UPDATE') then
    delete from public.returns where source = old.source and row_num = old.row_num;
  end if;
  if tg_op = 'DELETE' then
    return null;
  end if;
  -- column names without case or spaces: "Return Order Status" -> "returnorderstatus"
  select jsonb_object_agg(lower(regexp_replace(key, '\s+', '', 'g')), nullif(btrim(value), ''))
    into d from jsonb_each_text(new.data);
  d := coalesce(d, '{}'::jsonb);
  -- a returns sheet: its name says so, or it has a "Return Date" column
  if not (new.source ilike '%return%' or new.source ilike '%rto%' or d ? 'returndate' or d ? 'rtodate') then
    return null;
  end if;
  insert into public.returns (source, row_num, order_key, order_raw, return_date, order_date_sheet, tracking_id, sku, product, qty,
                              platform, status, return_status, damage, return_type, remark, courier_sheet)
  values (
    new.source, new.row_num, new.order_key,
    coalesce(d->>'orderid', d->>'orderno', d->>'ordernumber', d->>'order'),
    public.loose_date(coalesce(d->>'returndate', d->>'rtodate', d->>'receiveddate', d->>'date')),
    public.loose_date(d->>'orderdate'),
    coalesce(d->>'trackingid', d->>'awb', d->>'awbno', d->>'trackingno'),
    coalesce(d->>'productsku', d->>'sku'),
    coalesce(d->>'productname', d->>'product'),
    nullif(regexp_replace(coalesce(d->>'orderquantity', d->>'quantity', d->>'qty', ''), '\D', '', 'g'), '')::int,
    d->>'platform',
    coalesce(d->>'status'),
    coalesce(d->>'returnorderstatus', d->>'returnstatus'),
    coalesce(d->>'productdamage', d->>'damage'),
    coalesce(d->>'returntype', d->>'type'),
    coalesce(d->>'remark', d->>'remarks', d->>'customercomment'),
    coalesce(d->>'courier', d->>'logisticpartner', d->>'logisticspartner', d->>'courierpartner')
  );
  return null;
end $$;

drop trigger if exists sheet_rows_returns on public.sheet_rows;
create trigger sheet_rows_returns after insert or update or delete on public.sheet_rows
  for each row execute function public.returns_from_sheet_row();

-- fill it from what is already synced
delete from public.returns;
update public.sheet_rows set row_num = row_num;

-- Each returned parcel with the courier and payment type looked up from the warehouse sheet and Shopify.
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
       and (r.order_date_sheet is null or w.processed_date is null or w.processed_date between r.order_date_sheet - 2 and r.order_date_sheet + 30);
grant select on public.v_returns to authenticated, service_role;

create or replace function public.returns_report(p_from date, p_to date)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare result jsonb;
begin
  if not public.is_staff() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  with
  rr as (select * from v_returns where return_date between p_from and p_to),
  -- orders the warehouse processed in the range, and whether they have come back so far
  wh as (
    select distinct on (order_key) order_key, coalesce(nullif(initcap(btrim(logistic_partner)), ''), 'Unknown') as partner, processed_date
    from wh_orders
    where processed and processed_date between p_from and p_to
    order by order_key, row_num desc
  ),
  cohort as (
    select wh.partner, wh.order_key, exists (select 1 from returns a where a.order_key = wh.order_key
             and (a.order_date_sheet is null or wh.processed_date between a.order_date_sheet - 2 and a.order_date_sheet + 30)) as returned
    from wh
  )
  select jsonb_build_object(
    'source', exists (select 1 from returns),
    'last_return_date', (select max(return_date) from returns where return_date <= current_date),
    'kpis', (select jsonb_build_object(
        'returns', count(*),
        'matched', count(*) filter (where partner <> 'Unknown'),
        'cod', count(*) filter (where payment_type = 'COD'),
        'prepaid', count(*) filter (where payment_type = 'Prepaid'),
        'damaged', count(*) filter (where lower(coalesce(damage, '')) = 'yes' or lower(coalesce(return_status, '')) like '%damage%'),
        'wrong', count(*) filter (where lower(coalesce(return_status, '') || ' ' || coalesce(remark, '')) like '%wrong%'),
        'lost', count(*) filter (where lower(coalesce(return_status, '')) like '%lost%' or lower(coalesce(return_status, '')) like '%not deliver%'),
        'avg_days', round(avg(return_date - order_date) filter (where return_date >= order_date), 1)
      ) from rr),
    'partners', (select coalesce(jsonb_agg(x order by x.processed desc, x.returns_in_range desc), '[]') from (
        select coalesce(c.partner, q.partner) as partner,
               coalesce(c.processed, 0) as processed, coalesce(c.returned, 0) as returned,
               coalesce(q.n, 0) as returns_in_range
        from (select partner, count(*) as processed, count(*) filter (where returned) as returned from cohort group by partner) c
        full join (select partner, count(*) as n from rr group by partner) q on q.partner = c.partner) x),
    'daily', (select coalesce(jsonb_agg(x order by x.date), '[]') from (
        select return_date as date, count(*) as returns,
               count(*) filter (where payment_type = 'COD') as cod,
               count(*) filter (where payment_type = 'Prepaid') as prepaid,
               count(*) filter (where lower(coalesce(return_status, '')) = 'received') as received,
               count(*) filter (where lower(coalesce(return_status, '') || ' ' || coalesce(remark, '')) like '%wrong%') as wrong,
               count(*) filter (where lower(coalesce(damage, '')) = 'yes' or lower(coalesce(return_status, '')) like '%damage%') as damaged,
               count(*) filter (where lower(coalesce(return_status, '')) like '%lost%' or lower(coalesce(return_status, '')) like '%not deliver%') as lost
        from rr group by return_date) x),
    'products', (select coalesce(jsonb_agg(x order by x.returns desc), '[]') from (
        select coalesce(product, sku, 'Unknown') as product, max(sku) as sku, count(*) as returns,
               sum(coalesce(qty, 1)) as units
        from rr group by 1) x),
    'list', (select coalesce(jsonb_agg(x order by x.return_date desc, x.row_num desc), '[]') from (
        select row_num, source, return_date, order_date, coalesce(order_name, order_raw) as order_id, order_key, partner, payment_type,
               processed_date, tracking_id, sku, product, qty, status, return_status, damage, return_type, remark, platform
        from rr) x)
  ) into result;
  return result;
end $$;
revoke all on function public.returns_report(date, date) from public, anon;
grant execute on function public.returns_report(date, date) to authenticated;
