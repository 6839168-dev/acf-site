alter table public.report_tasks
  add column cancelled_at timestamptz,
  add column task_type text check (task_type in ('revision','late_submission'));
update public.report_tasks t set task_type = case when exists (
  select from public.report_versions v where v.user_id=t.user_id and v.work_date=t.work_date
  and v.submitted_at <= t.created_at and jsonb_array_length(v.items)>0
) then 'revision' else 'late_submission' end;
alter table public.report_tasks alter column task_type set not null;

-- completed_at closes a task for the existing unique index and approval RPC.
create or replace function public.assign_report_tasks(employee uuid, dates date[], reason text)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform acf_private.check_generation();
  if not acf_private.can_review(employee) or coalesce(cardinality(dates),0)=0
     or exists(select from unnest(dates) d where d is null or d>acf_private.factory_today())
  then raise exception '无法发送该任务'; end if;
  insert into public.report_tasks(user_id,work_date,requested_by,reason,task_type)
  select distinct employee,d,auth.uid(),nullif(trim(reason),''),
    case when exists(select from public.work_reports where user_id=employee and work_date=d)
         then 'revision' else 'late_submission' end
    from unnest(dates) d
  on conflict(user_id,work_date) where completed_at is null do nothing;
end $$;

create function public.cancel_report_task(task_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform acf_private.check_generation();
  update public.report_tasks set cancelled_at=now(),completed_at=now()
  where id=task_id and completed_at is null and acf_private.can_review(user_id)
    and (requested_by=auth.uid() or acf_private.allowed('admin'));
  if not found then raise exception '任务已结束或无权取消'; end if;
end $$;

create view public.report_task_history with(security_invoker=true) as
select t.*, case when cancelled_at is not null then '已取消'
                 when completed_at is not null then '已完成'
                 when exists(select from public.report_requests r where r.user_id=t.user_id
                             and r.work_date=t.work_date and r.status='pending') then '审批中'
                 else '待处理' end as task_status
from public.report_tasks t;
grant select on public.report_task_history to authenticated;

alter table public.report_requests add column result_read_at timestamptz;
create function public.read_report_result(request_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform acf_private.check_generation();
  update public.report_requests set result_read_at=now()
  where id=request_id and user_id=auth.uid() and acf_private.allowed('active')
    and status<>'pending' and result_read_at is null;
end $$;
revoke all on function public.cancel_report_task(uuid), public.read_report_result(uuid) from public,anon;
grant execute on function public.cancel_report_task(uuid), public.read_report_result(uuid) to authenticated;
