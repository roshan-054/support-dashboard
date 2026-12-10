-- Extra Google Sheet tabs added from Settings > Google Sheets.
-- Every row is kept as JSON (header -> cell text), so any sheet can be added without a schema change.
create table if not exists public.sheet_rows (
  source     text not null,              -- the name given in Settings, e.g. "aisensy"
  row_num    integer not null,           -- row number in the sheet
  data       jsonb not null,             -- {"Header": "value", ...}
  order_key  text,                       -- digits of an "Order ID" column when the tab has one, for joins
  sync_id    text,
  synced_at  timestamptz not null default now(),
  primary key (source, row_num)
);
create index if not exists sheet_rows_order_key on public.sheet_rows (order_key) where order_key is not null;

alter table public.sheet_rows enable row level security;
drop policy if exists "staff read" on public.sheet_rows;
create policy "staff read" on public.sheet_rows for select to authenticated using (public.is_staff());
grant select on public.sheet_rows to authenticated;
grant all on public.sheet_rows to service_role;
