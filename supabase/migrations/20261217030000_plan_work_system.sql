-- ACF 新系统完整替换旧系统：批次 2/4 工作/计划
-- 由 supabase/design/ 原文按 CI fresh 安装序生成，未改写逻辑；
-- 每节文件头标注源文件。design 文件保留作源，CI 改跑本迁移。
-- 前置：20261217010000_clear_legacy_data.sql 已清空旧账号与测试数据。
-- 本文件为单事务：任一语句失败整批回滚。
begin;

-- ===== 源文件：supabase/design/report-review-history.sql（原文） =====
-- Candidate-only reviewer dismissal; never modifies the report or applicant result.
create table acf_private.report_review_dismissals (
 reviewer_id uuid not null references public.profiles(id) on delete cascade,
 request_id uuid not null references public.report_requests(id) on delete cascade,
 primary key(reviewer_id,request_id)
);
alter table acf_private.report_review_dismissals enable row level security;
revoke all on acf_private.report_review_dismissals from public,anon,authenticated;
create function public.reviewed_report_requests(page_size integer default 100,page_offset integer default 0)
returns setof public.report_requests
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_approve_reports'),false) then raise exception '没有审批权限';end if;
 if page_size is null or page_size not between 1 and 200 or page_offset is null or page_offset<0 then raise exception '查询范围无效';end if;
 return query select q.* from public.report_requests q
 where q.status in ('approved','returned') and acf_private.operation_can_review(q.user_id)
 and not exists(select 1 from acf_private.report_review_dismissals h where h.reviewer_id=auth.uid() and h.request_id=q.id)
 order by q.reviewed_at desc,q.id limit page_size offset page_offset;
