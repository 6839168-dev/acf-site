create or replace function public.employee_recycle_entries()
returns table(employee_id uuid, display_name text, login_account text, deleted_at timestamptz, deleted_by_name text, can_restore boolean)
language sql stable security definer set search_path='' as $$
 select p.id,p.display_name,coalesce(u.raw_app_meta_data->>'acf_account',u.email)::text,p.retired_at,actor.display_name,(u.id is not null)
 from public.profiles p
 left join auth.users u on u.id=p.id
 left join lateral (select l.actor_id from acf_private.employee_identity_log l where l.employee_id=p.id and l.field='account_retired' order by l.changed_at desc,l.id desc limit 1) audit on true
 left join public.profiles actor on actor.id=audit.actor_id
 where auth.uid() is not null and acf_private.allowed('admin') and p.retired_at is not null
 order by p.retired_at desc,p.id
$$;
revoke all on function public.employee_recycle_entries() from public,anon,authenticated;
grant execute on function public.employee_recycle_entries() to authenticated;

create or replace function public.recycle_category_counts()
returns jsonb language sql stable security definer set search_path='' as $$
 select case when auth.uid() is not null and acf_private.allowed('admin') then jsonb_build_object(
 'reports',(select count(*) from public.report_recycle_bin),
 'plans',(select count(*) from public.plan_recycle_bin),
 'arrangements',(select count(*) from public.publications where kind='arrangement' and status='revoked'),
 'notices',(select count(*) from public.publications where kind='notice' and status='revoked'),
 'employees',(select count(*) from public.profiles where retired_at is not null)
 ) else null end
$$;
revoke all on function public.recycle_category_counts() from public,anon,authenticated;
grant execute on function public.recycle_category_counts() to authenticated;
