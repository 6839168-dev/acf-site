-- 日常操作落日志（Feng 2026-12-18 定收窄范围）：审批结果、催办
-- （含取消催办）、安排/通知发布与撤销写入 report_management_logs，
-- 领导及被授「团队查看及导出」者可见；不记草稿保存、不记已阅读，
-- 也不记已发布内容的修改（update_publication 不在本批范围）。
-- DB 先行：本迁移只加日志写入与可见范围，旧前端可照常运行（新
-- operation 在旧前端日志页显示原始代码），前端标签随后发布。
--
-- 命名与领导可见性（management_log_visible 按 operation 名称过滤，
-- 敏感动词只管理员可见）：本批 operation 均不含
-- delete/purge/restore/clear/expire/cleanup/reset/grant/revoke/config，
-- 故对非管理员可见；撤销发布特意命名 *_withdraw 而非 *_revoke，
-- 否则会被敏感词表挡住。发布/撤销没有单一员工主体，user_id 为空，
-- 靠下方 management_log_scope 放行「日常类全厂操作」；user_id 为空
-- 的敏感操作（reset_system/business_restore/full_restore/
-- config_update）仍被名称过滤挡住，只管理员可见。将来新增
-- user_id 为空的操作若属敏感类，命名必须含敏感动词之一。
--
-- 计数口径：审批 report_count=1、item_count/total_hours 取申请明细；
-- 报表催办 report_count=实际新增催办日期数（已在催办中的日期
-- on conflict 跳过、不重复记），计划催办/取消催办 report_count=1；
-- 发布/撤销 item_count=接收人数，reason 记通知标题（安排无标题，
-- work_date 记安排起始日）。催办无新增（全部已在催办中）不落日志。
begin;

