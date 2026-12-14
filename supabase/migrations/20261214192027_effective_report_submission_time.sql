create or replace view public.work_reports with (security_invoker=true) as
select head.*, coalesce((select q.requested_at from public.report_requests q where q.user_id=head.user_id and q.work_date=head.work_date and q.status='approved' and q.reviewed_at=head.submitted_at and q.reviewed_by=head.recorded_by order by q.id limit 1),head.submitted_at) as effective_submitted_at
from (select distinct on (user_id,work_date) user_id,work_date,revision,items,submitted_at,recorded_by from public.report_versions order by user_id,work_date,revision desc) head where head.items <> '[]'::jsonb;
