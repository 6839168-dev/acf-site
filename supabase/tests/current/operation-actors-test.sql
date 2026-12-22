begin;
create temporary table actors(admin uuid,leader uuid,staff uuid,subject uuid);
insert into actors select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid();
insert into auth.users(id,email)
 select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid'
 from actors cross join lateral unnest(array[admin,leader,staff,subject]) id;
insert into public.profiles(id,display_name,is_admin,is_leader,active)
 select id,'QA-'||id::text,id=admin,id=leader,true
 from actors cross join lateral unnest(array[admin,leader,staff,subject]) id;
do $$
declare t actors;
begin
 select * into t from actors;
 perform set_config('request.jwt.claim.sub',t.staff::text,true);
 if not acf_private.operation_allowed('can_write') then raise exception 'staff write missing'; end if;
 if acf_private.operation_report_access('can_view_team_reports',t.subject) then raise exception 'staff view leaked'; end if;
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 if not acf_private.operation_report_access('can_view_team_reports',t.subject) then raise exception 'leader requires team'; end if;
 if acf_private.operation_can_review(t.leader) then raise exception 'self review allowed'; end if;
 if not acf_private.operation_can_review(t.subject) then raise exception 'leader review missing'; end if;
 if acf_private.operation_identity_access('can_rename_accounts',t.admin) then raise exception 'leader can rename admin'; end if;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 if not acf_private.operation_can_review(t.admin) then raise exception 'admin self review missing'; end if;
 if not acf_private.operation_can_review(t.leader) then raise exception 'admin leader review missing'; end if;
 perform public.set_operation_grant(t.subject,'can_approve_reports',true);
 perform set_config('request.jwt.claim.sub',t.subject::text,true);
 if acf_private.operation_can_review(t.subject) then raise exception 'delegated self review allowed'; end if;
 if not acf_private.operation_can_review(t.admin) then raise exception 'delegated admin review missing'; end if;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 perform public.set_operation_grant(t.subject,'can_approve_reports',false);
 perform public.set_operation_grant(t.staff,'can_view_team_reports',true);
 begin
  perform public.set_operation_grant(t.staff,'can_rename_accounts',true);
  raise exception 'employee identity grant accepted';
 exception when others then
  if sqlerrm <> '不能修改该账号授权' then raise; end if;
 end;
 perform set_config('request.jwt.claim.sub',t.staff::text,true);
 if not acf_private.operation_report_access('can_view_team_reports',t.subject) then raise exception 'grant missing'; end if;
 if acf_private.operation_identity_access('can_rename_accounts',t.subject) then raise exception 'staff identity access leaked'; end if;
 if acf_private.operation_allowed('can_export_reports') then raise exception 'export grant leaked'; end if;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 perform public.set_operation_grant(t.staff,'can_view_team_reports',false);
 perform set_config('request.jwt.claim.sub',t.staff::text,true);
 if acf_private.operation_allowed('can_view_team_reports') then raise exception 'revocation failed'; end if;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 perform public.set_operation_grant(t.staff,'can_view_team_reports',true);
 perform public.set_operation_grant(t.staff,'can_view_team_reports',true);
 update public.profiles set active=false where id=t.staff;
 perform set_config('request.jwt.claim.sub',t.staff::text,true);
 if acf_private.operation_allowed('can_write') or acf_private.operation_allowed('can_view_team_reports') then raise exception 'inactive access leaked'; end if;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 update public.profiles set active=true where id=t.staff;
 perform set_config('request.jwt.claim.sub',t.staff::text,true);
 if not acf_private.operation_allowed('can_write') or not acf_private.operation_allowed('can_view_team_reports') then raise exception 'reactivation rights missing'; end if;
 begin
   perform public.set_operation_grant(t.subject,'can_export_reports',true);
   raise exception 'ordinary employee granted permissions';
 exception when others then
   if sqlerrm <> '无权修改授权' then raise; end if;
 end;
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 begin
   perform public.set_operation_grant(t.subject,'can_export_reports',true);
   raise exception 'leader granted permissions';
 exception when others then
   if sqlerrm <> '无权修改授权' then raise; end if;
 end;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 update public.profiles set is_leader=true where id=t.staff;
 if exists(select 1 from acf_private.operation_grants where holder=t.staff) then raise exception 'role change retained grants'; end if;
 if (select count(*) from acf_private.operation_grant_audit where recipient=t.staff and permission='can_view_team_reports')<>4 then raise exception 'incorrect grant audit count'; end if;
 if not acf_private.fixed_operation('admin','can_future_feature') then raise exception 'admin future capability missing'; end if;
 if acf_private.fixed_operation('admin',null) or acf_private.fixed_operation('admin','') then raise exception 'empty admin capability accepted'; end if;
 if acf_private.fixed_operation('leader','can_future_feature') or acf_private.fixed_operation('employee','can_future_feature') then raise exception 'future capability leaked'; end if;
