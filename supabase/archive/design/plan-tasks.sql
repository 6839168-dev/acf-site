-- Candidate plan reminders: exact inclusive date ranges, independent from report tasks.
create table acf_private.plan_tasks (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references public.profiles(id) on delete cascade,
 requested_by uuid references public.profiles(id) on delete set null,
 period_start date not null, period_end date not null,
 task_type text not null check(task_type in ('revision','late')),
 reason text, created_at timestamptz not null default now(),
 completed_at timestamptz, cancelled_at timestamptz,
 completed_request_id uuid references public.plan_requests(id) on delete set null,
 check(period_end>=period_start),check(completed_at is null or cancelled_at is null)
);
alter table acf_private.plan_tasks enable row level security;
revoke all on acf_private.plan_tasks from public,anon,authenticated;
create unique index plan_tasks_one_open on acf_private.plan_tasks(user_id,period_start,period_end) where completed_at is null and cancelled_at is null;
create function acf_private.has_open_plan_task(employee uuid, starts date, ends date) returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from acf_private.plan_tasks t where t.user_id=employee and t.period_start=starts and t.period_end=ends and t.completed_at is null and t.cancelled_at is null)
$$;
revoke all on function acf_private.has_open_plan_task(uuid,date,date) from public,anon,authenticated;
create function public.assign_plan_tasks(employees uuid[],starts date,ends date,reason text default null) returns integer
language plpgsql security definer set search_path='' as $$
declare employee uuid; affected integer:=0; added integer; kind text;
begin
 perform acf_private.check_generation();
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_assign_tasks'),false) then raise exception '没有催办权限';end if;
 if coalesce(cardinality(employees),0)=0 or starts is null or ends is null or ends<starts then raise exception '请选择员工和有效日期范围';end if;
 for employee in select distinct e from unnest(employees) e order by e loop
  if employee is null or employee=auth.uid() or not exists(select 1 from public.task_recipients() r where r.employee_id=employee) then raise exception '没有催办权限';end if;
  perform pg_advisory_xact_lock(hashtextextended('plan:'||employee::text,0));
  kind:=case when exists(select 1 from public.plan_versions v where v.user_id=employee and v.period_start=starts and v.period_end=ends) then 'revision' else 'late' end;
  insert into acf_private.plan_tasks(user_id,requested_by,period_start,period_end,task_type,reason)
  values(employee,auth.uid(),starts,ends,kind,assign_plan_tasks.reason) on conflict do nothing;
  get diagnostics added=row_count;affected:=affected+added;
 end loop;
 return affected;
end $$;
create function public.my_plan_tasks() returns setof acf_private.plan_tasks
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_write'),false) then raise exception '没有查看权限';end if;
 return query select t.* from acf_private.plan_tasks t where t.user_id=auth.uid() and t.completed_at is null and t.cancelled_at is null order by t.period_start,t.period_end,t.id;
end $$;
create function public.plan_task_history(page_size integer default 100,page_offset integer default 0) returns setof acf_private.plan_tasks
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_assign_tasks'),false) then raise exception '没有催办权限';end if;
 if page_size is null or page_size not between 1 and 200 or page_offset is null or page_offset<0 then raise exception '查询范围无效';end if;
 return query select t.* from acf_private.plan_tasks t where (t.requested_by=auth.uid() or acf_private.allowed('admin')) and acf_private.operation_report_access('can_assign_tasks',t.user_id) order by t.created_at desc,t.id limit page_size offset page_offset;
