alter table public.system_settings
  add column submission_deadline_days integer default 3 check (submission_deadline_days in (1,2,3,5,7,15,30)),
  add column factory_timezone text not null default 'America/New_York' check(factory_timezone='America/New_York');
alter table public.profiles add column can_approve_reports boolean not null default false;
update public.profiles set can_approve_reports=can_return where is_leader;

create function acf_private.factory_today() returns date language sql stable set search_path='' as $$
  select (statement_timestamp() at time zone factory_timezone)::date from public.system_settings where id=1
$$;
create function acf_private.manages(employee uuid) returns boolean language sql stable security definer set search_path='' as $$
  select acf_private.allowed('admin') or (acf_private.allowed('leader') and exists
    (select from public.team_members where leader_id=auth.uid() and employee_id=employee))
$$;
create function acf_private.can_review(employee uuid) returns boolean language sql stable security definer set search_path='' as $$
  select employee<>auth.uid() and acf_private.manages(employee) and exists
    (select from public.profiles where id=auth.uid() and active and (is_admin or can_approve_reports))
$$;
create policy managed_profile_names on public.profiles for select to authenticated using(acf_private.manages(id));

create table public.work_drafts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles,
  work_date date not null,
  shift text not null check(shift in ('日班','夜班')),
  area text not null default '', line text not null default '',
  job text not null check(length(trim(job)) between 1 and 10000),
  hours numeric(8,2) not null check(hours>0 and hours<=24),
  status text not null check(status in ('完成','未完成')), note text not null default '',
  created_at timestamptz not null default now(), change_token uuid not null default gen_random_uuid()
);
create index drafts_owner_date on public.work_drafts(user_id,work_date);
create function acf_private.stamp_draft() returns trigger language plpgsql set search_path='' as $$
begin
  new.change_token=gen_random_uuid();
  return new;
end $$;
create trigger stamp_draft before update on public.work_drafts for each row execute function acf_private.stamp_draft();
alter table public.work_drafts enable row level security;
create policy own_drafts on public.work_drafts to authenticated
using(user_id=auth.uid() and acf_private.allowed('write'))
with check(user_id=auth.uid() and acf_private.allowed('write') and work_date<=acf_private.factory_today());
revoke all on public.work_drafts from public,anon,authenticated;
grant select,delete,insert(work_date,shift,area,line,job,hours,status,note),update(work_date,shift,area,line,job,hours,status,note) on public.work_drafts to authenticated;

-- Each revision is immutable. The highest revision is the effective report.
create table public.report_versions (
 user_id uuid not null references public.profiles, work_date date not null, revision integer not null check(revision>0),
 items jsonb not null check(jsonb_typeof(items)='array' and jsonb_array_length(items)>0),
 submitted_at timestamptz not null default now(), recorded_by uuid not null references public.profiles,
 primary key(user_id,work_date,revision)
);
create table public.report_requests (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references public.profiles, work_date date not null,
 base_revision integer not null, items jsonb not null, request_reason text, return_reason text,
 request_type text generated always as (case when base_revision=0 then 'late_submission' else 'revision' end) stored,
 status text not null default 'pending' check(status in ('pending','approved','returned','cancelled')),
 requested_at timestamptz not null default now(), reviewed_by uuid references public.profiles, reviewed_at timestamptz
);
create unique index pending_employee_date on public.report_requests(user_id,work_date) where status='pending';
create index requests_employee_status on public.report_requests(user_id,status,requested_at);
create table public.report_tasks (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references public.profiles,work_date date not null,
 requested_by uuid not null references public.profiles, reason text, created_at timestamptz not null default now(),completed_at timestamptz
);
create unique index open_employee_task on public.report_tasks(user_id,work_date) where completed_at is null;
alter table public.report_versions enable row level security;
alter table public.report_requests enable row level security;
alter table public.report_tasks enable row level security;
create policy version_read on public.report_versions for select to authenticated using(acf_private.allowed('active') and (user_id=auth.uid() or acf_private.manages(user_id)));
create policy request_read on public.report_requests for select to authenticated using(acf_private.allowed('active') and (user_id=auth.uid() or acf_private.can_review(user_id)));
create policy task_read on public.report_tasks for select to authenticated using(acf_private.allowed('active') and (user_id=auth.uid() or acf_private.can_review(user_id)));
create view public.work_reports with(security_invoker=true) as
select distinct on(user_id,work_date) * from public.report_versions order by user_id,work_date,revision desc;
revoke all on public.work_reports,public.report_versions,public.report_requests,public.report_tasks from public,anon,authenticated;
grant select on public.work_reports,public.report_versions,public.report_requests,public.report_tasks to authenticated;

create function acf_private.validate_items(items jsonb) returns void language plpgsql set search_path='' as $$
begin
 if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items)=0 then raise exception '请至少填写一项工作'; end if;
 if exists(select from jsonb_array_elements(items) as entries(item) where
   not coalesce(jsonb_typeof(item)='object' and item ?& array['shift','job','hours','status','line','area','note']
   and item-array['shift','job','hours','status','line','area','note']='{}'::jsonb
   and jsonb_typeof(item->'job')='string' and length(trim(item->>'job')) between 1 and 10000
   and item->>'shift' in ('日班','夜班') and item->>'status' in ('完成','未完成')
   and jsonb_typeof(item->'area')='string' and jsonb_typeof(item->'line')='string' and jsonb_typeof(item->'note')='string'
   and jsonb_typeof(item->'hours')='number' and (item->>'hours')::numeric>0 and (item->>'hours')::numeric<=24
   and round((item->>'hours')::numeric,2)=(item->>'hours')::numeric,false)) then raise exception '请检查工作项目及工时'; end if;
end $$;

