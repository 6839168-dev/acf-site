-- Daily operation logs (20261218060000): approval results, reminders
-- (incl. cancel) and arrangement/notice publish/withdraw land in
-- report_management_logs and are leader-visible; draft saves and reads
-- are not logged; sensitive null-subject operations stay hidden from
-- leaders. Runs inside a transaction and rolls back every fixture, so
-- it is safe against the production database as well as the empty CI
-- database (existing system owner reused as administrator, otherwise a
-- fixture owner is bootstrapped like session-revocation-audit-test.sql).
begin;
create temporary table daily_log_fixture(admin uuid,leader uuid,staff uuid,staff2 uuid,admin_session uuid,d date);
insert into daily_log_fixture
select coalesce((select user_id from acf_private.system_owner),gen_random_uuid()),
 gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
 acf_private.factory_today();
insert into auth.users(id,email)
 select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid'
 from daily_log_fixture cross join lateral unnest(array[leader,staff,staff2]) id;
do $$ declare t daily_log_fixture; begin
 select * into t from daily_log_fixture;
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
 from daily_log_fixture cross join lateral unnest(array[leader,staff,staff2]) id;
insert into auth.sessions(id,user_id,created_at,updated_at)
 select admin_session,admin,now(),now() from daily_log_fixture;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true)
from acf_private.report_system_state;

do $$ declare t daily_log_fixture; req uuid; task uuid; draft uuid; token uuid;
 pub uuid; mark bigint; n integer;
