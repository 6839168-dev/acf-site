-- Reconcile the applicant-visibility feature that was deployed on the hosted
-- database before the migration chain was collected. Do not replay the old
-- hosted migration or clear any existing dismissal timestamps.
alter table public.report_requests add column if not exists applicant_hidden_at timestamptz;

create or replace function public.hide_report_request(request_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform acf_private.check_generation();
  if not acf_private.allowed('active') then
    raise exception '没有操作权限';
  end if;
  update public.report_requests q
  set applicant_hidden_at=coalesce(q.applicant_hidden_at,now()),
      result_read_at=coalesce(q.result_read_at,now())
  where q.id=request_id and q.user_id=auth.uid()
    and q.status in ('approved','returned','cancelled');
  if not found then raise exception '没有可清除的审批结果'; end if;
end
$$;
revoke all on function public.hide_report_request(uuid) from public, anon, authenticated, service_role;
grant execute on function public.hide_report_request(uuid) to authenticated;

-- These are read-only notification data and an internal log identity,
-- respectively. Eliminate platform-default grants left on clean installs
-- and preserve the existing service-role access (which varies by platform).
revoke all on public.report_task_history from public, anon, authenticated;
grant select on public.report_task_history to authenticated;
revoke all on sequence public.report_management_logs_id_seq from public, anon, authenticated;
