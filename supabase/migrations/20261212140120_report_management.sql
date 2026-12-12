alter table public.profiles add column can_manage_reports boolean not null default false;
alter table public.report_requests add column cancellation_reason text;
alter table public.report_versions drop constraint report_versions_items_check;
alter table public.report_versions add check(jsonb_typeof(items)='array');
create or replace view public.work_reports with(security_invoker=true) as
select * from (select distinct on(user_id,work_date) * from public.report_versions order by user_id,work_date,revision desc) head where items<>'[]'::jsonb;

create table acf_private.report_system_state (singleton boolean primary key default true check(singleton),generation uuid not null default gen_random_uuid());
insert into acf_private.report_system_state default values;
create function public.report_generation() returns uuid language sql stable security definer set search_path='' as $$
 select generation from acf_private.report_system_state where acf_private.allowed('active')
$$;
create function acf_private.check_generation() returns void language plpgsql security definer set search_path='' as $$
declare current_generation uuid;
begin
 select generation into strict current_generation from acf_private.report_system_state for share;
 if (nullif(current_setting('request.headers',true),'')::jsonb->>'x-report-generation') is distinct from current_generation::text then raise exception '报表系统已重置或页面版本已更新，请重新打开页面';end if;
end $$;
create function acf_private.guard_draft_generation() returns trigger language plpgsql set search_path='' as $$
begin perform acf_private.check_generation();return null;end $$;
create trigger guard_draft_generation before insert or update or delete on public.work_drafts for each statement execute function acf_private.guard_draft_generation();
create function acf_private.can_manage_reports(employee uuid) returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.allowed('admin') or (acf_private.allowed('leader') and acf_private.manages(employee) and exists(select from public.profiles where id=auth.uid() and can_manage_reports))
$$;
create table public.report_recycle_bin(
 id uuid primary key default gen_random_uuid(),user_id uuid not null references public.profiles,work_date date not null,deletion_revision integer not null,
 items jsonb not null,deleted_at timestamptz not null default now(),deleted_by uuid not null references public.profiles,deleted_by_name text not null,deletion_reason text,unique(user_id,work_date,deletion_revision));
create index recycle_expiry on public.report_recycle_bin(deleted_at);
create table public.report_management_logs(
 id bigint generated always as identity primary key,batch_id uuid not null,occurred_at timestamptz not null default now(),actor_id uuid,actor_name text not null,
 operation text not null,user_id uuid,employee_name text,work_date date,report_count integer not null,item_count integer not null,total_hours numeric not null,reason text,result text not null default 'success');
create index management_log_employee_time on public.report_management_logs(user_id,occurred_at desc);
create index management_log_batch on public.report_management_logs(batch_id);
alter table public.report_recycle_bin enable row level security;
alter table public.report_management_logs enable row level security;
create policy recycle_scope on public.report_recycle_bin for select to authenticated using(acf_private.can_manage_reports(user_id) and deleted_at>now()-interval '30 days');
create policy management_log_scope on public.report_management_logs for select to authenticated using(acf_private.can_manage_reports(user_id));
revoke all on public.report_management_logs,public.report_recycle_bin from public,anon,authenticated;
grant select on public.report_management_logs,public.report_recycle_bin to authenticated;
create function acf_private.log_management(batch uuid,operation text,employee uuid,day date,items jsonb,reason text,report_count integer default 1) returns void language sql set search_path='' as $$
 insert into public.report_management_logs(batch_id,actor_id,actor_name,operation,user_id,employee_name,work_date,report_count,item_count,total_hours,reason)
 select batch,auth.uid(),coalesce((select display_name from public.profiles where id=auth.uid()),'系统'),operation,employee,(select display_name from public.profiles where id=employee),day,report_count,jsonb_array_length(items),coalesce((select sum((item->>'hours')::numeric) from jsonb_array_elements(items)item),0),nullif(trim(reason),'')
$$;
create function acf_private.audit_management_permission() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if (new.is_leader and new.can_manage_reports) is distinct from (old.is_leader and old.can_manage_reports) or new.can_manage_reports<>old.can_manage_reports then
 perform acf_private.log_management(gen_random_uuid(),case when new.can_manage_reports then 'grant_management' else 'revoke_management' end,new.id,null,'[]',null,0);end if;return new;
end $$;
create trigger audit_management_permission after update of can_manage_reports,is_leader on public.profiles for each row execute function acf_private.audit_management_permission();
create function acf_private.cancel_conflicts(employee uuid,day date,explanation text) returns void language sql set search_path='' as $$
 update public.report_requests set status='cancelled',cancellation_reason=explanation,reviewed_at=now(),reviewed_by=auth.uid() where user_id=employee and work_date=day and status='pending'