begin
 select * into t from daily_log_fixture;
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.leader,'role','authenticated')::text,true);

 -- Naming: every daily operation is leader-visible, sensitive ones not.
 if exists(select 1 from unnest(array['report_approve','report_return',
   'plan_approve','plan_return','report_remind','report_remind_cancel',
   'plan_remind','plan_remind_cancel','arrangement_publish','notice_publish',
   'arrangement_withdraw','notice_withdraw']) op
  where not acf_private.management_log_visible(op))
 then raise exception 'daily operation hidden from leader'; end if;
 if acf_private.management_log_visible('config_update')
 or acf_private.management_log_visible('reset_system')
 then raise exception 'sensitive operation visible to leader'; end if;

 -- 1) Report approval result: approve logs counts/hours, return logs
 -- the return reason, employee self-cancel logs nothing.
 insert into public.report_requests(user_id,work_date,base_revision,items)
 values(t.staff,t.d-30,0,'[{"shift":"日班","job":"QA","hours":2,"status":"完成"},{"shift":"日班","job":"QB","hours":1.5,"status":"完成"}]')
 returning id into req;
 perform public.decide_report_request(req,'approved');
 if not exists(select 1 from public.report_management_logs
   where operation='report_approve' and user_id=t.staff and actor_id=t.leader
   and work_date=t.d-30 and report_count=1 and item_count=2 and total_hours=3.5)
 then raise exception 'report_approve log missing or wrong counts'; end if;
 insert into public.report_requests(user_id,work_date,base_revision,items)
 values(t.staff,t.d-31,0,'[{"shift":"日班","job":"QA","hours":1,"status":"完成"}]')
 returning id into req;
 perform public.decide_report_request(req,'returned','QA退回原因');
 if not exists(select 1 from public.report_management_logs
   where operation='report_return' and user_id=t.staff and actor_id=t.leader
   and work_date=t.d-31 and reason='QA退回原因')
 then raise exception 'report_return log missing'; end if;
 insert into public.report_requests(user_id,work_date,base_revision,items)
 values(t.staff,t.d-32,0,'[{"shift":"日班","job":"QA","hours":1,"status":"完成"}]')
 returning id into req;
 select coalesce(max(id),0) into mark from public.report_management_logs;
 perform set_config('request.jwt.claim.sub',t.staff::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.staff,'role','authenticated')::text,true);
 perform public.decide_report_request(req,'cancelled');
 if exists(select 1 from public.report_management_logs where id>mark)
 then raise exception 'self-cancel was logged'; end if;
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.leader,'role','authenticated')::text,true);

 -- 2) Plan approval result.
 insert into public.plan_requests(user_id,period_start,period_end,base_revision,original_items,proposed_items)
 values(t.staff,t.d-30,t.d-30,0,'[]','[{"content":"QA计划"}]') returning id into req;
 perform public.decide_plan_request(req,'approved');
 if not exists(select 1 from public.report_management_logs
   where operation='plan_approve' and user_id=t.staff and actor_id=t.leader
   and work_date=t.d-30 and report_count=1 and item_count=1)
 then raise exception 'plan_approve log missing'; end if;
 insert into public.plan_requests(user_id,period_start,period_end,base_revision,original_items,proposed_items)
 values(t.staff,t.d-31,t.d-31,0,'[]','[{"content":"QA计划"}]') returning id into req;
 perform public.decide_plan_request(req,'returned','QA计划退回');
 if not exists(select 1 from public.report_management_logs
   where operation='plan_return' and user_id=t.staff and actor_id=t.leader
   and work_date=t.d-31 and reason='QA计划退回')
 then raise exception 'plan_return log missing'; end if;

 -- 3) Report reminders: only newly inserted dates are logged, a repeat
 -- reminder for open dates logs nothing, cancel logs once.
 perform public.assign_team_tasks(array[t.staff],array[t.d-40,t.d-39],'QA催办');
 if not exists(select 1 from public.report_management_logs
   where operation='report_remind' and user_id=t.staff and actor_id=t.leader
   and work_date=t.d-40 and report_count=2 and reason='QA催办')
 then raise exception 'report_remind log missing or wrong count'; end if;
 select coalesce(max(id),0) into mark from public.report_management_logs;
 perform public.assign_team_tasks(array[t.staff],array[t.d-40,t.d-39],'QA催办');
 if exists(select 1 from public.report_management_logs where id>mark)
 then raise exception 'repeat report reminder re-logged'; end if;
 select id into task from public.report_tasks
  where user_id=t.staff and work_date=t.d-40 and completed_at is null;
 perform public.cancel_report_task(task);
 if not exists(select 1 from public.report_management_logs
   where operation='report_remind_cancel' and user_id=t.staff
   and actor_id=t.leader and work_date=t.d-40 and report_count=1)
 then raise exception 'report_remind_cancel log missing'; end if;

 -- 4) Plan reminders: same once-only rule, silent re-cancel unlogged.
 n:=public.assign_plan_tasks(array[t.staff],t.d-20,t.d-20,'QA计划催办');
 if n<>1 or not exists(select 1 from public.report_management_logs
   where operation='plan_remind' and user_id=t.staff and actor_id=t.leader
   and work_date=t.d-20 and report_count=1 and reason='QA计划催办')
 then raise exception 'plan_remind log missing'; end if;
 select coalesce(max(id),0) into mark from public.report_management_logs;
 n:=public.assign_plan_tasks(array[t.staff],t.d-20,t.d-20,'QA计划催办');
 if n<>0 or exists(select 1 from public.report_management_logs where id>mark)
 then raise exception 'repeat plan reminder re-logged'; end if;
 select id into task from acf_private.plan_tasks
  where user_id=t.staff and period_start=t.d-20 and cancelled_at is null;
 perform public.cancel_plan_task(task);
 if not exists(select 1 from public.report_management_logs
   where operation='plan_remind_cancel' and user_id=t.staff
   and actor_id=t.leader and work_date=t.d-20 and report_count=1)
 then raise exception 'plan_remind_cancel log missing'; end if;
 select coalesce(max(id),0) into mark from public.report_management_logs;
 perform public.cancel_plan_task(task);
 if exists(select 1 from public.report_management_logs where id>mark)
 then raise exception 'silent plan re-cancel was logged'; end if;

 -- 5) Notice publish/withdraw: draft save and read stay unlogged,
 -- publish/withdraw log recipient count and title with null subject.
 select coalesce(max(id),0) into mark from public.report_management_logs;
 draft:=public.save_publication_draft('notice',
  jsonb_build_object('title','QA通知','items','[{"content":"QA正文"}]'::jsonb),
  array[t.staff,t.staff2]);
 if exists(select 1 from public.report_management_logs where id>mark)
 then raise exception 'draft save was logged'; end if;
 select change_token into token from public.publication_drafts where id=draft;
 pub:=public.publish_publication_draft(draft,token);
 if not exists(select 1 from public.report_management_logs
   where operation='notice_publish' and user_id is null and actor_id=t.leader
   and item_count=2 and reason='QA通知')
 then raise exception 'notice_publish log missing'; end if;
 select coalesce(max(id),0) into mark from public.report_management_logs;
 perform set_config('request.jwt.claim.sub',t.staff::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.staff,'role','authenticated')::text,true);
 perform public.read_publication(pub,1);
 if exists(select 1 from public.report_management_logs where id>mark)
 then raise exception 'publication read was logged'; end if;
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.leader,'role','authenticated')::text,true);
 select change_token into token from public.publications where id=pub;
 perform public.revoke_publication(pub,token);
 if not exists(select 1 from public.report_management_logs
   where operation='notice_withdraw' and user_id is null and actor_id=t.leader
   and item_count=2 and reason='QA通知')
 then raise exception 'notice_withdraw log missing'; end if;

 -- 6) Arrangement publish/withdraw: start date recorded, no title.
 draft:=public.save_publication_draft('arrangement',
  jsonb_build_object('period_start',t.d+1,'period_end',t.d+2,
   'items','[{"content":"QA安排"}]'::jsonb),array[t.staff]);
 select change_token into token from public.publication_drafts where id=draft;
 pub:=public.publish_publication_draft(draft,token);
 if not exists(select 1 from public.report_management_logs
   where operation='arrangement_publish' and user_id is null
   and actor_id=t.leader and work_date=t.d+1 and item_count=1 and reason is null)
 then raise exception 'arrangement_publish log missing'; end if;
 select change_token into token from public.publications where id=pub;
 perform public.revoke_publication(pub,token);
 if not exists(select 1 from public.report_management_logs
   where operation='arrangement_withdraw' and user_id is null
   and actor_id=t.leader and work_date=t.d+1 and item_count=1)
 then raise exception 'arrangement_withdraw log missing'; end if;

 -- Sensitive null-subject rows for the visibility check below.
 insert into public.report_management_logs(batch_id,actor_id,actor_name,operation,user_id,report_count,item_count,total_hours,reason)
 values(gen_random_uuid(),t.admin,'QA','config_update',null,0,0,0,'QA'),
       (gen_random_uuid(),t.admin,'QA','reset_system',null,0,0,0,'QA');
