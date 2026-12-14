alter table public.report_versions add column effective_submitted_at timestamptz;
with recursive history as (
 select v.user_id,v.work_date,v.revision,coalesce(q.requested_at,case when v.recorded_by=v.user_id then v.submitted_at end) stamp
 from public.report_versions v left join public.report_requests q on q.user_id=v.user_id and q.work_date=v.work_date and q.reviewed_at=v.submitted_at and q.reviewed_by=v.recorded_by and q.status='approved'
), resolved as (
 select * from history where revision=1
 union all
 select h.user_id,h.work_date,h.revision,coalesce(h.stamp,r.stamp) from history h join resolved r on h.user_id=r.user_id and h.work_date=r.work_date and h.revision=r.revision+1
)
update public.report_versions v set effective_submitted_at=r.stamp from resolved r where (v.user_id,v.work_date,v.revision)=(r.user_id,r.work_date,r.revision);
alter table public.report_versions alter column effective_submitted_at set not null;
create or replace view public.work_reports with (security_invoker=true) as
select * from (select distinct on(user_id,work_date) user_id,work_date,revision,items,submitted_at,recorded_by,effective_submitted_at from public.report_versions order by user_id,work_date,revision desc) head where items <> '[]'::jsonb;
CREATE OR REPLACE FUNCTION public.submit_work_reports(tokens uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare batch record; current_report public.report_versions; deadline integer; factory_date date;
begin
 perform acf_private.check_generation();
 if not acf_private.allowed('write') or coalesce(cardinality(tokens),0)=0 then raise exception '没有可提交的草稿'; end if;
 perform 1 from public.profiles where id=auth.uid() for update;
 select submission_deadline_days,acf_private.factory_today() into deadline,factory_date from public.system_settings where id=1 for share;
 for batch in select (entry->>'work_date')::date work_date,jsonb_agg(entry->'item' order by pos) items
  from jsonb_array_elements(acf_private.take_drafts(tokens,null)) with ordinality as entries(entry,pos) group by 1 loop
  if batch.work_date>factory_date or batch.work_date<=factory_date-deadline then raise exception '日期已超出提交期限'; end if;
  select * into current_report from public.report_versions where user_id=auth.uid() and work_date=batch.work_date order by revision desc limit 1;
  insert into public.report_versions values(auth.uid(),batch.work_date,coalesce(current_report.revision,0)+1,coalesce(current_report.items,'[]')||batch.items,now(),auth.uid(),now());
   perform acf_private.cancel_conflicts(auth.uid(),batch.work_date,'正式报表已有新项目，请打开最新报表并重新核对申请');
 end loop;
end $function$;
CREATE OR REPLACE FUNCTION public.decide_report_request(request_id uuid, decision text, reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$;
CREATE OR REPLACE FUNCTION public.delete_work_reports(targets jsonb, reason text, scope_action text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare target record; report public.report_versions;removed jsonb;remaining jsonb;batch uuid:=gen_random_uuid();operation text;
begin
 perform acf_private.check_generation();
 if jsonb_typeof(targets) is distinct from 'array' or jsonb_array_length(targets)=0 or scope_action is null or scope_action not in ('selection','scope') then raise exception '请选择报表';end if;
 for target in select * from jsonb_to_recordset(targets)t(user_id uuid,work_date date,revision integer,item_index integer) order by user_id,work_date loop
  if not acf_private.can_manage_reports(target.user_id) then raise exception '没有该员工的报表管理权限';end if;
  perform 1 from public.profiles where id=target.user_id for update;
  select * into report from public.work_reports where user_id=target.user_id and work_date=target.work_date;
  if not found or report.revision is distinct from target.revision then raise exception '报表已变化，请刷新并重新确认';end if;
  if target.item_index is null then removed=report.items;remaining='[]';
  else
   if target.item_index<0 or target.item_index>=jsonb_array_length(report.items) then raise exception '工作项目已变化';end if;
   removed=jsonb_build_array(report.items->target.item_index);remaining=report.items-target.item_index;
  end if;
  operation=case when target.item_index is not null then 'delete_item' when scope_action='scope' then 'clear_scope' when jsonb_array_length(targets)>1 then 'delete_batch' else 'delete_report' end;
  insert into public.report_versions values(report.user_id,report.work_date,report.revision+1,remaining,now(),auth.uid(),report.effective_submitted_at);
  insert into public.report_recycle_bin(user_id,work_date,deletion_revision,items,deleted_by,deleted_by_name,deletion_reason) values(report.user_id,report.work_date,report.revision+1,removed,auth.uid(),(select display_name from public.profiles where id=auth.uid()),nullif(trim(reason),''));
  perform acf_private.cancel_conflicts(report.user_id,report.work_date,'报表已由管理人员删除或调整，原申请已取消');
  perform acf_private.log_management(batch,operation,report.user_id,report.work_date,removed,reason);
 end loop;
end $function$;
CREATE OR REPLACE FUNCTION public.restore_work_reports(targets jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare target record;entry public.report_recycle_bin;head public.report_versions;restored jsonb;combined jsonb;batch uuid:=gen_random_uuid();
begin
 perform acf_private.check_generation();
 if jsonb_typeof(targets) is distinct from 'array' or jsonb_array_length(targets)=0 then raise exception '请选择回收记录';end if;
 for target in select t.* from jsonb_to_recordset(targets)t(id uuid,expected_revision integer,positions integer[]) left join public.report_recycle_bin b on b.id=t.id order by b.user_id,b.work_date,b.deletion_revision desc loop
  select * into entry from public.report_recycle_bin where id=target.id and deleted_at>now()-interval '30 days';
  if not found or not acf_private.report_access('can_restore_reports',entry.user_id) then raise exception '无权恢复或记录已失效';end if;
  perform 1 from public.profiles where id=entry.user_id for update;
  select * into entry from public.report_recycle_bin where id=target.id for update;
  if not found then raise exception '回收记录已处理';end if;
  select * into strict head from public.report_versions where user_id=entry.user_id and work_date=entry.work_date order by revision desc limit 1;
  if head.revision=entry.deletion_revision and target.positions is null then
   select items into strict combined from public.report_versions where user_id=entry.user_id and work_date=entry.work_date and revision=entry.deletion_revision-1;
   restored=entry.items;
  else
   if target.expected_revision is distinct from (case when head.items='[]' then 0 else head.revision end) or coalesce(cardinality(target.positions),0)=0 then raise exception '恢复冲突：该日期已有变动，请核对当前报表及回收内容';end if;
   select jsonb_agg(item order by pos) into restored from jsonb_array_elements(entry.items) with ordinality e(item,pos) where (pos-1)::integer=any(target.positions);
   if coalesce(jsonb_array_length(restored),0)<>cardinality(target.positions) or exists(select from jsonb_array_elements(restored)r where head.items @> jsonb_build_array(r)) then raise exception '所选项目已存在或已变化，请重新核对';end if;
   combined=head.items||restored;
  end if;
  insert into public.report_versions values(entry.user_id,entry.work_date,head.revision+1,combined,now(),auth.uid(),head.effective_submitted_at);
  if target.positions is not null and cardinality(target.positions)<jsonb_array_length(entry.items) then
   update public.report_recycle_bin set items=(select jsonb_agg(item order by pos) from jsonb_array_elements(entry.items) with ordinality e(item,pos) where not ((pos-1)::integer=any(target.positions))) where id=entry.id;
  else delete from public.report_recycle_bin where id=entry.id;end if;
  perform acf_private.cancel_conflicts(entry.user_id,entry.work_date,'管理人员已恢复报表，原申请已取消');
  perform acf_private.log_management(batch,'restore',entry.user_id,entry.work_date,restored,null);
 end loop;
end $function$;
CREATE OR REPLACE FUNCTION public.execute_catalog_cleanup(employee uuid, day date, field text, label text, fingerprint text, confirmation text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare preview jsonb; change record; batch uuid=gen_random_uuid(); live_revision integer; live_changed boolean=false;
begin
 if confirmation is distinct from '确认清理' then raise exception '需输入确认清理'; end if;
 -- Serialize with workflow RPCs, draft writes and expiry before checking the preview.
 perform 1 from acf_private.report_system_state for update;
 perform acf_private.check_generation();
 preview=public.preview_catalog_cleanup(employee,day,field,label);
 if fingerprint is distinct from preview->>'fingerprint' or (preview->>'drafts')::int+(preview->>'versions')::int+(preview->>'requests')::int+(preview->>'recycled')::int=0 then raise exception '清理范围已变化或为空，请重新预览';end if;
 select revision into live_revision from public.work_reports where user_id=employee and work_date=day;
 for change in select * from acf_private.cleanup_changes(employee,day,field,label) loop
  case change.source
  when 'drafts' then delete from public.work_drafts where id=change.key::uuid;
  when 'versions' then
   update public.report_versions set items=change.kept where user_id=employee and work_date=day and revision=change.key::integer;
   live_changed=live_changed or coalesce(change.key::integer=live_revision,false);
  when 'requests' then
   update public.report_requests set items=change.kept,status=case when status='pending' then 'cancelled' else status end,
    cancellation_reason=case when status='pending' then '关联测试资料已清理' else cancellation_reason end,
    reviewed_at=case when status='pending' then now() else reviewed_at end,reviewed_by=case when status='pending' then auth.uid() else reviewed_by end where id=change.key::uuid;
  when 'recycled' then
   if change.kept='[]' then delete from public.report_recycle_bin where id=change.key::uuid;
   else update public.report_recycle_bin set items=change.kept where id=change.key::uuid;end if;
  end case;
 end loop;
 if live_changed then
  insert into public.report_versions select user_id,work_date,revision+1,items,now(),auth.uid(),effective_submitted_at from public.report_versions where user_id=employee and work_date=day and revision=live_revision;
  perform acf_private.cancel_conflicts(employee,day,'关联测试资料已清理，请核对最新报表');
 end if;
 perform acf_private.log_management(batch,'catalog_cleanup',employee,day,'[]',concat(label,' ',(preview-'fingerprint')::text),0);
 update acf_private.report_system_state set generation=gen_random_uuid();
end $function$;
