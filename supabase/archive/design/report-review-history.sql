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
