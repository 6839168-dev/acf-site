alter table public.profiles add column can_view_team_reports boolean not null default false;
update public.profiles set can_view_team_reports=true where is_leader;
alter policy version_read on public.report_versions using (
  acf_private.allowed('active') and (user_id=auth.uid() or acf_private.allowed('admin')
  or (acf_private.manages(user_id) and exists (
    select from public.profiles p where p.id=auth.uid() and p.can_view_team_reports)))
);

create function public.manageable_work_reports() returns setof public.work_reports
language sql stable security definer set search_path='' as $$
  select r.* from public.work_reports r where acf_private.can_manage_reports(r.user_id)
$$;

create function public.review_original_items(request_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select v.items from public.report_requests r join public.report_versions v
    on (v.user_id,v.work_date,v.revision)=(r.user_id,r.work_date,r.base_revision)
  where r.id=request_id and r.status='pending' and acf_private.can_review(r.user_id)
$$;
revoke all on function public.manageable_work_reports(),public.review_original_items(uuid) from public,anon;
grant execute on function public.manageable_work_reports(),public.review_original_items(uuid) to authenticated;
