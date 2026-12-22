-- Candidate only: install after plan-tasks.sql (before plan-employee-data.sql,
-- whose removal contract covers this bin) in an isolated database. Plan recycle bin mirrors the work-report recycle
-- pattern: deleting a formal plan appends a new version with the removed
-- items taken out and parks the removed items in the bin for 30 days;
-- restore appends another version, purge/expire scrub historical snapshots,
-- and every step is written to the shared management log. The same
-- capabilities gate both sides (can_manage_reports deletes,
-- can_restore_reports views/restores, can_purge_reports purges, and only an
-- administrator may empty the whole bin).
create table public.plan_recycle_bin(
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references public.profiles(id),
 period_start date not null,
 period_end date not null,
 deletion_revision integer not null check(deletion_revision>0),
 items jsonb not null check(jsonb_typeof(items)='array' and jsonb_array_length(items)>0),
 deleted_at timestamptz not null default now(),
 -- Historical actor UUID, not an ownership relation (same as report bin).
 deleted_by uuid not null,
 deleted_by_name text not null,
 deletion_reason text,
 check(period_end>=period_start),
 unique(user_id,period_start,period_end,deletion_revision)
);
create index plan_recycle_expiry on public.plan_recycle_bin(deleted_at);
alter table public.plan_recycle_bin enable row level security;
create policy plan_recycle_scope on public.plan_recycle_bin for select to authenticated
 using(acf_private.report_access('can_restore_reports',user_id) and deleted_at>now()-interval '30 days');
-- Match the restrictive owner-session policies installed for older tables.
-- Installed after owner-email-change.sql this adds the policy itself;
-- installed before it, that file's loop over RLS tables adds it instead.
do $$
begin
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
           where n.nspname='acf_private' and p.proname='owner_session_current')
 and not exists(select 1 from pg_policies
                where schemaname='public' and tablename='plan_recycle_bin'
                and policyname='owner_session_current') then
  execute 'create policy owner_session_current on public.plan_recycle_bin as restrictive for all to authenticated using (acf_private.owner_session_current()) with check (acf_private.owner_session_current())';
 end if;
end $$;
revoke all on public.plan_recycle_bin from public,anon,authenticated;
grant select on public.plan_recycle_bin to authenticated;

-- The effective plan of a period is its latest version, and an empty latest
-- version means the plan was deleted (same convention as work_reports).
create or replace function public.my_plan_versions(from_date date, to_date date, page_size integer default 1000, page_offset integer default 0)
returns setof public.plan_versions
language plpgsql stable security definer set search_path='' as $personal_plan$
begin
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_write'),false) then raise exception '没有查看权限';end if;
 if from_date is null or to_date is null or from_date>to_date or to_date-from_date>366 or page_size is null or page_size not between 1 and 1000 or page_offset is null or page_offset<0 then raise exception '查询日期范围无效';end if;
 return query select latest.* from (
  select distinct on (v.period_start,v.period_end) v.*
  from public.plan_versions v
  where v.user_id=auth.uid() and v.period_start<=to_date and v.period_end>=from_date
  order by v.period_start desc,v.period_end desc,v.revision desc
 ) latest where latest.items<>'[]'::jsonb
 order by latest.period_start desc,latest.period_end desc
 limit page_size offset page_offset;
end $personal_plan$;
revoke all on function public.my_plan_versions(date,date,integer,integer) from public,anon;
grant execute on function public.my_plan_versions(date,date,integer,integer) to authenticated;