-- Lock confirmed draft tokens before consuming them. A stale preview aborts the transaction.
create function acf_private.take_drafts(tokens uuid[], target_date date) returns jsonb language plpgsql set search_path='' as $$
declare collected jsonb;
begin
 with taken as (delete from public.work_drafts where user_id=auth.uid() and change_token=any(tokens)
   and (target_date is null or work_date=target_date) returning *)
 select coalesce(jsonb_agg(jsonb_build_object('work_date',work_date,'item',to_jsonb(taken)-array['user_id','work_date','id','created_at','change_token']) order by created_at,id),'[]') into collected from taken;
 if jsonb_array_length(collected)<>cardinality(tokens) then raise exception '草稿已变动，请刷新后重试'; end if;
 return collected;
end $$;
create function public.submit_work_reports(tokens uuid[]) returns void language plpgsql security definer set search_path='' as $$
declare batch record; current_report public.report_versions; deadline integer; factory_date date;
begin
 if not acf_private.allowed('write') or coalesce(cardinality(tokens),0)=0 then raise exception '没有可提交的草稿'; end if;
 perform 1 from public.profiles where id=auth.uid() for update;
 select submission_deadline_days,acf_private.factory_today() into deadline,factory_date from public.system_settings where id=1 for share;
 for batch in select (entry->>'work_date')::date work_date,jsonb_agg(entry->'item' order by pos) items
  from jsonb_array_elements(acf_private.take_drafts(tokens,null)) with ordinality as entries(entry,pos) group by 1 loop
  if batch.work_date>factory_date or batch.work_date<=factory_date-deadline then raise exception '日期已超出提交期限'; end if;
  select * into current_report from public.work_reports where user_id=auth.uid() and work_date=batch.work_date;
  insert into public.report_versions values(auth.uid(),batch.work_date,coalesce(current_report.revision,0)+1,coalesce(current_report.items,'[]')||batch.items,now(),auth.uid());
 end loop;
end $$;
create function public.request_report_change(target_date date, expected_revision integer, proposed_items jsonb, reason text, tokens uuid[]) returns uuid
language plpgsql security definer set search_path='' as $$
declare current_report public.report_versions; request_id uuid;
begin
 if not acf_private.allowed('write') or target_date is null or target_date>acf_private.factory_today() then raise exception '无法申请该日期'; end if;
 perform 1 from public.profiles where id=auth.uid() for update;
 select * into current_report from public.work_reports where user_id=auth.uid() and work_date=target_date;
 if expected_revision is distinct from coalesce(current_report.revision,0) then raise exception '报表版本已更新，请重新打开'; end if;
 perform acf_private.validate_items(proposed_items);
 perform acf_private.take_drafts(tokens,target_date);
 insert into public.report_requests(user_id,work_date,base_revision,items,request_reason) values(auth.uid(),target_date,expected_revision,proposed_items,nullif(trim(reason),'')) returning id into request_id;
 return request_id;
end $$;
create function public.decide_report_request(request_id uuid,decision text,reason text default null) returns void
language plpgsql security definer set search_path='' as $$
declare application public.report_requests; latest integer;
begin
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
   if latest<>application.base_revision then raise exception '原报表已更新，请退回员工重新核对'; end if;
   insert into public.report_versions values(application.user_id,application.work_date,latest+1,application.items,now(),auth.uid());
   update public.report_tasks set completed_at=now() where user_id=application.user_id and work_date=application.work_date and completed_at is null;
 end if;
 update public.report_requests set status=decision,reviewed_by=auth.uid(),reviewed_at=now(),return_reason=case when decision='returned' then nullif(trim(reason),'') end where id=request_id;
end $$;
create function public.assign_report_tasks(employee uuid,dates date[],reason text) returns void language plpgsql security definer set search_path='' as $$
begin
 if not acf_private.can_review(employee) or coalesce(cardinality(dates),0)=0 or exists(select from unnest(dates) d where d is null or d>acf_private.factory_today()) then raise exception '无法发送该任务'; end if;
 insert into public.report_tasks(user_id,work_date,requested_by,reason) select distinct employee,d,auth.uid(),nullif(trim(reason),'') from unnest(dates) d
 on conflict(user_id,work_date) where completed_at is null do update set reason=excluded.reason,requested_by=excluded.requested_by;
end $$;
revoke all on all functions in schema acf_private from public,anon,authenticated;
grant execute on function acf_private.factory_today(),acf_private.allowed(text),acf_private.manages(uuid),acf_private.can_review(uuid) to authenticated;
revoke all on function public.submit_work_reports(uuid[]),public.request_report_change(date,integer,jsonb,text,uuid[]),public.decide_report_request(uuid,text,text),public.assign_report_tasks(uuid,date[],text) from public,anon,authenticated;
grant execute on function public.submit_work_reports(uuid[]),public.request_report_change(date,integer,jsonb,text,uuid[]),public.decide_report_request(uuid,text,text),public.assign_report_tasks(uuid,date[],text) to authenticated;

insert into public.report_versions(user_id,work_date,revision,items,submitted_at,recorded_by)
select user_id,work_date,1,jsonb_agg(jsonb_build_object('shift',shift,'area',area,'line',line,'job',job,'hours',hours,'status',status,'note',note) order by created_at,id),max(created_at),user_id
from public.work_records group by user_id,work_date;
drop function public.return_work_record(uuid,text);
drop table public.work_records;
drop function acf_private.mark_resubmitted();
create or replace function acf_private.allowed(flag text) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select active and case flag when 'admin' then is_admin when 'leader' then is_leader when 'write' then can_write when 'active' then true else false end from public.profiles where id=auth.uid()),false)
$$;
alter table public.profiles drop column can_edit,drop column can_delete,drop column can_return;