end $$;
-- Exercise actual API database role, not only privileged test helpers.
grant select on actors to authenticated;
set local role authenticated;
do $$
declare t actors;
begin
 select * into t from actors;
 perform set_config('request.jwt.claim.sub',t.subject::text,true);
 if exists(select 1 from public.profiles where id=t.leader) then raise exception 'ordinary employee can read leader profile'; end if;
 if not exists(select 1 from public.profiles where id=t.subject) then raise exception 'own profile unavailable'; end if;
 if exists(select 1 from public.my_report_capabilities() as c(capability) where capability='can_view_team_reports') then raise exception 'staff team capability leaked'; end if;
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 if not exists(select 1 from public.profiles where id=t.subject) then raise exception 'leader profile visibility missing'; end if;
 if not exists(select 1 from public.my_report_capabilities() as c(capability) where capability='can_view_team_reports') then raise exception 'leader team capability missing'; end if;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 if not exists(select 1 from public.profiles where id=t.subject) then raise exception 'admin profile visibility missing'; end if;
end $$;
reset role;
-- Test the replacement employee provisioning trigger after legacy columns are removed.
do $$
declare t actors; created uuid:=gen_random_uuid();
begin
 select * into t from actors;
 insert into auth.users(id,email,raw_app_meta_data)
 values(created,encode(sha256(created::text::bytea),'hex')||'@login.acf.invalid',
 jsonb_build_object('acf_provision',jsonb_build_object('actor',t.admin,'name','QA-'||created::text)));
 if not exists(select 1 from public.profiles where id=created) then raise exception 'employee provisioning missing'; end if;
 -- Display names are unique system-wide: trimmed, case-insensitive, and a
 -- disabled or retired account keeps its name.
 declare dup uuid:=gen_random_uuid();
 begin
  insert into auth.users(id,email,raw_app_meta_data)
  values(dup,encode(sha256(dup::text::bytea),'hex')||'@login.acf.invalid',
  jsonb_build_object('acf_provision',jsonb_build_object('actor',t.admin,'name',' qa-'||created::text||' ')));
  raise exception 'duplicate display name accepted at creation';
 exception when others then
  if sqlerrm <> '姓名已被使用，请添加数字或其他文字区分' then raise; end if;
 end;
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 begin
  perform public.rename_managed_employee(created,'QA-'||t.subject::text);
  raise exception 'duplicate display name accepted at rename';
 exception when others then
  if sqlerrm <> '姓名已被使用，请添加数字或其他文字区分' then raise; end if;
 end;
 perform public.rename_managed_employee(created,'QA renamed-'||created::text);
 if not exists(select 1 from public.profiles where id=created and display_name='QA renamed-'||created::text) then raise exception 'leader rename failed'; end if;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 perform set_config('request.jwt.claim.sub',created::text,true);
 if not acf_private.operation_allowed('can_write') then raise exception 'new employee fixed write missing'; end if;
 if acf_private.operation_allowed('can_view_team_reports') then raise exception 'new employee unexpected team access'; end if;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 perform public.set_operation_grant(created,'can_view_team_reports',true);
 insert into public.report_versions(user_id,work_date,revision,items,recorded_by,effective_submitted_at)
 values(created,acf_private.factory_today(),1,'[{"shift":"日班","area":"","line":"","job":"维护","hours":2,"status":"完成","note":""}]',created,now());
 if (public.employee_removal_preview(created)->>'reports')::integer <> 1 then raise exception 'removal preview report count incorrect'; end if;
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 begin
  perform public.employee_removal_preview(created);
  raise exception 'leader accessed removal preview';
 exception when others then
  if sqlerrm <> '无权完全删除该员工' then raise; end if;
 end;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 begin
  perform public.employee_removal_preview(t.admin);
  raise exception 'admin self removal preview allowed';
 exception when others then
  if sqlerrm <> '无权完全删除该员工' then raise; end if;
 end;
 declare
 preview jsonb:=public.employee_removal_preview(created);