$$;
create function public.delete_work_reports(targets jsonb,reason text,scope_action text) returns void language plpgsql security definer set search_path='' as $$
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
  insert into public.report_versions values(report.user_id,report.work_date,report.revision+1,remaining,now(),auth.uid());
  insert into public.report_recycle_bin(user_id,work_date,deletion_revision,items,deleted_by,deleted_by_name,deletion_reason) values(report.user_id,report.work_date,report.revision+1,removed,auth.uid(),(select display_name from public.profiles where id=auth.uid()),nullif(trim(reason),''));
  perform acf_private.cancel_conflicts(report.user_id,report.work_date,'报表已由管理人员删除或调整，原申请已取消');
  perform acf_private.log_management(batch,operation,report.user_id,report.work_date,removed,reason);
 end loop;
end $$;
create function public.restore_work_reports(targets jsonb) returns void language plpgsql security definer set search_path='' as $$
declare target record;entry public.report_recycle_bin;head public.report_versions;restored jsonb;combined jsonb;batch uuid:=gen_random_uuid();
begin
 perform acf_private.check_generation();
 if jsonb_typeof(targets) is distinct from 'array' or jsonb_array_length(targets)=0 then raise exception '请选择回收记录';end if;
 for target in select t.* from jsonb_to_recordset(targets)t(id uuid,expected_revision integer,positions integer[]) left join public.report_recycle_bin b on b.id=t.id order by b.user_id,b.work_date,b.deletion_revision desc loop
  select * into entry from public.report_recycle_bin where id=target.id and deleted_at>now()-interval '30 days';
  if not found or not acf_private.can_manage_reports(entry.user_id) then raise exception '无权恢复或记录已失效';end if;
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
  insert into public.report_versions values(entry.user_id,entry.work_date,head.revision+1,combined,now(),auth.uid());
  if target.positions is not null and cardinality(target.positions)<jsonb_array_length(entry.items) then
   update public.report_recycle_bin set items=(select jsonb_agg(item order by pos) from jsonb_array_elements(entry.items) with ordinality e(item,pos) where not ((pos-1)::integer=any(target.positions))) where id=entry.id;
  else delete from public.report_recycle_bin where id=entry.id;end if;
  perform acf_private.cancel_conflicts(entry.user_id,entry.work_date,'管理人员已恢复报表，原申请已取消');
  perform acf_private.log_management(batch,'restore',entry.user_id,entry.work_date,restored,null);
 end loop;
end $$;
create function acf_private.purge_entries(ids uuid[],operation text) returns integer language plpgsql set search_path='' as $$
declare entry public.report_recycle_bin;batch uuid:=gen_random_uuid();n integer:=0;
begin
 for entry in delete from public.report_recycle_bin where id=any(ids) returning * loop
 perform acf_private.log_management(batch,operation,entry.user_id,entry.work_date,entry.items,null);n=n+1;end loop;return n;
end $$;
create function public.purge_work_reports(ids uuid[],clear_bin boolean) returns void language plpgsql security definer set search_path='' as $$
begin
 perform acf_private.check_generation();
 if not acf_private.allowed('admin') or coalesce(cardinality(ids),0)=0 then raise exception '需要管理员权限并选择回收记录';end if;
 if acf_private.purge_entries(ids,case when clear_bin then 'clear_bin' else 'purge' end)<>cardinality(ids) then raise exception '回收站已变化，请刷新';end if;
end $$;
create function acf_private.purge_expired_reports() returns integer language plpgsql security definer set search_path='' as $$
begin perform 1 from acf_private.report_system_state for share;
 return acf_private.purge_entries(array(select id from public.report_recycle_bin where deleted_at<=now()-interval '30 days'),'expire');
end $$;
create extension if not exists pg_cron;
select cron.schedule('acf-expire-report-recycle-bin','17 * * * *','select acf_private.purge_expired_reports()');

create table acf_private.reset_challenges(actor_id uuid primary key,challenge uuid not null default gen_random_uuid(),session_id uuid not null,issued_at timestamptz not null default clock_timestamp(),counts jsonb not null,generation uuid not null);
revoke all on acf_private.reset_challenges,acf_private.report_system_state from public,anon,authenticated;
create function acf_private.report_counts() returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('reports',count(*),'items',coalesce(sum(jsonb_array_length(items)),0),'hours',coalesce(sum((select sum((i->>'hours')::numeric) from jsonb_array_elements(items)i)),0),
 'drafts',(select count(*) from public.work_drafts),'requests',(select count(*) from public.report_requests),'tasks',(select count(*) from public.report_tasks),'versions',(select count(*) from public.report_versions),'recycled',(select count(*) from public.report_recycle_bin)) from public.work_reports
$$;
create function public.preview_report_reset() returns jsonb language plpgsql security definer set search_path='' as $$
declare ticket acf_private.reset_challenges;
begin
 perform acf_private.check_generation();
 if not acf_private.allowed('admin') then raise exception '仅管理员可重置';end if;
 insert into acf_private.reset_challenges(actor_id,session_id,counts,generation) values(auth.uid(),(auth.jwt()->>'session_id')::uuid,acf_private.report_counts(),public.report_generation())
 on conflict(actor_id) do update set session_id=excluded.session_id,issued_at=excluded.issued_at,challenge=excluded.challenge,counts=excluded.counts,generation=excluded.generation returning * into ticket;
 return jsonb_build_object('challenge',ticket.challenge,'counts',ticket.counts);
