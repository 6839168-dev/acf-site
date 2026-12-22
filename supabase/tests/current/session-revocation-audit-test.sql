-- Session revocation + audit completion (20261218030000). Runs inside a
-- transaction and rolls back every fixture, so it is safe against the
-- production database as well as the empty CI database: when a system
-- owner already exists it is used as the administrator actor (with a
-- throwaway session row for owner_session_current), otherwise a fixture
-- owner is bootstrapped the same way as sole-owner-test.sql.
begin;
create temporary table audit_fixture(admin uuid,leader uuid,staff uuid,subject uuid,created uuid,admin_session uuid);
insert into audit_fixture
select coalesce((select user_id from acf_private.system_owner),gen_random_uuid()),
 gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid();
insert into auth.users(id,email)
 select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid'
 from audit_fixture cross join lateral unnest(array[leader,staff,subject]) id;
do $$ declare t audit_fixture; begin
 select * into t from audit_fixture;
 if not exists(select 1 from auth.users where id=t.admin) then
  insert into auth.users(id,email)
  values(t.admin,encode(sha256(t.admin::text::bytea),'hex')||'@login.acf.invalid');
  insert into public.profiles(id,display_name) values(t.admin,'QA-admin-'||t.admin::text);
  alter table public.profiles disable trigger guard_sole_admin_profile;
  update public.profiles set is_admin=true where id=t.admin;
  alter table public.profiles enable trigger guard_sole_admin_profile;
  insert into acf_private.system_owner(user_id) values(t.admin);
 end if;
end $$;
insert into public.profiles(id,display_name,is_leader,active)
 select id,'QA-'||id::text,id=leader,true
 from audit_fixture cross join lateral unnest(array[leader,staff,subject]) id;
insert into auth.sessions(id,user_id,created_at,updated_at)
 select admin_session,admin,now(),now() from audit_fixture;