create or replace function public.team_plan_versions(from_date date, to_date date, employee_filter uuid default null, page_size integer default 100, page_offset integer default 0)
returns setof public.plan_versions
language plpgsql stable security definer set search_path='' as $team_plan$
begin
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_view_team_reports'),false) then raise exception '没有查看权限';end if;
 if from_date is null or to_date is null or from_date>to_date or to_date-from_date>366 or page_size is null or page_size not between 1 and 200 or page_offset is null or page_offset<0 then raise exception '查询范围无效';end if;
 return query select latest.* from (
  select distinct on (v.user_id,v.period_start,v.period_end) v.*
  from public.plan_versions v
  where v.period_start<=to_date and v.period_end>=from_date
  and (employee_filter is null or v.user_id=employee_filter)
  and acf_private.operation_report_access('can_view_team_reports',v.user_id)
  order by v.user_id,v.period_start,v.period_end,v.revision desc
 ) latest where latest.items<>'[]'::jsonb
 order by latest.period_start desc,latest.period_end desc,latest.user_id
 limit page_size offset page_offset;
end $team_plan$;

-- Team plan Excel export needs the export capability on top of team view,
-- exactly like exportable_work_reports; periods intersect the query range
-- and are never split. Oldest period first for Excel.
create function public.exportable_plan_versions(from_date date, to_date date, employee_filter uuid default null, page_size integer default 200, page_offset integer default 0)
returns setof public.plan_versions
language plpgsql stable security definer set search_path='' as $export_plan$
begin
 if auth.uid() is null
  or not coalesce(acf_private.operation_allowed('can_view_team_reports'),false)
  or not coalesce(acf_private.operation_allowed('can_export_reports'),false)
 then raise exception '没有导出权限';end if;
 if from_date is null or to_date is null or from_date>to_date or to_date-from_date>366 or page_size is null or page_size not between 1 and 200 or page_offset is null or page_offset<0 then raise exception '查询范围无效';end if;
 return query select latest.* from (
  select distinct on (v.user_id,v.period_start,v.period_end) v.*
  from public.plan_versions v
  where v.period_start<=to_date and v.period_end>=from_date
  and (employee_filter is null or v.user_id=employee_filter)
  and acf_private.operation_report_access('can_view_team_reports',v.user_id)
  and acf_private.operation_report_access('can_export_reports',v.user_id)
  order by v.user_id,v.period_start,v.period_end,v.revision desc
 ) latest where latest.items<>'[]'::jsonb
 order by latest.period_start,latest.period_end,latest.user_id
 limit page_size offset page_offset;
end $export_plan$;
revoke all on function public.exportable_plan_versions(date,date,uuid,integer,integer) from public,anon;
grant execute on function public.exportable_plan_versions(date,date,uuid,integer,integer) to authenticated;

-- Formal plans a manager may delete, mirroring manageable_work_reports.
create function public.manageable_plan_versions()
returns setof public.plan_versions
language sql stable security definer set search_path='' as $$
 select latest.* from (
  select distinct on (v.user_id,v.period_start,v.period_end) v.*
  from public.plan_versions v
  where acf_private.report_access('can_manage_reports',v.user_id)
  order by v.user_id,v.period_start,v.period_end,v.revision desc
 ) latest where latest.items<>'[]'::jsonb
$$;
revoke all on function public.manageable_plan_versions() from public,anon;
grant execute on function public.manageable_plan_versions() to authenticated;