end $$;
create function public.dismiss_report_review(request_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
 perform acf_private.check_generation();
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_approve_reports'),false) then raise exception '没有审批权限';end if;
 if not exists(select 1 from public.report_requests q where q.id=dismiss_report_review.request_id and q.status in ('approved','returned') and acf_private.operation_can_review(q.user_id)) then raise exception '没有可清除的审批结果';end if;
 insert into acf_private.report_review_dismissals(reviewer_id,request_id) values(auth.uid(),dismiss_report_review.request_id) on conflict do nothing;
end $$;
create function public.dismiss_all_report_reviews() returns bigint
language plpgsql security definer set search_path='' as $$
declare affected bigint;
begin
 perform acf_private.check_generation();
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_approve_reports'),false) then raise exception '没有审批权限';end if;
 insert into acf_private.report_review_dismissals(reviewer_id,request_id)
 select auth.uid(),q.id from public.report_requests q where q.status in ('approved','returned') and acf_private.operation_can_review(q.user_id)
 on conflict do nothing;
 get diagnostics affected=row_count;return affected;
end $$;
revoke all on function public.reviewed_report_requests(integer,integer),public.dismiss_report_review(uuid),public.dismiss_all_report_reviews() from public,anon;
grant execute on function public.reviewed_report_requests(integer,integer),public.dismiss_report_review(uuid),public.dismiss_all_report_reviews() to authenticated;

-- ===== 源文件：supabase/design/plan-storage.sql（原文） =====
-- Candidate only: install after operation cutover in an isolated database.
-- No client grants until transactional workflow and access policies are implemented.
create table public.plan_drafts (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references public.profiles(id),
 period_start date not null,
 period_end date not null,
 content text not null check(length(btrim(content))>0),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 change_token uuid not null unique default gen_random_uuid(),
 check(period_end>=period_start)
);
create index plan_drafts_owner_period on public.plan_drafts(user_id,period_start,period_end);
create table public.plan_versions (
 user_id uuid not null references public.profiles(id),
 period_start date not null,
 period_end date not null,
 revision integer not null check(revision>0),
 items jsonb not null check(jsonb_typeof(items)='array'),
 effective_submitted_at timestamptz not null default now(),
 recorded_by uuid not null,
 recorded_at timestamptz not null default now(),
 primary key(user_id,period_start,period_end,revision),
 check(period_end>=period_start)
);
alter table public.plan_drafts enable row level security;
alter table public.plan_versions enable row level security;
revoke all on public.plan_drafts,public.plan_versions from public,anon,authenticated;

-- Shared server-side civil-period rules; factory_today uses configured timezone.
create function acf_private.plan_is_overdue(ends date)
returns boolean language sql stable strict set search_path='' as $range$
 select ends<acf_private.factory_today()
$range$;
revoke all on function acf_private.plan_is_overdue(date) from public,anon,authenticated;

-- Separate request namespaces, preserving existing work receipts.
alter table acf_private.draft_save_receipts add column draft_kind text not null default 'work' check(draft_kind in ('work','plan'));
alter table acf_private.draft_save_receipts drop constraint draft_save_receipts_pkey;
alter table acf_private.draft_save_receipts add primary key(employee,draft_kind,request_id);
create function acf_private.claim_draft_save(employee_id uuid, kind text, token uuid, payload jsonb)
returns boolean language plpgsql set search_path='' as $$
declare saved_hash text;
begin
 insert into acf_private.draft_save_receipts(employee,draft_kind,request_id,payload_hash) values(employee_id,kind,token,md5(payload::text)) on conflict do nothing;
 if found then return true;end if;
 select r.payload_hash into strict saved_hash from acf_private.draft_save_receipts r where r.employee=employee_id and r.draft_kind=kind and r.request_id=token;
 if saved_hash<>md5(payload::text) then raise exception '保存内容已变化，请核对已有草稿';end if;
 return false;
end $$;
revoke all on function acf_private.claim_draft_save(uuid,text,uuid,jsonb) from public,anon,authenticated;
create or replace function public.save_new_work_draft(request_id uuid, item jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare employee_id uuid=auth.uid();
begin
 perform acf_private.check_generation();
 if not acf_private.allowed('write') or request_id is null or item is null then raise exception '无法保存草稿';end if;
 if not acf_private.claim_draft_save(employee_id,'work',request_id,item) then return request_id;end if;
 insert into public.work_drafts(id,user_id,work_date,shift,area,line,job,hours,status,note)
 values(request_id,employee_id,(item->>'work_date')::date,item->>'shift',item->>'area',item->>'line',
 item->>'job',(item->>'hours')::numeric,item->>'status',item->>'note');
 return request_id;
end $$;

create function public.save_new_plan_draft(request_id uuid, item jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare employee_id uuid=auth.uid();
begin
 perform acf_private.check_generation();
 if employee_id is null or not coalesce(acf_private.allowed('write'),false) or request_id is null or item is null then raise exception '无法保存草稿';end if;
 if not acf_private.claim_draft_save(employee_id,'plan',request_id,item) then return request_id;end if;
 insert into public.plan_drafts(id,user_id,period_start,period_end,content)
 values(request_id,employee_id,(item->>'period_start')::date,(item->>'period_end')::date,item->>'content');
 return request_id;
end $$;
revoke all on function public.save_new_plan_draft(uuid,jsonb) from public,anon;
grant execute on function public.save_new_plan_draft(uuid,jsonb) to authenticated;

create function public.my_plan_drafts() returns setof public.plan_drafts
language sql stable security definer set search_path='' as $$
 select d.* from public.plan_drafts d where d.user_id=auth.uid() and acf_private.allowed('write') order by d.period_start,d.created_at,d.id
$$;
create function public.update_plan_draft(draft_id uuid, expected_token uuid, item jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare next_token uuid;
begin
 perform acf_private.check_generation();
 if not coalesce(acf_private.allowed('write'),false) then raise exception '无法保存草稿';end if;
 update public.plan_drafts d set period_start=(item->>'period_start')::date,period_end=(item->>'period_end')::date,content=item->>'content',updated_at=now(),change_token=gen_random_uuid()
 where d.id=draft_id and d.user_id=auth.uid() and d.change_token=expected_token returning d.change_token into next_token;
 if not found then raise exception '草稿已变化，请刷新后重试';end if;
 return next_token;
end $$;
create function public.delete_plan_draft(draft_id uuid, expected_token uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
 perform acf_private.check_generation();
 if not coalesce(acf_private.allowed('write'),false) then raise exception '无法保存草稿';end if;
 delete from public.plan_drafts d where d.id=draft_id and d.user_id=auth.uid() and d.change_token=expected_token;
 if not found then raise exception '草稿已变化，请刷新后重试';end if;
end $$;
revoke all on function public.my_plan_drafts(),public.update_plan_draft(uuid,uuid,jsonb),public.delete_plan_draft(uuid,uuid) from public,anon;
grant execute on function public.my_plan_drafts(),public.update_plan_draft(uuid,uuid,jsonb),public.delete_plan_draft(uuid,uuid) to authenticated;

create function public.submit_plan_drafts(tokens uuid[]) returns integer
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
revoke all on function public.submit_plan_drafts(uuid[]) from public,anon;
grant execute on function public.submit_plan_drafts(uuid[]) to authenticated;

-- One pending request per employee and canonical period.
create table public.plan_requests (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references public.profiles(id),
 period_start date not null,
 period_end date not null,
 base_revision integer not null check(base_revision>=0),
 original_items jsonb not null check(jsonb_typeof(original_items)='array'),
 proposed_items jsonb not null check(jsonb_typeof(proposed_items)='array'),
 reason text,
 status text not null default 'pending' check(status in ('pending','approved','returned','cancelled')),
 requested_at timestamptz not null default now(),
 reviewed_by uuid,
 reviewed_at timestamptz,
 review_note text,
 applicant_hidden_at timestamptz,
 result_read_at timestamptz,
 check(period_end>=period_start),
 check((status='pending' and reviewed_at is null and reviewed_by is null) or (status<>'pending' and reviewed_at is not null and reviewed_by is not null))
);
create unique index plan_requests_one_pending on public.plan_requests(user_id,period_start,period_end) where status='pending';
alter table public.plan_requests enable row level security;
revoke all on public.plan_requests from public,anon,authenticated;

create function public.request_plan_change(starts date, ends date, expected_revision integer, proposed jsonb, reason text default null) returns uuid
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
 if expected_revision=0 and (not acf_private.plan_is_overdue(ends) or jsonb_array_length(proposed)=0) then raise exception '请直接提交计划';end if;
 if coalesce(previous.items,'[]'::jsonb)=proposed then raise exception '计划内容没有变化';end if;
 if exists(select 1 from public.plan_requests q where q.user_id=employee_id and q.period_start=starts and q.period_end=ends and q.status='pending') then raise exception '已有待审批申请';end if;
 insert into public.plan_requests(user_id,period_start,period_end,base_revision,original_items,proposed_items,reason)
 values(employee_id,starts,ends,expected_revision,coalesce(previous.items,'[]'::jsonb),proposed,request_plan_change.reason) returning id into request_id;
 return request_id;
end $$;
revoke all on function public.request_plan_change(date,date,integer,jsonb,text) from public,anon;
grant execute on function public.request_plan_change(date,date,integer,jsonb,text) to authenticated;

create function public.decide_plan_request(request_id uuid, decision text, note text default null) returns void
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
 end if;
 update public.plan_requests set status=decision,reviewed_by=auth.uid(),reviewed_at=now(),review_note=note where id=request_id;
end $$;
revoke all on function public.decide_plan_request(uuid,text,text) from public,anon;
grant execute on function public.decide_plan_request(uuid,text,text) to authenticated;

-- Convert selected overdue drafts for one period into a pending request atomically.
create function public.request_plan_drafts(tokens uuid[], expected_revision integer, reason text default null) returns uuid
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
 if not acf_private.plan_is_overdue(g.period_end) then raise exception '请直接提交计划';end if;
 select v.* into previous from public.plan_versions v where v.user_id=employee_id and v.period_start=g.period_start and v.period_end=g.period_end order by v.revision desc limit 1;
 request_id:=public.request_plan_change(g.period_start,g.period_end,expected_revision,coalesce(previous.items,'[]'::jsonb)||g.items,reason);
 delete from public.plan_drafts d where d.user_id=employee_id and d.change_token=any(tokens);
 return request_id;
end $plan_request$;
revoke all on function public.request_plan_drafts(uuid[],integer,text) from public,anon;
grant execute on function public.request_plan_drafts(uuid[],integer,text) to authenticated;

-- Return only the current effective version of each personal plan in a bounded period.
create function public.my_plan_versions(from_date date, to_date date)
returns setof public.plan_versions
language plpgsql stable security definer set search_path='' as $personal_plan$
begin
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_write'),false) then raise exception '没有查看权限';end if;
 if from_date is null or to_date is null or from_date>to_date or to_date-from_date>366 then raise exception '查询日期范围无效';end if;
 return query select distinct on (v.period_start,v.period_end) v.*
 from public.plan_versions v
 where v.user_id=auth.uid() and v.period_start<=to_date and v.period_end>=from_date
 order by v.period_start desc,v.period_end desc,v.revision desc;
end $personal_plan$;
revoke all on function public.my_plan_versions(date,date) from public,anon;
grant execute on function public.my_plan_versions(date,date) to authenticated;

-- Team access uses the same capability and subject checks as work reports.
create function public.team_plan_versions(from_date date, to_date date, employee_filter uuid default null, page_size integer default 100, page_offset integer default 0)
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
 ) latest order by latest.period_start desc,latest.period_end desc,latest.user_id
 limit page_size offset page_offset;
end $team_plan$;
revoke all on function public.team_plan_versions(date,date,uuid,integer,integer) from public,anon;
grant execute on function public.team_plan_versions(date,date,uuid,integer,integer) to authenticated;

-- Applicant and reviewer queues are separate from effective plans.
create function public.my_plan_requests(status_filter text default null, page_size integer default 100, page_offset integer default 0)
returns setof public.plan_requests
language plpgsql stable security definer set search_path='' as $my_requests$
begin
 if auth.uid() is null or not acf_private.operation_allowed('can_write') then raise exception '没有查看权限';end if;
 if (status_filter is not null and status_filter not in ('pending','approved','returned','cancelled')) or page_size is null or page_size not between 1 and 200 or page_offset is null or page_offset<0 then raise exception '查询范围无效';end if;
 return query select q.* from public.plan_requests q
 where q.user_id=auth.uid() and q.applicant_hidden_at is null
 and (status_filter is null or q.status=status_filter)
 order by coalesce(q.reviewed_at,q.requested_at) desc,q.id
 limit page_size offset page_offset;
end $my_requests$;
create function public.team_plan_requests(status_filter text default 'pending', employee_filter uuid default null, page_size integer default 100, page_offset integer default 0)
returns setof public.plan_requests
language plpgsql stable security definer set search_path='' as $team_requests$
begin
 if auth.uid() is null or not acf_private.operation_allowed('can_approve_reports') then raise exception '没有审批权限';end if;
 if (status_filter is not null and status_filter not in ('pending','approved','returned','cancelled')) or page_size is null or page_size not between 1 and 200 or page_offset is null or page_offset<0 then raise exception '查询范围无效';end if;
 return query select q.* from public.plan_requests q
 where acf_private.operation_can_review(q.user_id)
 and (employee_filter is null or q.user_id=employee_filter)
 and (status_filter is null or q.status=status_filter)
 order by coalesce(q.reviewed_at,q.requested_at) desc,q.id
 limit page_size offset page_offset;
end $team_requests$;
revoke all on function public.my_plan_requests(text,integer,integer),public.team_plan_requests(text,uuid,integer,integer) from public,anon;
grant execute on function public.my_plan_requests(text,integer,integer),public.team_plan_requests(text,uuid,integer,integer) to authenticated;

-- Explicit dismissal is separate from opening or closing a dialog.
create function public.dismiss_plan_result(request_id uuid) returns void
language plpgsql security definer set search_path='' as $dismiss_plan$
begin
 perform acf_private.check_generation();
 if auth.uid() is null or not acf_private.operation_allowed('can_write') then raise exception '没有操作权限';end if;
 update public.plan_requests q set applicant_hidden_at=coalesce(q.applicant_hidden_at,now())
 where q.id=request_id and q.user_id=auth.uid() and q.status in ('approved','returned');
 if not found then raise exception '没有可清除的审批结果';end if;
end $dismiss_plan$;
create function public.my_plan_result_count() returns bigint
language plpgsql stable security definer set search_path='' as $plan_count$
begin
 if auth.uid() is null or not acf_private.operation_allowed('can_write') then raise exception '没有查看权限';end if;
 return (select count(*) from public.plan_requests q where q.user_id=auth.uid() and q.status in ('approved','returned') and q.applicant_hidden_at is null and q.result_read_at is null);
end $plan_count$;
revoke all on function public.dismiss_plan_result(uuid),public.my_plan_result_count() from public,anon;
grant execute on function public.dismiss_plan_result(uuid),public.my_plan_result_count() to authenticated;

-- Reading a result is explicit and independent from dismissal.
create function public.read_plan_result(request_id uuid) returns void
language plpgsql security definer set search_path='' as $read_plan$
begin
 perform acf_private.check_generation();
 if auth.uid() is null or not acf_private.operation_allowed('can_write') then raise exception '没有操作权限';end if;
 update public.plan_requests q set result_read_at=coalesce(q.result_read_at,now())
 where q.id=request_id and q.user_id=auth.uid() and q.status in ('approved','returned') and q.applicant_hidden_at is null;
 if not found then raise exception '没有可阅读的审批结果';end if;
end $read_plan$;
revoke all on function public.read_plan_result(uuid) from public,anon;
grant execute on function public.read_plan_result(uuid) to authenticated;

create function public.my_unread_plan_results(page_size integer default 100,page_offset integer default 0)
returns setof public.plan_requests
language plpgsql stable security definer set search_path='' as $unread_plan$
begin
 if auth.uid() is null or not acf_private.operation_allowed('can_write') then raise exception '没有查看权限';end if;
 if page_size is null or page_size not between 1 and 200 or page_offset is null or page_offset<0 then raise exception '查询范围无效';end if;
 return query select q.* from public.plan_requests q where q.user_id=auth.uid() and q.status in ('approved','returned') and q.applicant_hidden_at is null and q.result_read_at is null
 order by q.reviewed_at desc,q.id limit page_size offset page_offset;
end $unread_plan$;
revoke all on function public.my_unread_plan_results(integer,integer) from public,anon;
grant execute on function public.my_unread_plan_results(integer,integer) to authenticated;

-- Reviewer visibility is personal; dismissal never mutates the request itself.
create table acf_private.plan_review_dismissals (
 reviewer_id uuid not null references public.profiles(id) on delete cascade,
 request_id uuid not null references public.plan_requests(id) on delete cascade,
 hidden_at timestamptz not null default now(),
 primary key(reviewer_id,request_id)
);
alter table acf_private.plan_review_dismissals enable row level security;
revoke all on acf_private.plan_review_dismissals from public,anon,authenticated;
create function public.dismiss_plan_review(request_id uuid) returns void
language plpgsql security definer set search_path='' as $review_hide$
begin
 perform acf_private.check_generation();
 if auth.uid() is null or not acf_private.operation_allowed('can_approve_reports') then raise exception '没有审批权限';end if;
 if not exists(select 1 from public.plan_requests q where q.id=dismiss_plan_review.request_id and q.status in ('approved','returned') and acf_private.operation_can_review(q.user_id)) then raise exception '没有可清除的审批结果';end if;
 insert into acf_private.plan_review_dismissals(reviewer_id,request_id) values(auth.uid(),dismiss_plan_review.request_id) on conflict do nothing;
end $review_hide$;
create function public.dismiss_all_plan_reviews() returns bigint
language plpgsql security definer set search_path='' as $review_hide_all$
declare affected bigint;
begin
 perform acf_private.check_generation();
 if auth.uid() is null or not acf_private.operation_allowed('can_approve_reports') then raise exception '没有审批权限';end if;
 insert into acf_private.plan_review_dismissals(reviewer_id,request_id)
 select auth.uid(),q.id from public.plan_requests q where q.status in ('approved','returned') and acf_private.operation_can_review(q.user_id)
 on conflict do nothing;
 get diagnostics affected=row_count;
 return affected;
end $review_hide_all$;
revoke all on function public.dismiss_plan_review(uuid),public.dismiss_all_plan_reviews() from public,anon;
grant execute on function public.dismiss_plan_review(uuid),public.dismiss_all_plan_reviews() to authenticated;

create or replace function public.team_plan_requests(status_filter text default 'pending', employee_filter uuid default null, page_size integer default 100, page_offset integer default 0)
returns setof public.plan_requests
language plpgsql stable security definer set search_path='' as $team_requests$
begin
 if auth.uid() is null or not acf_private.operation_allowed('can_approve_reports') then raise exception '没有审批权限';end if;
 if (status_filter is not null and status_filter not in ('pending','approved','returned','cancelled')) or page_size is null or page_size not between 1 and 200 or page_offset is null or page_offset<0 then raise exception '查询范围无效';end if;
 return query select q.* from public.plan_requests q
 where acf_private.operation_can_review(q.user_id)
 and not exists(select 1 from acf_private.plan_review_dismissals h where h.reviewer_id=auth.uid() and h.request_id=q.id)
 and (employee_filter is null or q.user_id=employee_filter)
 and (status_filter is null or q.status=status_filter)
 order by coalesce(q.reviewed_at,q.requested_at) desc,q.id
 limit page_size offset page_offset;
end $team_requests$;

-- Query indexes for the effective plan and approval queues.
create index plan_versions_team_period on public.plan_versions(period_start desc,period_end desc,user_id,revision desc);
create index plan_requests_applicant_queue on public.plan_requests(user_id,status,(coalesce(reviewed_at,requested_at)) desc,id) where applicant_hidden_at is null;
create index plan_requests_review_queue on public.plan_requests(status,(coalesce(reviewed_at,requested_at)) desc,id);
create index plan_review_dismissals_request on acf_private.plan_review_dismissals(request_id);

-- ===== 源文件：supabase/design/plan-tasks.sql（原文） =====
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

-- ===== 源文件：supabase/design/plan-recycle.sql（原文） =====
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
create or replace function public.my_plan_versions(from_date date, to_date date)
returns setof public.plan_versions
language plpgsql stable security definer set search_path='' as $personal_plan$
begin
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_write'),false) then raise exception '没有查看权限';end if;
 if from_date is null or to_date is null or from_date>to_date or to_date-from_date>366 then raise exception '查询日期范围无效';end if;
 return query select latest.* from (
  select distinct on (v.period_start,v.period_end) v.*
  from public.plan_versions v
  where v.user_id=auth.uid() and v.period_start<=to_date and v.period_end>=from_date
  order by v.period_start desc,v.period_end desc,v.revision desc
 ) latest where latest.items<>'[]'::jsonb;
end $personal_plan$;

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

-- ===== 源文件：supabase/design/plan-employee-data.sql（原文） =====
-- Candidate only; install after plan-tasks.sql. Extend the existing employee removal contract.
create or replace function public.employee_removal_preview(employee uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not acf_private.allowed('admin') or employee is null or employee=auth.uid()
 or not exists(select 1 from public.profiles p where p.id=employee and not p.is_admin
 and not exists(select 1 from acf_private.system_owner o where o.user_id=p.id))
 then raise exception '无权完全删除该员工'; end if;
 return jsonb_build_object(
 'fingerprint',encode(sha256(convert_to(jsonb_build_array(
 (select to_jsonb(p) from public.profiles p where p.id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.report_versions x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.work_drafts x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.report_requests x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.report_tasks x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.report_recycle_bin x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.user_preferences x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.report_task_history x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from acf_private.operation_grants x where x.holder=employee)
,
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.plan_drafts x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.plan_versions x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.plan_requests x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from acf_private.plan_tasks x where x.user_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from acf_private.plan_review_dismissals x where x.reviewer_id=employee),
 (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from public.plan_recycle_bin x where x.user_id=employee)
 )::text,'UTF8')),'hex'),
 'reports',(select count(*) from public.work_reports where user_id=employee),
 'versions',(select count(*) from public.report_versions where user_id=employee),
 'drafts',(select count(*) from public.work_drafts where user_id=employee),
 'requests',(select count(*) from public.report_requests where user_id=employee),
 'tasks',(select count(*) from public.report_tasks where user_id=employee),
 'recycle',(select count(*) from public.report_recycle_bin where user_id=employee),
 'task_history',(select count(*) from public.report_task_history where user_id=employee),
 'grants',(select count(*) from acf_private.operation_grants where holder=employee),
 'preferences',(select count(*) from public.user_preferences where user_id=employee),
 'plan_drafts',(select count(*) from public.plan_drafts x where x.user_id=employee),
 'plan_versions',(select count(*) from public.plan_versions x where x.user_id=employee),
 'plan_requests',(select count(*) from public.plan_requests x where x.user_id=employee),
 'plan_tasks',(select count(*) from acf_private.plan_tasks x where x.user_id=employee),
 'plan_review_dismissals',(select count(*) from acf_private.plan_review_dismissals x where x.reviewer_id=employee),
 'plan_recycle',(select count(*) from public.plan_recycle_bin x where x.user_id=employee),
 'other_report_versions',(select count(*) from public.report_versions where recorded_by=employee and user_id<>employee),
 'other_reviews',(select count(*) from public.report_requests where reviewed_by=employee and user_id<>employee),
 'other_tasks',(select count(*) from public.report_tasks where requested_by=employee and user_id<>employee),
 'other_deletions',(select count(*) from public.report_recycle_bin where deleted_by=employee and user_id<>employee)
 +(select count(*) from public.plan_recycle_bin where deleted_by=employee and user_id<>employee));
end $$;

create or replace function public.permanently_remove_employee(employee uuid, expected jsonb, confirmation text)
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles; preview jsonb;
begin
 if not acf_private.allowed('admin') then raise exception '无权完全删除该员工'; end if;
 lock table public.profiles, public.report_versions, public.work_drafts,
 public.report_requests, public.report_tasks, public.report_recycle_bin,
 public.user_preferences, public.report_task_history, public.report_management_logs, acf_private.employee_identity_log, acf_private.operation_grants,
 public.plan_drafts,public.plan_versions,public.plan_requests,acf_private.plan_tasks,acf_private.plan_review_dismissals,public.plan_recycle_bin in share row exclusive mode;
 select * into target from public.profiles where id=employee for update;
 preview:=public.employee_removal_check(employee,expected);
 if target.retired_at is not null then
  if not exists(select 1 from acf_private.retired_account_confirmation c where c.employee_id=employee and c.account_digest=sha256(convert_to(confirmation,'UTF8'))) then raise exception '确认账号不匹配'; end if;
 elsif not exists(select 1 from auth.users u where u.id=employee
 and nullif(u.raw_app_meta_data->>'acf_account','')=confirmation)
 then raise exception '确认账号不匹配'; end if;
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
 if target.retired_at is null then
  delete from auth.users where id=employee;
  if not found then raise exception '登录账号状态已变化'; end if;
 end if;
end $$;

create or replace function public.employee_removal_backup(employee uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare preview jsonb;
begin
 preview:=public.employee_removal_preview(employee);
 return jsonb_build_object('format','openaa-employee-backup-v2','exported_at',statement_timestamp(),
 'preview',preview,'employee',(select jsonb_build_object('id',p.id,'display_name',p.display_name,'active',p.active,'is_leader',p.is_leader,'retired_at',p.retired_at) from public.profiles p where p.id=employee),
 'report_versions',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_versions x where x.user_id=employee),
 'work_drafts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.work_drafts x where x.user_id=employee),
 'report_requests',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_requests x where x.user_id=employee),
 'report_tasks',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_tasks x where x.user_id=employee),
 'report_recycle_bin',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_recycle_bin x where x.user_id=employee),
 'report_task_history',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_task_history x where x.user_id=employee),
 'operation_grants',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.operation_grants x where x.holder=employee),
 'user_preferences',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.user_preferences x where x.user_id=employee),
 'plan_drafts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_drafts x where x.user_id=employee),
 'plan_versions',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_versions x where x.user_id=employee),
 'plan_requests',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_requests x where x.user_id=employee),
 'plan_tasks',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.plan_tasks x where x.user_id=employee),
 'plan_review_dismissals',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.plan_review_dismissals x where x.reviewer_id=employee),
 'plan_recycle_bin',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_recycle_bin x where x.user_id=employee)
 );
end $$;

-- ===== 附加修复（非 design 原文）：重置函数裸 DELETE 加 where true =====
-- 源：supabase/migrations/20261212140120_report_management.sql:150 的
-- reset_report_system 含 6 处无 WHERE 的 DELETE（work_drafts、
-- report_requests、report_tasks、report_recycle_bin、report_versions、
-- acf_private.reset_challenges），在启用 safeupdate 类防护的会话中会被
-- 拒绝。该函数已由 20261213015803_system_owner.sql 移入 acf_private
-- （public.reset_report_system 为总管理员包装层，不变），故在此以
-- create or replace 重定义 acf_private 版本，逻辑与原文一致，仅给
-- 6 处 DELETE 补 where true。create or replace 保留原函数权限。
create or replace function acf_private.reset_report_system(challenge_id uuid,confirmation text) returns void
language plpgsql security definer set search_path='' as $$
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
 delete from public.work_drafts where true;delete from public.report_requests where true;delete from public.report_tasks where true;delete from public.report_recycle_bin where true;delete from public.report_versions where true;delete from acf_private.reset_challenges where true;
 update acf_private.report_system_state set generation=gen_random_uuid();
end $$;

commit;