end $$;

-- 7) RLS: leader sees every daily operation above (including the
-- null-subject publication rows) but no sensitive rows; an employee
-- without the log capability sees none of them; admin sees sensitive.
grant select on daily_log_fixture to authenticated;
set local role authenticated;
do $$ declare t daily_log_fixture; op text; begin
 select * into t from daily_log_fixture;
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.leader,'role','authenticated')::text,true);
 foreach op in array array['report_approve','report_return','plan_approve',
   'plan_return','report_remind','report_remind_cancel','plan_remind',
   'plan_remind_cancel','arrangement_publish','notice_publish',
   'arrangement_withdraw','notice_withdraw'] loop
  if not exists(select 1 from public.report_management_logs
    where operation=op and actor_id=t.leader)
  then raise exception 'leader cannot see % log',op; end if;
 end loop;
 if exists(select 1 from public.report_management_logs
   where operation in ('config_update','reset_system') and reason='QA')
 then raise exception 'leader can see sensitive null-subject log'; end if;
 perform set_config('request.jwt.claim.sub',t.staff::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.staff,'role','authenticated')::text,true);
 if exists(select 1 from public.report_management_logs where actor_id=t.leader)
 then raise exception 'employee without log capability can see logs'; end if;
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.admin,'session_id',t.admin_session,'role','authenticated')::text,true);
 if not exists(select 1 from public.report_management_logs
   where operation='config_update' and reason='QA')
 then raise exception 'admin cannot see config_update log'; end if;
end $$;
reset role;
rollback;
