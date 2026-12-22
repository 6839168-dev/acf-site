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

-- Return only the current effective version of each personal plan in a bounded
-- period, paginated in the outer query (distinct-on picks the latest version
-- per period first). page_size defaults to 1000 so two-argument callers keep
-- the old PostgREST row-cap behaviour; the frontend pages at 100/200.
create function public.my_plan_versions(from_date date, to_date date, page_size integer default 1000, page_offset integer default 0)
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
 ) latest
 order by latest.period_start desc,latest.period_end desc
 limit page_size offset page_offset;
end $personal_plan$;
revoke all on function public.my_plan_versions(date,date,integer,integer) from public,anon;
grant execute on function public.my_plan_versions(date,date,integer,integer) to authenticated;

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
