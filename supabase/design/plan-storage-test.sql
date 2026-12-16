begin;
do $$
begin
 if acf_private.plan_period_end('week','2026-12-14')<>'2026-12-20'::date then raise exception 'week end mismatch';end if;
 if acf_private.plan_period_end('month','2028-02-01')<>'2028-02-29'::date then raise exception 'leap month mismatch';end if;
 if acf_private.plan_period_end('day','2026-12-16')<>'2026-12-16'::date then raise exception 'day end mismatch';end if;
 if not acf_private.plan_is_overdue('day',acf_private.factory_today()-1) or acf_private.plan_is_overdue('day',acf_private.factory_today()) then raise exception 'deadline mismatch';end if;
 if has_table_privilege('authenticated','public.plan_drafts','SELECT') or has_table_privilege('authenticated','public.plan_versions','INSERT') or has_table_privilege('anon','public.plan_drafts','SELECT') then raise exception 'premature plan access';end if;
end $$;
rollback;
