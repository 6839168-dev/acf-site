-- Business deletion shares the existing report-management grant. Employee retirement is a leader-only extra grant.
-- No data resets; retain all current grants, do not automatically grant deletion to publishers.
begin;

create or replace function acf_private.operation_allowed(capability text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select coalesce((select p.active and acf_private.owner_session_current() and (
 acf_private.fixed_operation(case when exists(select 1 from acf_private.system_owner o where o.user_id=p.id) then 'admin' when p.is_leader then 'leader' else 'employee' end,capability)
 or (capability not in ('can_purge_reports','can_restore_reports','can_clean_test_data',
      'can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status')
     and (capability<>'can_retire_accounts' or p.is_leader)
     and exists(select 1 from acf_private.operation_grants g where g.holder=p.id and g.permission=capability)))
 from public.profiles p where p.id=auth.uid()),false)
$function$;

create or replace function acf_private.operation_grant_group_capabilities(grant_group text)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select case grant_group
  when 'team_view_export' then array['can_view_team_reports','can_export_reports','can_read_logs']
  when 'report_review' then array['can_approve_reports','can_assign_tasks']
  when 'publish' then array['can_publish_arrangements','can_publish_notices']
  when 'employee_account' then array['can_rename_accounts','can_rename_employees','can_reset_passwords']
  when 'employee_status' then array['can_set_employee_status']
  when 'create_employee' then array['can_create_employees']
  when 'catalog' then array['can_edit_catalog']
  when 'deadline' then array['can_set_deadline']
  when 'report_delete_restore' then array['can_manage_reports']
  when 'employee_delete' then array['can_retire_accounts']
 end
$function$;

create or replace function acf_private.operation_grant_group_is_identity(grant_group text)
returns boolean language sql immutable set search_path='' as $$
 select grant_group in ('employee_account','employee_status','employee_delete')
$$;

create or replace function public.set_operation_grant(recipient uuid, capability text, enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles;
 changed integer;
begin
 if not acf_private.allowed('admin') or recipient is null or recipient=auth.uid() or enabled is null then
 raise exception '无权修改授权'; end if;
 select * into target from public.profiles where id=recipient for update;
 if not found or target.is_admin or (enabled and not target.active) or exists(select 1 from acf_private.system_owner where user_id=recipient) then
 raise exception '不能修改该账号授权'; end if;
 if enabled and capability not in (
  'can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks',
  'can_manage_reports','can_read_logs','can_retire_accounts',
  'can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status',
  'can_create_employees','can_set_deadline','can_edit_catalog',
  'can_publish_arrangements','can_publish_notices') then
 raise exception '不能修改该账号授权'; end if;
 -- Identity management is fixed to leaders and the administrator; an extra
 -- grant must not give an ordinary employee account/identity powers.
 if enabled and not target.is_leader and capability in
  ('can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status','can_retire_accounts') then
 raise exception '不能修改该账号授权'; end if;
 if enabled then
 insert into acf_private.operation_grants(holder,permission,granted_by)
 values(recipient,capability,auth.uid()) on conflict(holder,permission) do nothing;
 else
 delete from acf_private.operation_grants where holder=recipient and permission=capability;
 end if;
 get diagnostics changed = row_count;
 if changed > 0 then
 insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 values(auth.uid(),recipient,capability,enabled);
 end if;
end $$;

create or replace function public.retirable_accounts() returns table(employee_id uuid,display_name text)
language sql stable security definer set search_path='' as $$
 select p.id,p.display_name from public.profiles p where p.id<>auth.uid() and p.retired_at is null and not p.active and not p.is_admin
 and (not p.is_leader or public.is_system_owner()) and acf_private.report_access('can_retire_accounts',p.id)
$$;

create or replace function public.permanently_remove_employee(employee uuid, expected jsonb, confirmation text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare target public.profiles; preview jsonb;
begin
 if not acf_private.allowed('admin') then raise exception '无权完全删除该员工'; end if;
 lock table public.profiles, public.report_versions, public.work_drafts,
 public.report_requests, public.report_tasks, public.report_recycle_bin,
 public.user_preferences, public.report_task_history, public.report_management_logs, acf_private.employee_identity_log, acf_private.operation_grants,
 public.plan_drafts,public.plan_versions,public.plan_requests,acf_private.plan_tasks,acf_private.plan_review_dismissals,public.plan_recycle_bin,public.publication_drafts in share row exclusive mode;
 select * into target from public.profiles where id=employee for update;
 if not found or target.retired_at is null then raise exception '员工不在回收站'; end if;
 preview:=public.employee_removal_check(employee,expected);
 if confirmation is distinct from '永久删除' then
 if target.retired_at is not null then
  if not exists(select 1 from acf_private.retired_account_confirmation c where c.employee_id=employee and c.account_digest=sha256(convert_to(confirmation,'UTF8'))) then raise exception '确认账号不匹配'; end if;
 elsif not exists(select 1 from auth.users u where u.id=employee
 and nullif(u.raw_app_meta_data->>'acf_account','')=confirmation)
 then raise exception '确认账号不匹配'; end if;
 end if;
 -- Other employees retain their historical actor UUIDs and business records.
 update public.report_recycle_bin set deleted_by_name='已删除员工' where deleted_by=employee and user_id<>employee;
 update public.plan_recycle_bin set deleted_by_name='已删除员工' where deleted_by=employee and user_id<>employee;
 update public.report_management_logs set actor_name='已删除员工' where actor_id=employee;
 update public.report_management_logs set employee_name='已删除员工' where user_id=employee;
 delete from acf_private.draft_save_receipts d where d.employee=permanently_remove_employee.employee;
 delete from public.report_requests where user_id=employee;
 delete from public.report_tasks where user_id=employee;
 delete from public.report_task_history where user_id=employee;
 delete from public.report_recycle_bin where user_id=employee;
 delete from public.work_drafts where user_id=employee;
 delete from public.report_versions where user_id=employee;
 delete from public.user_preferences where user_id=employee;
 -- Own arrangement/notice drafts are personal data and their author
 -- foreign key otherwise blocks the profile delete. Published
 -- arrangements/notices keep their historical publisher UUID.
 delete from public.publication_drafts where author_id=employee;
 -- Grants this employee gave others survive under the acting
 -- administrator instead of blocking the delete or being revoked.
 update acf_private.operation_grants set granted_by=auth.uid()
  where granted_by=employee and holder<>employee;
 with removed as (delete from acf_private.operation_grants where holder=employee returning permission)
 insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 select auth.uid(),employee,permission,false from removed;
 update acf_private.employee_identity_log set old_value=null,new_value=null where employee_id=employee;
 insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
 values(employee,auth.uid(),'employee_purged',null,null);
 insert into acf_private.employee_purge_guard values(employee,txid_current());
 -- Preserve other employees' plan versions and approvals, including actor UUIDs.
 -- Foreign-key task sender references are cleared by ON DELETE SET NULL.
 delete from acf_private.plan_tasks where user_id=employee;
 delete from public.plan_requests where user_id=employee;
 delete from public.plan_drafts where user_id=employee;
 delete from public.plan_versions where user_id=employee;
 delete from acf_private.plan_review_dismissals where reviewer_id=employee;
 delete from public.plan_recycle_bin where user_id=employee;
 delete from public.profiles where id=employee;
 if not found then raise exception '员工档案状态已变化'; end if;
 delete from acf_private.employee_purge_guard g where g.employee_id=employee;
 delete from acf_private.retired_account_confirmation c where c.employee_id=employee;
 delete from auth.users where id=employee;
 if not found and target.retired_at is null then raise exception '登录账号状态已变化'; end if;
end $function$;

create or replace function public.revoke_publication(publication_id uuid, expected_token uuid)
returns void language plpgsql security definer set search_path='' as $$
declare pub public.publications%rowtype; current_recipients uuid[]; cur public.publication_versions%rowtype;
begin
 perform acf_private.check_generation();
 select * into pub from public.publications where id=publication_id for update;
 if not found or pub.status<>'published' or not acf_private.operation_allowed('can_manage_reports') then
  raise exception '无权删除业务记录';
 end if;
 if pub.change_token<>expected_token then raise exception '内容已变化，请刷新后重试'; end if;
 select coalesce(array_agg(r.recipient_id order by r.recipient_id),'{}') into current_recipients
 from public.publication_recipients r
 where r.publication_id=pub.id and r.removed_at is null;
 select * into cur from public.publication_versions v
 where v.publication_id=pub.id and v.version=pub.current_version;
 update public.publications set status='revoked',revoked_by=auth.uid(),revoked_at=now(),
  change_token=gen_random_uuid()
 where id=pub.id;
 insert into acf_private.publication_audit(publication_id,kind,action,version,original_publisher,actor,recipients)
 values(pub.id,pub.kind,'revoke',pub.current_version,pub.original_publisher,auth.uid(),current_recipients);
 perform acf_private.log_daily_operation(
  case when pub.kind='arrangement' then 'arrangement_withdraw' else 'notice_withdraw' end,
  null,cur.period_start,cur.title,0,coalesce(cardinality(current_recipients),0));
end $$;

create or replace function public.managed_publications(kind text)
returns table(id uuid,status text,version integer,period_start date,period_end date,title text,
 items jsonb,original_publisher uuid,publisher_name text,published_at timestamptz,
 updated_at timestamptz,change_token uuid,recipients jsonb)
language sql stable security definer set search_path='' as $$
 select pub.id,pub.status,pub.current_version,v.period_start,v.period_end,v.title,v.items,
  pub.original_publisher,coalesce(pp.display_name,''),pub.published_at,v.recorded_at,pub.change_token,
  case when acf_private.can_publish(managed_publications.kind) then coalesce((select jsonb_agg(jsonb_build_object(
     'employee_id',r.recipient_id,'display_name',coalesce(rp.display_name,''),
     'role',case when rp.id is null then 'employee' else acf_private.publication_role(rp) end,
     'active',coalesce(rp.active and rp.retired_at is null,false),
     'read_at',rd.read_at) order by coalesce(rp.display_name,''),r.recipient_id)
   from public.publication_recipients r
   left join public.profiles rp on rp.id=r.recipient_id
   left join public.publication_reads rd
     on rd.publication_id=pub.id and rd.recipient_id=r.recipient_id and rd.version=pub.current_version
   where r.publication_id=pub.id and r.removed_at is null),'[]'::jsonb) else '[]'::jsonb end
 from public.publications pub
 join public.publication_versions v
   on v.publication_id=pub.id and v.version=pub.current_version
 left join public.profiles pp on pp.id=pub.original_publisher
 where pub.kind=managed_publications.kind
   and pub.status='published'
   and (acf_private.can_publish(managed_publications.kind) or acf_private.operation_allowed('can_manage_reports'))
 order by (pub.status='published') desc,v.recorded_at desc,pub.id
$$;

create or replace function public.publication_history(publication_id uuid)
returns table(action text,version integer,original_publisher uuid,publisher_name text,
 actor uuid,actor_name text,recipients uuid[],created_at timestamptz)
language sql stable security definer set search_path='' as $$
 select a.action,a.version,a.original_publisher,coalesce(pp.display_name,''),
  a.actor,coalesce(ap.display_name,''),a.recipients,a.created_at
 from acf_private.publication_audit a
 join public.publications pub on pub.id=a.publication_id
 left join public.profiles pp on pp.id=a.original_publisher
 left join public.profiles ap on ap.id=a.actor
 where a.publication_id=publication_history.publication_id
   and acf_private.can_publish(pub.kind)
   and (pub.status='published' or acf_private.allowed('admin'))
 order by a.created_at,a.id
$$;

commit;
