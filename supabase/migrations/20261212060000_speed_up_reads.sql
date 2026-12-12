-- Faster page loads.
-- 1) Row security: wrap is_staff()/is_admin() in a sub-select so Postgres checks them once per query instead of
--    once per row (Supabase's own advice). The pages read tens of thousands of rows, so this was the main cost.
do $$
declare r record; q text; c text;
begin
  for r in select * from pg_policies where schemaname = 'public' loop
    q := r.qual; c := r.with_check;
    if q is not null and q !~* 'select' then
      q := regexp_replace(q, '(public\.)?is_(staff|admin)\(\)', '(select public.is_\2())', 'g');
    end if;
    if c is not null and c !~* 'select' then
      c := regexp_replace(c, '(public\.)?is_(staff|admin)\(\)', '(select public.is_\2())', 'g');
    end if;
    if q is distinct from r.qual then
      execute format('alter policy %I on public.%I using (%s)', r.policyname, r.tablename, q);
    end if;
    if c is distinct from r.with_check then
      execute format('alter policy %I on public.%I with check (%s)', r.policyname, r.tablename, c);
    end if;
  end loop;
end $$;

-- 2) The report functions read whole date ranges; Postgres' JIT compiler spent most of their time compiling
--    (about 0.9 s of 1 s for dashboard_extra in a local test). Turn it off for them.
do $$
declare f text;
begin
  foreach f in array array['dashboard(date,date)', 'dashboard_extra(date,date)', 'drill(date,date)',
                           'returns_report(date,date)', 'customer_history(text[])', 'customer_orders(text)'] loop
    if to_regprocedure('public.' || f) is not null then
      execute format('alter function public.%s set jit = off', f);
    end if;
  end loop;
end $$;