end $$;
create function public.reset_report_system(challenge_id uuid,confirmation text) returns void language plpgsql security definer set search_path='' as $$
declare ticket acf_private.reset_challenges;generation_before uuid;batch uuid:=gen_random_uuid();report public.report_versions;
begin
 if not acf_private.allowed('admin') or confirmation is distinct from '确认重置' then raise exception '需要管理员确认重置';end if;
 select generation into generation_before from acf_private.report_system_state for update;
 select * into ticket from acf_private.reset_challenges where actor_id=auth.uid() and challenge=challenge_id for update;
 if not found or ticket.generation<>generation_before or ticket.issued_at<clock_timestamp()-interval '5 minutes' or
 (auth.jwt()->>'session_id')::uuid is not distinct from ticket.session_id or not exists(select from jsonb_array_elements(auth.jwt()->'amr') method where method->>'method'='password' and (method->>'timestamp')::bigint>=floor(extract(epoch from ticket.issued_at))) then raise exception '请重新验证管理员身份';end if;
 if ticket.counts<>acf_private.report_counts() then raise exception '数据数量发生变化，请重新确认重置范围';end if;
 perform acf_private.check_generation();
 for report in select * from public.work_reports loop perform acf_private.log_management(batch,'reset',report.user_id,report.work_date,report.items,null);end loop;
 perform acf_private.log_management(batch,'reset_system',null,null,'[]',null,0);
 delete from public.work_drafts;delete from public.report_requests;delete from public.report_tasks;delete from public.report_recycle_bin;delete from public.report_versions;delete from acf_private.reset_challenges;
 update acf_private.report_system_state set generation=gen_random_uuid();
end $$;

create or replace function public.submit_work_reports(tokens uuid[]) returns void language plpgsql security definer set search_path='' as $$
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
  insert into public.report_versions values(auth.uid(),batch.work_date,coalesce(current_report.revision,0)+1,coalesce(current_report.items,'[]')||batch.items,now(),auth.uid());
 end loop;
end $$;

create or replace function public.request_report_change(target_date date, expected_revision integer, proposed_items jsonb, reason text, tokens uuid[]) returns uuid
language plpgsql security definer set search_path='' as $$
declare current_report public.report_versions; request_id uuid;
begin
 perform acf_private.check_generation();
 if not acf_private.allowed('write') or target_date is null or target_date>acf_private.factory_today() then raise exception '无法申请该日期'; end if;
 perform 1 from public.profiles where id=auth.uid() for update;
 select * into current_report from public.work_reports where user_id=auth.uid() and work_date=target_date;
 if expected_revision is distinct from coalesce(current_report.revision,0) then raise exception '报表版本已更新，请重新打开'; end if;
 perform acf_private.validate_items(proposed_items);
 perform acf_private.take_drafts(tokens,target_date);
 insert into public.report_requests(user_id,work_date,base_revision,items,request_reason) values(auth.uid(),target_date,expected_revision,proposed_items,nullif(trim(reason),'')) returning id into request_id;
 return request_id;
end $$;

create or replace function public.decide_report_request(request_id uuid,decision text,reason text default null) returns void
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
   insert into public.report_versions values(application.user_id,application.work_date,latest+1,application.items,now(),auth.uid());
   update public.report_tasks set completed_at=now() where user_id=application.user_id and work_date=application.work_date and completed_at is null;
 end if;
 update public.report_requests set status=decision,reviewed_by=auth.uid(),reviewed_at=now(),return_reason=case when decision='returned' then nullif(trim(reason),'') end where id=request_id;
end $$;

create or replace function public.assign_report_tasks(employee uuid,dates date[],reason text) returns void language plpgsql security definer set search_path='' as $$
begin
 perform acf_private.check_generation();
 if not acf_private.can_review(employee) or coalesce(cardinality(dates),0)=0 or exists(select from unnest(dates) d where d is null or d>acf_private.factory_today()) then raise exception '无法发送该任务'; end if;
 insert into public.report_tasks(user_id,work_date,requested_by,reason) select distinct employee,d,auth.uid(),nullif(trim(reason),'') from unnest(dates) d
 on conflict(user_id,work_date) where completed_at is null do update set reason=excluded.reason,requested_by=excluded.requested_by;
end $$;

revoke all on all functions in schema acf_private from public,anon,authenticated;
grant execute on function acf_private.factory_today(),acf_private.allowed(text),acf_private.manages(uuid),acf_private.can_review(uuid),acf_private.can_manage_reports(uuid),acf_private.check_generation() to authenticated;
revoke all on function public.report_generation(),public.delete_work_reports(jsonb,text,text),public.restore_work_reports(jsonb),public.purge_work_reports(uuid[],boolean),public.preview_report_reset(),public.reset_report_system(uuid,text) from public,anon,authenticated;
grant execute on function public.report_generation(),public.delete_work_reports(jsonb,text,text),public.restore_work_reports(jsonb),public.purge_work_reports(uuid[],boolean),public.preview_report_reset(),public.reset_report_system(uuid,text) to authenticated;
