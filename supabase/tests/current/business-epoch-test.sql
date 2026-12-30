-- Assert the permanent business epoch is installed on every operational date.
do $$
declare actual integer;
begin
 select count(*) into actual from pg_constraint
 where conname in (
  'work_drafts_business_epoch','report_versions_business_epoch',
  'report_requests_business_epoch','report_tasks_business_epoch',
  'report_recycle_bin_business_epoch','plan_drafts_business_epoch',
  'plan_versions_business_epoch','plan_requests_business_epoch',
  'plan_recycle_bin_business_epoch','publication_drafts_business_epoch',
  'publication_versions_business_epoch','plan_tasks_business_epoch',
  'report_management_logs_business_epoch'
 )
 and contype='c' and convalidated
 and pg_get_constraintdef(oid) like '%2026-01-01%';
 if actual<>13 then raise exception 'Expected 13 validated business epoch constraints, found %',actual; end if;
end $$;
