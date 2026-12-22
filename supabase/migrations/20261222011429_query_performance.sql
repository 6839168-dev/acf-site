-- Resolve the five missing foreign-key indexes and eight auth RLS
-- initplan findings from the ACF database advisor. No data or grants change.
begin;
set local lock_timeout = '5s';

create index if not exists operation_grants_granted_by_idx on acf_private.operation_grants (granted_by);
create index if not exists plan_tasks_completed_request_id_idx on acf_private.plan_tasks (completed_request_id);
create index if not exists plan_tasks_requested_by_idx on acf_private.plan_tasks (requested_by);
create index if not exists report_review_dismissals_request_id_idx on acf_private.report_review_dismissals (request_id);
create index if not exists profiles_login_user_id_idx on public.profiles (login_user_id);

-- Only the row-independent auth.uid() call changes. Keep policy names,
-- types, roles, other predicates, and restrictive account/session policies.
alter policy profile_read on public.profiles
  using (id = (select auth.uid()) or acf_private.allowed('admin'));
alter policy preferences_read on public.user_preferences
  using (user_id = (select auth.uid()) and acf_private.allowed('active'));
alter policy preferences_insert on public.user_preferences
  with check (user_id = (select auth.uid()) and acf_private.allowed('active'));
alter policy preferences_update on public.user_preferences
  using (user_id = (select auth.uid()) and acf_private.allowed('active'))
  with check (user_id = (select auth.uid()) and acf_private.allowed('active'));
alter policy own_drafts on public.work_drafts
  using (user_id = (select auth.uid()) and acf_private.allowed('write'))
  with check (user_id = (select auth.uid()) and acf_private.allowed('write') and work_date <= acf_private.factory_today());
alter policy request_read on public.report_requests
  using (acf_private.allowed('active') and (user_id = (select auth.uid()) or acf_private.can_review(user_id)));
alter policy version_read on public.report_versions
  using (acf_private.allowed('active') and (user_id = (select auth.uid()) or acf_private.report_access('can_view_team_reports',user_id)));
alter policy task_read on public.report_tasks
  using (acf_private.allowed('active') and (user_id = (select auth.uid()) or acf_private.can_review(user_id) or acf_private.report_access('can_assign_tasks',user_id)));

commit;