begin
 perform public.employee_removal_check(created,preview);
 update public.profiles set display_name='QA changed-'||created::text where id=created;
 begin
  perform public.employee_removal_check(created,preview);
  raise exception 'stale removal preview accepted';
 exception when others then
  if sqlerrm <> '员工数据已变化，请重新检查并备份' then raise; end if;
 end;
end;
 perform public.retire_employee_account(created,'删除账号');
 if not exists(select 1 from public.work_reports where user_id=created and revision=1) then raise exception 'retired report missing'; end if;
 if exists(select 1 from auth.users where id=created) then raise exception 'retired login remains'; end if;
 if not exists(select 1 from public.profiles where id=created and not active and retired_at is not null) then raise exception 'retired profile missing'; end if;
 if exists(select 1 from acf_private.operation_grants where holder=created) then raise exception 'retired grants remain'; end if;
 if not exists(select 1 from acf_private.operation_grant_audit where recipient=created and not enabled) then raise exception 'retirement grant audit missing'; end if;
end $$;
do $$
declare t actors; target uuid:=gen_random_uuid(); preview jsonb; name text:='Purge-'||target::text;
begin
 select * into t from actors;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 insert into auth.users(id,email,raw_app_meta_data) values(target,encode(sha256(target::text::bytea),'hex')||'@login.acf.invalid',jsonb_build_object('acf_account',name));
 insert into public.profiles(id,display_name) values(target,name);
 insert into public.report_versions(user_id,work_date,revision,items,recorded_by,effective_submitted_at)
 values(target,acf_private.factory_today(),1,'[{"shift":"日班","area":"","line":"","job":"维护","hours":2,"status":"完成","note":""}]',target,now());
 perform set_config('request.headers',jsonb_build_object('x-report-generation',public.report_generation())::text,true);
 preview:=public.employee_removal_preview(target);
 if public.employee_removal_backup(target)->'preview' is distinct from preview then raise exception 'backup preview mismatch'; end if;
 if jsonb_array_length(public.employee_removal_backup(target)->'report_versions')<>1 then raise exception 'backup report missing'; end if;
 declare backup jsonb:=public.employee_removal_backup(target); k text;
 begin
 foreach k in array array['report_versions','work_drafts','report_requests','report_tasks','report_recycle_bin','report_task_history','operation_grants','user_preferences'] loop
  if jsonb_typeof(backup->k) is distinct from 'array' then raise exception 'backup section missing: %',k;end if;
 end loop;
 if backup->'employee'->>'id' is distinct from target::text then raise exception 'backup employee mismatch';end if;
 if backup->'employee' ? 'login_user_id' then raise exception 'backup login identity exposed';end if;
 end;
 if public.employee_removal_backup(target) ? 'auth' then raise exception 'backup auth data exposed'; end if;
 begin
  perform public.permanently_remove_employee(target,preview,'wrong');
  raise exception 'wrong confirmation accepted';
 exception when others then
  if sqlerrm <> '确认账号不匹配' then raise; end if;
 end;
 if not exists(select 1 from public.report_versions where user_id=target) then raise exception 'failed purge lost report'; end if;
 perform public.permanently_remove_employee(target,preview,name);
 if exists(select 1 from public.profiles where id=target) or exists(select 1 from auth.users where id=target) or exists(select 1 from public.report_versions where user_id=target) then raise exception 'purge incomplete'; end if;
 if not exists(select 1 from public.profiles where id=t.subject) then raise exception 'unrelated profile lost'; end if;