-- Daily whole-factory operations (user_id null) are visible to log
-- readers; sensitive null-subject operations stay administrator-only
-- through the operation-name filter in management_log_visible.
create function acf_private.management_log_scope(subject uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.report_access('can_read_logs',subject)
 or (subject is null and acf_private.operation_allowed('can_read_logs'))
$$;
revoke all on function acf_private.management_log_scope(uuid) from public,anon;
grant execute on function acf_private.management_log_scope(uuid) to authenticated;

alter policy management_log_scope on public.report_management_logs
 using(acf_private.management_log_scope(user_id)
   and acf_private.management_log_visible(operation));

-- Direct-insert variant for operations whose counts do not derive from
-- report items (publication recipient counts).
create function acf_private.log_daily_operation(operation text,employee uuid,day date,reason text,report_count integer,item_count integer)
returns void language sql set search_path='' as $$
 insert into public.report_management_logs(batch_id,actor_id,actor_name,operation,user_id,employee_name,work_date,report_count,item_count,total_hours,reason)
 select gen_random_uuid(),auth.uid(),coalesce((select display_name from public.profiles where id=auth.uid()),'系统'),
  operation,employee,(select display_name from public.profiles where id=employee),day,report_count,item_count,0,nullif(trim(reason),'')
$$;
revoke all on function acf_private.log_daily_operation(text,uuid,date,text,integer,integer) from public,anon,authenticated;

-- Report approval result (20261214193951 body unchanged except the log
-- row; the employee self-cancel path returns before it and is not an
-- approval result, so it stays unlogged).
create or replace function public.decide_report_request(request_id uuid, decision text, reason text default null) returns void
language plpgsql security definer set search_path='' as $$
declare application public.report_requests; latest integer;
begin
 perform acf_private.check_generation();
 select * into strict application from public.report_requests where id=request_id;
 perform 1 from public.profiles where id=application.user_id for update;
 select * into strict application from public.report_requests where id=request_id for update;
 if application.status<>'pending' then raise exception '申请已处理'; end if;
 if decision='cancelled' and application.user_id=auth.uid() and acf_private.allowed('active') then
   update public.report_requests set status=decision where id=request_id; return;
 end if;
 if not acf_private.can_review(application.user_id) or decision not in ('approved','returned') or decision is null then raise exception '无权处理申请'; end if;
 if decision='approved' then
   select coalesce(max(revision),0) into latest from public.report_versions where user_id=application.user_id and work_date=application.work_date;
   if coalesce((select revision from public.work_reports where user_id=application.user_id and work_date=application.work_date),0)<>application.base_revision then raise exception '原报表已更新，请退回员工重新核对'; end if;
   insert into public.report_versions values(application.user_id,application.work_date,latest+1,application.items,now(),auth.uid(),application.requested_at);
   update public.report_tasks set completed_at=now() where user_id=application.user_id and work_date=application.work_date and completed_at is null;
 end if;
 update public.report_requests set status=decision,reviewed_by=auth.uid(),reviewed_at=now(),return_reason=case when decision='returned' then nullif(trim(reason),'') end where id=request_id;
 perform acf_private.log_management(gen_random_uuid(),
  case when decision='approved' then 'report_approve' else 'report_return' end,
  application.user_id,application.work_date,application.items,
  case when decision='returned' then reason end);
end $$;
revoke all on function public.decide_report_request(uuid,text,text) from public,anon;
grant execute on function public.decide_report_request(uuid,text,text) to authenticated;

-- Plan approval result (20261217030000 final body unchanged except the
-- log row).
create or replace function public.decide_plan_request(request_id uuid, decision text, note text default null) returns void
language plpgsql security definer set search_path='' as $$
declare q public.plan_requests%rowtype; head public.plan_versions%rowtype; effective_revision integer;
begin
 perform acf_private.check_generation();
 if decision is null or decision not in ('approved','returned') then raise exception '审批状态无效';end if;
 select * into q from public.plan_requests where id=request_id;
 if not found or not acf_private.operation_can_review(q.user_id) then raise exception '没有审批权限';end if;
 perform pg_advisory_xact_lock(hashtextextended('plan:'||q.user_id::text,0));
 select * into q from public.plan_requests where id=request_id for update;
 if not found or not acf_private.operation_can_review(q.user_id) then raise exception '没有审批权限';end if;
 if q.status<>'pending' then raise exception '申请已处理';end if;
 if decision='approved' then
  select v.* into head from public.plan_versions v where v.user_id=q.user_id and v.period_start=q.period_start and v.period_end=q.period_end order by v.revision desc limit 1;
  effective_revision:=case when head.items='[]'::jsonb then 0 else coalesce(head.revision,0) end;
  if effective_revision<>q.base_revision then raise exception '计划已变化，请退回申请';end if;
  insert into public.plan_versions(user_id,period_start,period_end,revision,items,recorded_by)
  values(q.user_id,q.period_start,q.period_end,coalesce(head.revision,0)+1,q.proposed_items,auth.uid());
  update acf_private.plan_tasks t set completed_at=now(),completed_request_id=q.id where t.user_id=q.user_id and t.period_start=q.period_start and t.period_end=q.period_end and t.completed_at is null and t.cancelled_at is null;
 end if;
 update public.plan_requests set status=decision,reviewed_by=auth.uid(),reviewed_at=now(),review_note=note where id=request_id;
 perform acf_private.log_management(gen_random_uuid(),
  case when decision='approved' then 'plan_approve' else 'plan_return' end,
  q.user_id,q.period_start,q.proposed_items,note);
end $$;
revoke all on function public.decide_plan_request(uuid,text,text) from public,anon;
grant execute on function public.decide_plan_request(uuid,text,text) to authenticated;

-- Report reminders: log only dates actually inserted (dates already
-- under an open reminder conflict-skip and are not re-logged). Body is
-- the 20261213123040 version, moved to acf_private by 20261213183546.
create or replace function acf_private.assign_report_tasks(employee uuid, dates date[], reason text)
returns void language plpgsql security definer set search_path='' as $$
declare inserted integer; first_day date;
begin
  perform acf_private.check_generation();
  if employee=auth.uid() or not acf_private.report_access('can_assign_tasks',employee) or coalesce(cardinality(dates),0)=0
     or exists(select from unnest(dates) d where d is null or d>acf_private.factory_today())
  then raise exception '无法发送该任务'; end if;
  with ins as (
   insert into public.report_tasks(user_id,work_date,requested_by,reason,task_type)
   select distinct employee,d,auth.uid(),nullif(trim(reason),''),
     case when exists(select from public.work_reports where user_id=employee and work_date=d)
          then 'revision' else 'late_submission' end
     from unnest(dates) d
   on conflict(user_id,work_date) where completed_at is null do nothing
   returning work_date)
  select count(*),min(work_date) into inserted,first_day from ins;
  if inserted>0 then
   perform acf_private.log_management(gen_random_uuid(),'report_remind',employee,first_day,'[]',reason,inserted);
  end if;
end $$;
revoke all on function acf_private.assign_report_tasks(uuid,date[],text) from public,anon,authenticated;

-- Cancelling a report reminder (20261213123040 body plus a locking
-- read for the log subject/date; the update conditions are unchanged).
create or replace function public.cancel_report_task(task_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare task public.report_tasks%rowtype;
begin
  perform acf_private.check_generation();
  select * into task from public.report_tasks where id=task_id for update;
  update public.report_tasks set cancelled_at=now(),completed_at=now()
  where id=task_id and completed_at is null and acf_private.report_access('can_assign_tasks',user_id)
    and (requested_by=auth.uid() or acf_private.allowed('admin'));
  if not found then raise exception '任务已结束或无权取消'; end if;
  perform acf_private.log_management(gen_random_uuid(),'report_remind_cancel',
   task.user_id,task.work_date,'[]',task.reason,1);
end $$;
revoke all on function public.cancel_report_task(uuid) from public,anon;
grant execute on function public.cancel_report_task(uuid) to authenticated;

-- Plan reminders (20261217030000 final body unchanged except one log
-- row per employee actually reminded; an already-open reminder for the
-- same period conflict-skips and is not re-logged).
create or replace function public.assign_plan_tasks(employees uuid[],starts date,ends date,reason text default null) returns integer
language plpgsql security definer set search_path='' as $$
declare employee uuid; affected integer:=0; added integer; kind text; batch uuid:=gen_random_uuid();
begin
 perform acf_private.check_generation();
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_assign_tasks'),false) then raise exception '没有催办权限';end if;
 if coalesce(cardinality(employees),0)=0 or starts is null or ends is null or ends<starts then raise exception '请选择员工和有效日期范围';end if;
 for employee in select distinct e from unnest(employees) e order by e loop
  if employee is null or employee=auth.uid() or not exists(select 1 from public.task_recipients() r where r.employee_id=employee) then raise exception '没有催办权限';end if;
  perform pg_advisory_xact_lock(hashtextextended('plan:'||employee::text,0));
  kind:=case when exists(select 1 from (
   select distinct on (v.period_start,v.period_end) v.items from public.plan_versions v
   where v.user_id=employee and v.period_start=starts and v.period_end=ends
   order by v.period_start,v.period_end,v.revision desc) latest where latest.items<>'[]'::jsonb)
   then 'revision' else 'late' end;
  insert into acf_private.plan_tasks(user_id,requested_by,period_start,period_end,task_type,reason)
  values(employee,auth.uid(),starts,ends,kind,assign_plan_tasks.reason) on conflict do nothing;
  get diagnostics added=row_count;affected:=affected+added;
  if added>0 then
   perform acf_private.log_management(batch,'plan_remind',employee,starts,'[]',reason,1);
  end if;
 end loop;
 return affected;
end $$;
revoke all on function public.assign_plan_tasks(uuid[],date,date,text) from public,anon;
grant execute on function public.assign_plan_tasks(uuid[],date,date,text) to authenticated;

-- Cancelling a plan reminder (20261217030000 body unchanged except the
-- log row, written only when a row actually transitioned; cancelling an
-- already-finished reminder stays a silent no-op and is not logged).
create or replace function public.cancel_plan_task(task_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare subject uuid; task acf_private.plan_tasks%rowtype; changed integer;
begin
 perform acf_private.check_generation();
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_assign_tasks'),false) then raise exception '没有催办权限';end if;
 select t.* into task from acf_private.plan_tasks t where t.id=task_id and (t.requested_by=auth.uid() or acf_private.allowed('admin'));
 subject:=task.user_id;
 if not found or not acf_private.operation_report_access('can_assign_tasks',subject) then raise exception '没有催办权限';end if;
 perform pg_advisory_xact_lock(hashtextextended('plan:'||subject::text,0));
 update acf_private.plan_tasks t set cancelled_at=now() where t.id=task_id and t.completed_at is null and t.cancelled_at is null;
 get diagnostics changed=row_count;
 if changed>0 then
  perform acf_private.log_management(gen_random_uuid(),'plan_remind_cancel',subject,task.period_start,'[]',task.reason,1);
 end if;
end $$;
revoke all on function public.cancel_plan_task(uuid) from public,anon;
grant execute on function public.cancel_plan_task(uuid) to authenticated;

-- Publishing an arrangement/notice (20261217040000 body unchanged
-- except the management-log row beside the existing publication_audit
-- row; draft saves stay unlogged).
create or replace function public.publish_publication_draft(draft_id uuid, expected_token uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare d public.publication_drafts%rowtype; wanted uuid[]; pub_id uuid;
begin
 perform acf_private.check_generation();
 select * into d from public.publication_drafts where id=draft_id and author_id=auth.uid() for update;
 if not found or d.change_token<>expected_token or not acf_private.can_publish(d.kind) then
  raise exception '草稿已变化，请刷新后重试';
 end if;
 wanted:=acf_private.publication_recipient_set(d.recipients);
 insert into public.publications(kind,current_version,original_publisher)
 values(d.kind,1,auth.uid()) returning id into pub_id;
 insert into public.publication_versions(publication_id,version,period_start,period_end,title,items,recorded_by)
 values(pub_id,1,d.period_start,d.period_end,d.title,d.items,auth.uid());
 insert into public.publication_recipients(publication_id,recipient_id,added_by)
 select pub_id,r,auth.uid() from unnest(wanted) r;
 insert into acf_private.publication_audit(publication_id,kind,action,version,original_publisher,actor,recipients)
 values(pub_id,d.kind,'publish',1,auth.uid(),auth.uid(),wanted);
 perform acf_private.log_daily_operation(
  case when d.kind='arrangement' then 'arrangement_publish' else 'notice_publish' end,
  null,d.period_start,d.title,0,coalesce(cardinality(wanted),0));
 delete from public.publication_drafts where id=d.id;
 return pub_id;
end $$;
revoke all on function public.publish_publication_draft(uuid,uuid) from public,anon;
grant execute on function public.publish_publication_draft(uuid,uuid) to authenticated;

-- Withdrawing a published arrangement/notice (20261217040000 body
-- unchanged except the log row; *_withdraw naming keeps it visible to
-- leaders, see header).
create or replace function public.revoke_publication(publication_id uuid, expected_token uuid)
returns void language plpgsql security definer set search_path='' as $$
declare pub public.publications%rowtype; current_recipients uuid[]; cur public.publication_versions%rowtype;
begin
 perform acf_private.check_generation();
 select * into pub from public.publications where id=publication_id for update;
 if not found or pub.status<>'published' or not acf_private.can_publish(pub.kind) then
  raise exception '没有发布权限';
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
revoke all on function public.revoke_publication(uuid,uuid) from public,anon;
grant execute on function public.revoke_publication(uuid,uuid) to authenticated;

commit;