end $$;
create function public.cancel_plan_task(task_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare subject uuid;
begin
 perform acf_private.check_generation();
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_assign_tasks'),false) then raise exception '没有催办权限';end if;
 select t.user_id into subject from acf_private.plan_tasks t where t.id=task_id and (t.requested_by=auth.uid() or acf_private.allowed('admin'));
 if not found or not acf_private.operation_report_access('can_assign_tasks',subject) then raise exception '没有催办权限';end if;
 perform pg_advisory_xact_lock(hashtextextended('plan:'||subject::text,0));
 update acf_private.plan_tasks t set cancelled_at=now() where t.id=task_id and t.completed_at is null and t.cancelled_at is null;
end $$;
revoke all on function public.assign_plan_tasks(uuid[],date,date,text),public.my_plan_tasks(),public.plan_task_history(integer,integer),public.cancel_plan_task(uuid) from public,anon;
grant execute on function public.assign_plan_tasks(uuid[],date,date,text),public.my_plan_tasks(),public.plan_task_history(integer,integer),public.cancel_plan_task(uuid) to authenticated;

create or replace function public.submit_plan_drafts(tokens uuid[]) returns integer
language plpgsql security definer set search_path='' as $$
declare employee_id uuid:=auth.uid(); g record; previous public.plan_versions%rowtype; submitted integer;
begin
 perform acf_private.check_generation();
 if employee_id is null or not coalesce(acf_private.allowed('write'),false) then raise exception '无法提交计划';end if;
 if coalesce(cardinality(tokens),0)=0 then raise exception '没有待提交草稿';end if;
 -- Serialize submissions for the same employee, including first versions.
 perform pg_advisory_xact_lock(hashtextextended('plan:'||employee_id::text,0));
 perform 1 from public.plan_drafts d where d.user_id=employee_id and d.change_token=any(tokens) order by d.id for update;
 get diagnostics submitted=row_count;
 if submitted<>cardinality(tokens) then raise exception '草稿已变化，请刷新后重试';end if;
 if exists(select 1 from public.plan_drafts d where d.user_id=employee_id and d.change_token=any(tokens) and acf_private.plan_is_overdue(d.period_end)) then raise exception '计划已超期，请申请补交或修改';end if;
 if exists(select 1 from public.plan_drafts d where d.user_id=employee_id and d.change_token=any(tokens) and acf_private.has_open_plan_task(d.user_id,d.period_start,d.period_end)) then raise exception '催办计划必须提交审批';end if;
 for g in select d.period_start,d.period_end,jsonb_agg(jsonb_build_object('content',d.content) order by d.created_at,d.id) items
 from public.plan_drafts d where d.user_id=employee_id and d.change_token=any(tokens) group by d.period_start,d.period_end order by d.period_start,d.period_end
 loop
 select v.* into previous from public.plan_versions v where v.user_id=employee_id and v.period_start=g.period_start and v.period_end=g.period_end order by v.revision desc limit 1;
 insert into public.plan_versions(user_id,period_start,period_end,revision,items,recorded_by)
 values(employee_id,g.period_start,g.period_end,coalesce(previous.revision,0)+1,coalesce(previous.items,'[]'::jsonb)||g.items,employee_id);
 end loop;
 delete from public.plan_drafts d where d.user_id=employee_id and d.change_token=any(tokens);
 return submitted;
end $$;

create or replace function public.request_plan_change(starts date, ends date, expected_revision integer, proposed jsonb, reason text default null) returns uuid
language plpgsql security definer set search_path='' as $$
declare employee_id uuid:=auth.uid(); previous public.plan_versions%rowtype; request_id uuid;
begin
 perform acf_private.check_generation();
 if employee_id is null or not coalesce(acf_private.allowed('write'),false) then raise exception '无法提交计划';end if;
 if ends is null or starts is null or ends<starts or expected_revision is null or jsonb_typeof(proposed) is distinct from 'array' then raise exception '计划内容无效';end if;
 if exists(select 1 from jsonb_array_elements(proposed) e where jsonb_typeof(e) is distinct from 'object' or jsonb_typeof(e->'content') is distinct from 'string' or length(btrim(e->>'content'))=0) then raise exception '计划内容无效';end if;
 perform pg_advisory_xact_lock(hashtextextended('plan:'||employee_id::text,0));
 select v.* into previous from public.plan_versions v where v.user_id=employee_id and v.period_start=starts and v.period_end=ends order by v.revision desc limit 1;
 if coalesce(previous.revision,0)<>expected_revision then raise exception '计划已变化，请刷新后重试';end if;
 if expected_revision=0 and ((not acf_private.plan_is_overdue(ends) and not acf_private.has_open_plan_task(employee_id,starts,ends)) or jsonb_array_length(proposed)=0) then raise exception '请直接提交计划';end if;
 if coalesce(previous.items,'[]'::jsonb)=proposed then raise exception '计划内容没有变化';end if;
 if exists(select 1 from public.plan_requests q where q.user_id=employee_id and q.period_start=starts and q.period_end=ends and q.status='pending') then raise exception '已有待审批申请';end if;
 insert into public.plan_requests(user_id,period_start,period_end,base_revision,original_items,proposed_items,reason)
 values(employee_id,starts,ends,expected_revision,coalesce(previous.items,'[]'::jsonb),proposed,request_plan_change.reason) returning id into request_id;
 return request_id;
end $$;

create or replace function public.request_plan_drafts(tokens uuid[], expected_revision integer, reason text default null) returns uuid
language plpgsql security definer set search_path='' as $plan_request$
declare employee_id uuid:=auth.uid(); selected_count integer; g record; previous public.plan_versions%rowtype; request_id uuid;
begin
 perform acf_private.check_generation();
 if employee_id is null or not coalesce(acf_private.allowed('write'),false) then raise exception '无法提交计划';end if;
 if coalesce(cardinality(tokens),0)=0 then raise exception '没有待提交草稿';end if;
 perform pg_advisory_xact_lock(hashtextextended('plan:'||employee_id::text,0));
 perform 1 from public.plan_drafts d where d.user_id=employee_id and d.change_token=any(tokens) order by d.id for update;
 get diagnostics selected_count=row_count;
 if selected_count<>cardinality(tokens) then raise exception '草稿已变化，请刷新后重试';end if;
 if (select count(*) from (select distinct d.period_start,d.period_end from public.plan_drafts d where d.user_id=employee_id and d.change_token=any(tokens)) periods)<>1 then raise exception '请选择同一周期的草稿';end if;
 select d.period_start,d.period_end,jsonb_agg(jsonb_build_object('content',d.content) order by d.created_at,d.id) items into strict g
 from public.plan_drafts d where d.user_id=employee_id and d.change_token=any(tokens) group by d.period_start,d.period_end;
 if not acf_private.plan_is_overdue(g.period_end) and not acf_private.has_open_plan_task(employee_id,g.period_start,g.period_end) then raise exception '请直接提交计划';end if;
 select v.* into previous from public.plan_versions v where v.user_id=employee_id and v.period_start=g.period_start and v.period_end=g.period_end order by v.revision desc limit 1;
 request_id:=public.request_plan_change(g.period_start,g.period_end,expected_revision,coalesce(previous.items,'[]'::jsonb)||g.items,reason);
 delete from public.plan_drafts d where d.user_id=employee_id and d.change_token=any(tokens);
 return request_id;
end $plan_request$;

create or replace function public.decide_plan_request(request_id uuid, decision text, note text default null) returns void
language plpgsql security definer set search_path='' as $$
declare q public.plan_requests%rowtype; current_revision integer;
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
  select coalesce(max(v.revision),0) into current_revision from public.plan_versions v where v.user_id=q.user_id and v.period_start=q.period_start and v.period_end=q.period_end;
  if current_revision<>q.base_revision then raise exception '计划已变化，请退回申请';end if;
  insert into public.plan_versions(user_id,period_start,period_end,revision,items,recorded_by)
  values(q.user_id,q.period_start,q.period_end,current_revision+1,q.proposed_items,auth.uid());
  update acf_private.plan_tasks t set completed_at=now(),completed_request_id=q.id where t.user_id=q.user_id and t.period_start=q.period_start and t.period_end=q.period_end and t.completed_at is null and t.cancelled_at is null;
 end if;
 update public.plan_requests set status=decision,reviewed_by=auth.uid(),reviewed_at=now(),review_note=note where id=request_id;
end $$;