-- A deleted (empty) head has effective revision 0 for change requests, the
-- same convention request_report_change uses through the work_reports view.
create or replace function public.request_plan_change(starts date, ends date, expected_revision integer, proposed jsonb, reason text default null) returns uuid
language plpgsql security definer set search_path='' as $$
declare employee_id uuid:=auth.uid(); previous public.plan_versions%rowtype; effective_revision integer; request_id uuid;
begin
 perform acf_private.check_generation();
 if employee_id is null or not coalesce(acf_private.allowed('write'),false) then raise exception '无法提交计划';end if;
 if ends is null or starts is null or ends<starts or expected_revision is null or jsonb_typeof(proposed) is distinct from 'array' then raise exception '计划内容无效';end if;
 if exists(select 1 from jsonb_array_elements(proposed) e where jsonb_typeof(e) is distinct from 'object' or jsonb_typeof(e->'content') is distinct from 'string' or length(btrim(e->>'content'))=0) then raise exception '计划内容无效';end if;
 perform pg_advisory_xact_lock(hashtextextended('plan:'||employee_id::text,0));
 select v.* into previous from public.plan_versions v where v.user_id=employee_id and v.period_start=starts and v.period_end=ends order by v.revision desc limit 1;
 effective_revision:=case when previous.items='[]'::jsonb then 0 else coalesce(previous.revision,0) end;
 if effective_revision<>expected_revision then raise exception '计划已变化，请刷新后重试';end if;
 if expected_revision=0 and ((not acf_private.plan_is_overdue(ends) and not acf_private.has_open_plan_task(employee_id,starts,ends)) or jsonb_array_length(proposed)=0) then raise exception '请直接提交计划';end if;
 if coalesce(previous.items,'[]'::jsonb)=proposed then raise exception '计划内容没有变化';end if;
 if exists(select 1 from public.plan_requests q where q.user_id=employee_id and q.period_start=starts and q.period_end=ends and q.status='pending') then raise exception '已有待审批申请';end if;
 insert into public.plan_requests(user_id,period_start,period_end,base_revision,original_items,proposed_items,reason)
 values(employee_id,starts,ends,expected_revision,coalesce(previous.items,'[]'::jsonb),proposed,request_plan_change.reason) returning id into request_id;
 return request_id;
end $$;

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
end $$;

-- Reminder kind follows the effective plan: a deleted plan is a late plan.
create or replace function public.assign_plan_tasks(employees uuid[],starts date,ends date,reason text default null) returns integer
language plpgsql security definer set search_path='' as $$
declare employee uuid; affected integer:=0; added integer; kind text;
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
 end loop;
 return affected;
end $$;

create function acf_private.cancel_plan_conflicts(employee uuid,starts date,ends date) returns void
language sql set search_path='' as $$
 update public.plan_requests set status='cancelled',reviewed_at=now(),reviewed_by=auth.uid()
 where user_id=employee and period_start=starts and period_end=ends and status='pending'
$$;
revoke all on function acf_private.cancel_plan_conflicts(uuid,date,date) from public,anon,authenticated;

create function public.delete_plan_reports(targets jsonb,reason text,scope_action text) returns void
language plpgsql security definer set search_path='' as $$
declare target record; plan public.plan_versions; removed jsonb; remaining jsonb; batch uuid:=gen_random_uuid(); operation text;
begin
 perform acf_private.check_generation();
 if jsonb_typeof(targets) is distinct from 'array' or jsonb_array_length(targets)=0 or scope_action is null or scope_action not in ('selection','scope') then raise exception '请选择计划';end if;
 for target in select * from jsonb_to_recordset(targets)t(user_id uuid,period_start date,period_end date,revision integer,item_index integer) order by user_id,period_start,period_end loop
  if not acf_private.report_access('can_manage_reports',target.user_id) then raise exception '没有该员工的计划管理权限';end if;
  perform pg_advisory_xact_lock(hashtextextended('plan:'||target.user_id::text,0));
  perform 1 from public.profiles where id=target.user_id for update;
  select v.* into plan from public.plan_versions v where v.user_id=target.user_id and v.period_start=target.period_start and v.period_end=target.period_end order by v.revision desc limit 1;
  if not found or plan.items='[]'::jsonb or plan.revision is distinct from target.revision then raise exception '计划已变化，请刷新并重新确认';end if;
  if target.item_index is null then removed=plan.items;remaining='[]'::jsonb;
  else
   if target.item_index<0 or target.item_index>=jsonb_array_length(plan.items) then raise exception '计划项目已变化';end if;
   removed=jsonb_build_array(plan.items->target.item_index);remaining=plan.items-target.item_index;
  end if;
  operation=case when target.item_index is not null then 'plan_delete_item' when scope_action='scope' then 'plan_clear_scope' when jsonb_array_length(targets)>1 then 'plan_delete_batch' else 'plan_delete' end;
  insert into public.plan_versions(user_id,period_start,period_end,revision,items,recorded_by)
  values(plan.user_id,plan.period_start,plan.period_end,plan.revision+1,remaining,auth.uid());
  insert into public.plan_recycle_bin(user_id,period_start,period_end,deletion_revision,items,deleted_by,deleted_by_name,deletion_reason)
  values(plan.user_id,plan.period_start,plan.period_end,plan.revision+1,removed,auth.uid(),
   (select display_name from public.profiles where id=auth.uid()),nullif(trim(reason),''));
  perform acf_private.cancel_plan_conflicts(plan.user_id,plan.period_start,plan.period_end);
  perform acf_private.log_management(batch,operation,plan.user_id,plan.period_start,removed,reason);
 end loop;