end $$;
do $$
begin
 if exists(select 1 from information_schema.columns where table_schema='public' and table_name='profiles' and column_name like 'can\_%' escape '\') then raise exception 'legacy permission columns remain'; end if;
 if to_regclass('public.team_members') is not null or to_regclass('acf_private.report_grants') is not null or to_regclass('acf_private.report_templates') is not null then raise exception 'legacy permission tables remain'; end if;
end $$;
do $$
declare t actors; target uuid:=gen_random_uuid(); preview jsonb; name text:='Retired-'||target::text;
begin
 select * into t from actors;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 insert into auth.users(id,email,raw_app_meta_data) values(target,encode(sha256(target::text::bytea),'hex')||'@login.acf.invalid',jsonb_build_object('acf_account',name));
 insert into public.profiles(id,display_name) values(target,name);
 insert into public.report_versions(user_id,work_date,revision,items,recorded_by,effective_submitted_at)
 values(target,acf_private.factory_today(),1,'[{"shift":"日班","area":"","line":"","job":"维护","hours":2,"status":"完成","note":""}]',target,now());
 insert into public.report_versions(user_id,work_date,revision,items,recorded_by,effective_submitted_at)
 values(t.subject,acf_private.factory_today(),1,'[{"shift":"日班","area":"","line":"","job":"维护","hours":2,"status":"完成","note":""}]',target,now());
 perform public.set_operation_grant(target,'can_manage_reports',true);
 perform set_config('request.jwt.claim.sub',target::text,true);
 perform public.delete_work_reports(jsonb_build_array(jsonb_build_object('user_id',t.subject,'work_date',acf_private.factory_today(),'revision',1)),null,'selection');
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 if not exists(select from public.report_recycle_bin where deleted_by=target and user_id=t.subject and deleted_by_name=name) then raise exception 'missing recycle actor fixture';end if;
 if not exists(select from public.report_management_logs where actor_id=target and actor_name=name) then raise exception 'missing audit actor fixture';end if;
 perform public.retire_employee_account(target,'删除账号');
 preview:=public.employee_removal_preview(target);
 begin
  delete from public.profiles where id=target;
  raise exception 'unprotected retired profile';
 exception when others then
  if sqlerrm <> '已注销员工档案不可修改或删除' then raise; end if;
 end;
 begin
  perform public.permanently_remove_employee(target,preview,'wrong');
  raise exception 'wrong retired confirmation accepted';
 exception when others then
  if sqlerrm <> '确认账号不匹配' then raise; end if;
 end;
 if not exists(select 1 from public.report_versions where user_id=target) then raise exception 'failed retired purge lost report'; end if;
 perform public.permanently_remove_employee(target,preview,name);
 if exists(select 1 from public.profiles where id=target) or exists(select 1 from public.report_versions where user_id=target) or exists(select 1 from acf_private.retired_account_confirmation where employee_id=target) or exists(select 1 from acf_private.employee_purge_guard where employee_id=target) then raise exception 'retired purge incomplete'; end if;
 if not exists(select 1 from public.profiles where id=t.subject) then raise exception 'unrelated profile lost'; end if;
 if not exists(select 1 from public.report_versions where user_id=t.subject and recorded_by=target) then raise exception 'historical actor reference lost'; end if;
 if exists(select 1 from acf_private.employee_identity_log where employee_id=target and (old_value is not null or new_value is not null)) then raise exception 'purged identity values retained'; end if;
 if not exists(select from public.report_recycle_bin where deleted_by=target and user_id=t.subject and deleted_by_name='已删除员工') then raise exception 'recycle actor anonymization missing';end if;
 if not exists(select from public.report_management_logs where actor_id=target and actor_name='已删除员工') or exists(select from public.report_management_logs where actor_id=target and actor_name is distinct from '已删除员工') then raise exception 'audit actor anonymization missing';end if;
end $$;
set local role authenticated;
do $$
declare t actors; actor uuid;
begin
 select * into t from actors;
 foreach actor in array array[t.staff,t.leader] loop
  perform set_config('request.jwt.claim.sub',actor::text,true);
  begin
   perform public.employee_removal_backup(t.subject);
   raise exception 'unauthorized backup accepted';
  exception when others then
   if sqlerrm <> '无权完全删除该员工' then raise; end if;
  end;
  begin
   perform public.permanently_remove_employee(t.subject,'{}'::jsonb,'wrong');
   raise exception 'unauthorized purge accepted';
  exception when others then
   if sqlerrm <> '无权完全删除该员工' then raise; end if;
  end;
 end loop;
end $$;
reset role;
-- Create a fresh account as the fixture owner, then purge through the authenticated RPC.
do $$
declare target uuid:=gen_random_uuid();
begin
 insert into auth.users(id,email,raw_app_meta_data) values(target,encode(sha256(target::text::bytea),'hex')||'@login.acf.invalid',jsonb_build_object('acf_account','rpc-purge-test'));
 insert into public.profiles(id,display_name) values(target,'RPC-'||target::text);
 perform set_config('test.purge_target',target::text,true);
end $$;
set local role authenticated;
do $$
declare t actors; target uuid:=current_setting('test.purge_target')::uuid; preview jsonb;
begin
 select * into t from actors;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 preview:=public.employee_removal_preview(target);
 perform public.permanently_remove_employee(target,preview,'rpc-purge-test');
end $$;
reset role;
do $$
begin
 if exists(select 1 from public.profiles where id=current_setting('test.purge_target')::uuid) or exists(select 1 from auth.users where id=current_setting('test.purge_target')::uuid) then raise exception 'authenticated admin purge incomplete'; end if;
end $$;
rollback;