do $$ declare t audit_fixture; cfg jsonb; mark bigint;
begin
 select * into t from audit_fixture;
 -- Administrator claims carry the throwaway owner session.
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.admin,'session_id',t.admin_session,'role','authenticated')::text,true);
 if not acf_private.allowed('admin') then raise exception 'admin fixture authority missing'; end if;

 -- 1) Creating an employee audits employee_create with the real actor.
 insert into auth.users(id,email,raw_app_meta_data)
 values(t.created,encode(sha256(t.created::text::bytea),'hex')||'@login.acf.invalid',
  jsonb_build_object('acf_provision',jsonb_build_object('actor',t.admin,'name','QA-'||t.created::text)));
 if not exists(select 1 from public.report_management_logs
   where operation='employee_create' and user_id=t.created and actor_id=t.admin)
 then raise exception 'employee_create audit missing'; end if;

 -- 2) Leader resets subject password (Edge finalize step): sessions
 -- revoked, reset_password audited, leader cannot see that operation.
 insert into auth.sessions(id,user_id,created_at,updated_at) values(gen_random_uuid(),t.subject,now(),now());
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.leader,'role','authenticated')::text,true);
 perform public.finalize_employee_account_action(t.subject,'reset_password');
 if exists(select 1 from auth.sessions where user_id=t.subject)
 then raise exception 'reset did not revoke sessions'; end if;
 if not exists(select 1 from public.report_management_logs
   where operation='reset_password' and user_id=t.subject and actor_id=t.leader)
 then raise exception 'reset_password audit missing'; end if;
 if acf_private.management_log_visible('reset_password')
 then raise exception 'reset_password visible to leader'; end if;
 if acf_private.management_log_visible('config_update')
 then raise exception 'config_update visible to leader'; end if;
 if not acf_private.management_log_visible('employee_create')
 or not acf_private.management_log_visible('employee_disable')
 or not acf_private.management_log_visible('employee_enable')
 or not acf_private.management_log_visible('rename_account')
 then raise exception 'daily operation hidden from leader'; end if;

 -- 3) Rename-account finalize also revokes + audits; caliber unchanged:
 -- leader cannot act on the administrator or on themselves, staff cannot
 -- act at all, unknown actions are rejected.
 insert into auth.sessions(id,user_id,created_at,updated_at) values(gen_random_uuid(),t.subject,now(),now());
 perform public.finalize_employee_account_action(t.subject,'rename_account');
 if exists(select 1 from auth.sessions where user_id=t.subject)
 then raise exception 'rename did not revoke sessions'; end if;
 if not exists(select 1 from public.report_management_logs
   where operation='rename_account' and user_id=t.subject and actor_id=t.leader)
 then raise exception 'rename_account audit missing'; end if;
 begin perform public.finalize_employee_account_action(t.admin,'reset_password');
  raise exception 'leader finalized admin reset';
 exception when others then if sqlerrm<>'无权修改该账号' then raise; end if; end;
 begin perform public.finalize_employee_account_action(t.leader,'reset_password');
  raise exception 'self finalize accepted';
 exception when others then if sqlerrm<>'无权修改该账号' then raise; end if; end;
 begin perform public.finalize_employee_account_action(t.subject,'bogus');
  raise exception 'unknown action accepted';
 exception when others then if sqlerrm<>'无权修改该账号' then raise; end if; end;
 perform set_config('request.jwt.claim.sub',t.staff::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.staff,'role','authenticated')::text,true);
 begin perform public.finalize_employee_account_action(t.subject,'reset_password');
  raise exception 'staff finalized reset';
 exception when others then if sqlerrm<>'无权修改该账号' then raise; end if; end;

 -- 4) Leader disables/enables subject via the status RPC.
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.leader,'role','authenticated')::text,true);
 insert into auth.sessions(id,user_id,created_at,updated_at) values(gen_random_uuid(),t.subject,now(),now());
 perform public.set_managed_employee_status(t.subject,true,false);
 if exists(select 1 from auth.sessions where user_id=t.subject)
 then raise exception 'disable did not revoke sessions'; end if;
 if not exists(select 1 from public.report_management_logs
   where operation='employee_disable' and user_id=t.subject and actor_id=t.leader)
 then raise exception 'employee_disable audit missing'; end if;
 perform public.set_managed_employee_status(t.subject,false,true);
 if not exists(select 1 from public.report_management_logs
   where operation='employee_enable' and user_id=t.subject and actor_id=t.leader)
 then raise exception 'employee_enable audit missing'; end if;

 -- 5) Administrator card save disabling a leader revokes + audits;
 -- re-enabling audits without touching sessions.
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.admin,'session_id',t.admin_session,'role','authenticated')::text,true);
 insert into auth.sessions(id,user_id,created_at,updated_at) values(gen_random_uuid(),t.leader,now(),now());
 perform public.save_employee_permissions(t.leader,false,true,'{}');
 if exists(select 1 from auth.sessions where user_id=t.leader)
 then raise exception 'card disable did not revoke sessions'; end if;
 if not exists(select 1 from public.report_management_logs
   where operation='employee_disable' and user_id=t.leader and actor_id=t.admin)
 then raise exception 'card employee_disable audit missing'; end if;
 perform public.save_employee_permissions(t.leader,true,true,'{}');
 if not exists(select 1 from public.report_management_logs
   where operation='employee_enable' and user_id=t.leader and actor_id=t.admin)
 then raise exception 'card employee_enable audit missing'; end if;
 -- Administrator resetting a leader through finalize still works.
 insert into auth.sessions(id,user_id,created_at,updated_at) values(gen_random_uuid(),t.leader,now(),now());
 perform public.finalize_employee_account_action(t.leader,'reset_password');
 if exists(select 1 from auth.sessions where user_id=t.leader)
 then raise exception 'admin reset of leader did not revoke sessions'; end if;

 -- 6) Configuration change audits changed key names only; a no-op save
 -- writes nothing.
 select jsonb_build_object(
  'factory_timezone',factory_timezone,'report_page_days',report_page_days,
  'default_language',default_language,'system_name_zh',system_name_zh,
  'system_name_en',system_name_en,'system_name_es',system_name_es,
  'unit_name_zh',unit_name_zh,'unit_name_en',unit_name_en,'unit_name_es',unit_name_es,
  'print_title_zh',print_title_zh,'print_title_en',print_title_en,
  'print_title_es',print_title_es,'plan_print_title_zh',plan_print_title_zh,
  'plan_print_title_en',plan_print_title_en,'plan_print_title_es',plan_print_title_es)
 into cfg from public.system_settings where id=1;
 select coalesce(max(id),0) into mark from public.report_management_logs;
 perform public.save_system_configuration(cfg);
 if exists(select 1 from public.report_management_logs
   where operation='config_update' and id>mark)
 then raise exception 'no-op config save audited'; end if;
 perform public.save_system_configuration(
  jsonb_set(cfg,'{system_name_zh}',to_jsonb((cfg->>'system_name_zh')||'-QA')));
 if not exists(select 1 from public.report_management_logs
   where operation='config_update' and id>mark and user_id is null and actor_id=t.admin
   and reason='system_name_zh')
 then raise exception 'config_update audit missing or wrong keys'; end if;
end $$;

-- 7) Leader reading the log table through RLS sees the daily operations
-- but neither reset_password nor config_update.
grant select on audit_fixture to authenticated;
set local role authenticated;
do $$ declare t audit_fixture; begin
 select * into t from audit_fixture;
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.leader,'role','authenticated')::text,true);
 if not exists(select 1 from public.report_management_logs
   where operation='employee_create' and user_id=t.created)
 then raise exception 'leader cannot see employee_create log'; end if;
 if not exists(select 1 from public.report_management_logs
   where operation='employee_disable' and user_id=t.subject)
 then raise exception 'leader cannot see employee_disable log'; end if;
 if exists(select 1 from public.report_management_logs where operation='reset_password')
 then raise exception 'leader can see reset_password log'; end if;
 if exists(select 1 from public.report_management_logs where operation='config_update')
 then raise exception 'leader can see config_update log'; end if;
end $$;
reset role;
rollback;