end $$;

create function public.restore_current_plan(entry_id uuid) returns setof public.plan_versions
language sql stable security definer set search_path='' as $$
 select latest.* from public.plan_recycle_bin b
 join lateral (
  select distinct on (v.period_start,v.period_end) v.* from public.plan_versions v
  where v.user_id=b.user_id and v.period_start=b.period_start and v.period_end=b.period_end
  order by v.period_start,v.period_end,v.revision desc
 ) latest on latest.items<>'[]'::jsonb
 where b.id=entry_id and b.deleted_at>now()-interval '30 days'
 and acf_private.report_access('can_restore_reports',b.user_id)
$$;
revoke all on function public.restore_current_plan(uuid) from public,anon;
grant execute on function public.restore_current_plan(uuid) to authenticated;

create function public.restore_plan_reports(targets jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare target record; entry public.plan_recycle_bin; head public.plan_versions; restored jsonb; combined jsonb; batch uuid:=gen_random_uuid();
begin
 perform acf_private.check_generation();
 if jsonb_typeof(targets) is distinct from 'array' or jsonb_array_length(targets)=0 then raise exception '请选择回收记录';end if;
 for target in select t.* from jsonb_to_recordset(targets)t(id uuid,expected_revision integer,positions integer[])
  left join public.plan_recycle_bin b on b.id=t.id
  order by b.user_id,b.period_start,b.period_end,b.deletion_revision desc loop
  select * into entry from public.plan_recycle_bin where id=target.id and deleted_at>now()-interval '30 days';
  if not found or not acf_private.report_access('can_restore_reports',entry.user_id) then raise exception '无权恢复或记录已失效';end if;
  perform pg_advisory_xact_lock(hashtextextended('plan:'||entry.user_id::text,0));
  perform 1 from public.profiles where id=entry.user_id for update;
  select * into entry from public.plan_recycle_bin where id=target.id for update;
  if not found then raise exception '回收记录已处理';end if;
  select * into strict head from public.plan_versions
   where user_id=entry.user_id and period_start=entry.period_start and period_end=entry.period_end
   order by revision desc limit 1;
  if head.revision=entry.deletion_revision and target.positions is null then
   select items into strict combined from public.plan_versions
    where user_id=entry.user_id and period_start=entry.period_start and period_end=entry.period_end
    and revision=entry.deletion_revision-1;
   restored=entry.items;
  else
   if target.expected_revision is distinct from (case when head.items='[]'::jsonb then 0 else head.revision end)
    or coalesce(cardinality(target.positions),0)=0
   then raise exception '恢复冲突：该计划已有变动，请核对当前计划及回收内容';end if;
   select jsonb_agg(item order by pos) into restored
    from jsonb_array_elements(entry.items) with ordinality e(item,pos)
    where (pos-1)::integer=any(target.positions);
   if coalesce(jsonb_array_length(restored),0)<>cardinality(target.positions)
    or exists(select from jsonb_array_elements(restored) r where head.items @> jsonb_build_array(r))
   then raise exception '所选项目已存在或已变化，请重新核对';end if;
   combined=head.items||restored;
  end if;
  insert into public.plan_versions(user_id,period_start,period_end,revision,items,recorded_by)
  values(entry.user_id,entry.period_start,entry.period_end,head.revision+1,combined,auth.uid());
  if target.positions is not null and cardinality(target.positions)<jsonb_array_length(entry.items) then
   update public.plan_recycle_bin
    set items=(select jsonb_agg(item order by pos) from jsonb_array_elements(entry.items) with ordinality e(item,pos)
               where not ((pos-1)::integer=any(target.positions)))
    where id=entry.id;
  else delete from public.plan_recycle_bin where id=entry.id;end if;
  perform acf_private.cancel_plan_conflicts(entry.user_id,entry.period_start,entry.period_end);
  perform acf_private.log_management(batch,'plan_restore',entry.user_id,entry.period_start,restored,null);
 end loop;
end $$;

-- Plan items carry no item_id; identity is the whole item object, exactly
-- like work items without an item_id.
create function acf_private.without_purged_plan_items(snapshot jsonb,removed jsonb)
returns jsonb language sql immutable strict set search_path='' as $$
 select coalesce(jsonb_agg(e.item order by e.pos),'[]'::jsonb)
 from jsonb_array_elements(snapshot) with ordinality e(item,pos)
 where not exists(select from jsonb_array_elements(removed) r(item) where r.item=e.item)
$$;
revoke all on function acf_private.without_purged_plan_items(jsonb,jsonb) from public,anon,authenticated;

-- Mirror of purge_entries for plans: only explicitly selected or expired
-- entries, historical snapshots scrubbed of items that survive nowhere else.
create function acf_private.purge_plan_entries(ids uuid[],operation text) returns integer
language plpgsql set search_path='' as $$
declare candidate record; entry public.plan_recycle_bin; head public.plan_versions;
 removed jsonb; batch uuid:=gen_random_uuid(); n integer:=0;
begin
 for candidate in select id,user_id from public.plan_recycle_bin where id=any(ids)
                  order by user_id,period_start,period_end,deletion_revision loop
  perform pg_advisory_xact_lock(hashtextextended('plan:'||candidate.user_id::text,0));
  perform 1 from public.profiles where id=candidate.user_id for update;
  delete from public.plan_recycle_bin where id=candidate.id returning * into entry;
  if not found then continue;end if;
  select * into strict head from public.plan_versions
   where user_id=entry.user_id and period_start=entry.period_start and period_end=entry.period_end
   order by revision desc limit 1;
  select coalesce(jsonb_agg(item),'[]'::jsonb) into removed
   from jsonb_array_elements(entry.items) item
   where not exists(select from jsonb_array_elements(head.items) live where live=item)
   and not exists(select from public.plan_recycle_bin b
                  cross join lateral jsonb_array_elements(b.items) other
                  where b.user_id=entry.user_id and b.period_start=entry.period_start
                  and b.period_end=entry.period_end and other=item);
  if removed<>'[]'::jsonb then
   update public.plan_versions v set items=acf_private.without_purged_plan_items(v.items,removed)
   where v.user_id=entry.user_id and v.period_start=entry.period_start and v.period_end=entry.period_end
     and v.revision<head.revision
     and exists(select from jsonb_array_elements(v.items) x
                join jsonb_array_elements(removed) y on y=x);
   update public.plan_requests r
    set original_items=acf_private.without_purged_plan_items(r.original_items,removed),
        proposed_items=acf_private.without_purged_plan_items(r.proposed_items,removed),
        -- Expiry runs without an actor; a pending request then stays
        -- pending (its base revision no longer matches, so approval is
        -- refused) instead of violating the reviewed-by constraint.
        status=case when r.status='pending' and auth.uid() is not null then 'cancelled' else r.status end,
        reviewed_at=case when r.status='pending' and auth.uid() is not null then now() else r.reviewed_at end,
        reviewed_by=case when r.status='pending' and auth.uid() is not null then auth.uid() else r.reviewed_by end
   where r.user_id=entry.user_id and r.period_start=entry.period_start and r.period_end=entry.period_end
     and (exists(select from jsonb_array_elements(r.original_items) x
                 join jsonb_array_elements(removed) y on y=x)
       or exists(select from jsonb_array_elements(r.proposed_items) x
                 join jsonb_array_elements(removed) y on y=x));
  end if;
  if head.items='[]'::jsonb and not exists(
   select from public.plan_recycle_bin b
   where b.user_id=entry.user_id and b.period_start=entry.period_start and b.period_end=entry.period_end
  ) then
   update public.plan_versions v set items='[]'::jsonb
   where v.user_id=entry.user_id and v.period_start=entry.period_start and v.period_end=entry.period_end
     and v.revision<head.revision and v.items<>'[]'::jsonb;
   update public.plan_requests r set original_items='[]'::jsonb,proposed_items='[]'::jsonb
   where r.user_id=entry.user_id and r.period_start=entry.period_start and r.period_end=entry.period_end
     and r.status<>'pending' and r.requested_at<=head.recorded_at
     and (r.original_items<>'[]'::jsonb or r.proposed_items<>'[]'::jsonb);
  end if;
  perform acf_private.log_management(batch,operation,entry.user_id,entry.period_start,entry.items,null);
  n=n+1;
 end loop;
 return n;
end $$;
revoke all on function acf_private.purge_plan_entries(uuid[],text) from public,anon,authenticated;

create function public.purgeable_plan_recycle_entries()
returns table(id uuid,user_id uuid,employee_name text,period_start date,period_end date,items jsonb,deleted_at timestamptz)
language sql stable security definer set search_path='' as $$
 select b.id,b.user_id,p.display_name,b.period_start,b.period_end,b.items,b.deleted_at
 from public.plan_recycle_bin b join public.profiles p on p.id=b.user_id
 where acf_private.report_access('can_purge_reports',b.user_id)
 and b.deleted_at>now()-interval '30 days'
$$;
revoke all on function public.purgeable_plan_recycle_entries() from public,anon;
grant execute on function public.purgeable_plan_recycle_entries() to authenticated;

create function public.purge_plan_reports(ids uuid[],clear_bin boolean) returns void
language plpgsql security definer set search_path='' as $$
begin
 perform acf_private.check_generation();
 if coalesce(cardinality(ids),0)=0 or (clear_bin and not acf_private.allowed('admin')) or
  (select count(*) from public.purgeable_plan_recycle_entries() b where b.id=any(ids))<>cardinality(ids)
 then raise exception '没有所选记录的永久删除权限';end if;
 if acf_private.purge_plan_entries(ids,case when clear_bin then 'plan_clear_bin' else 'plan_purge' end)<>cardinality(ids)
 then raise exception '回收站已变化，请刷新';end if;
end $$;

-- Same 30-day expiry and hourly cadence as the report bin.
create function acf_private.purge_expired_plans() returns integer
language plpgsql security definer set search_path='' as $$
begin
 perform 1 from acf_private.report_system_state for share;
 return acf_private.purge_plan_entries(
  array(select id from public.plan_recycle_bin where deleted_at<=now()-interval '30 days'),'plan_expire');
end $$;
revoke all on function acf_private.purge_expired_plans() from public,anon,authenticated;
select cron.schedule('acf-expire-plan-recycle-bin','23 * * * *','select acf_private.purge_expired_plans()');

revoke all on function public.delete_plan_reports(jsonb,text,text),
 public.restore_plan_reports(jsonb),public.purge_plan_reports(uuid[],boolean)
 from public,anon,authenticated;
grant execute on function public.delete_plan_reports(jsonb,text,text),
 public.restore_plan_reports(jsonb),public.purge_plan_reports(uuid[],boolean)
 to authenticated;
