-- Report management log work_date is also an operational business date.
-- work_reports and report_task_history are views over constrained tables.
alter table public.report_management_logs add constraint report_management_logs_business_epoch
 check (work_date is null or work_date >= date '2026-01-01');
