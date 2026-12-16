begin;
do $$
begin
 if not acf_private.plan_is_overdue(acf_private.factory_today()-1) or acf_private.plan_is_overdue(acf_private.factory_today()) then raise exception 'deadline mismatch';end if;
 if has_table_privilege('authenticated','public.plan_drafts','SELECT') or has_table_privilege('authenticated','public.plan_versions','INSERT') or has_table_privilege('anon','public.plan_drafts','SELECT') then raise exception 'premature plan access';end if;
end $$;
rollback;
