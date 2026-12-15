-- The Shopify sync sends the newest orders again every minute: leave unchanged orders alone too.
drop trigger if exists zz_skip_unchanged on public.orders;
create trigger zz_skip_unchanged before update on public.orders
  for each row execute function public.skip_unchanged_row('synced_at', 'phone10');
