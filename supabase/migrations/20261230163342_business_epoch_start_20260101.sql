-- ACF V1 starts 2026-01-01. The permanent limit applies to all new
-- business rows, including drafts, revisions, approvals and recycle records.
-- Timestamp audit records are not rewritten: this is a business-date rule.
alter table public.work_drafts add constraint work_drafts_business_epoch check (work_date is null or work_date >= date '2026-01-01');
alter table public.report_versions add constraint report_versions_business_epoch check (work_date is null or work_date >= date '2026-01-01');
alter table public.report_requests add constraint report_requests_business_epoch check (work_date is null or work_date >= date '2026-01-01');
alter table public.report_tasks add constraint report_tasks_business_epoch check (work_date is null or work_date >= date '2026-01-01');
alter table public.report_recycle_bin add constraint report_recycle_bin_business_epoch check (work_date is null or work_date >= date '2026-01-01');
alter table public.plan_drafts add constraint plan_drafts_business_epoch check (period_start is null or period_start >= date '2026-01-01');
alter table public.plan_versions add constraint plan_versions_business_epoch check (period_start is null or period_start >= date '2026-01-01');
alter table public.plan_requests add constraint plan_requests_business_epoch check (period_start is null or period_start >= date '2026-01-01');
alter table public.plan_recycle_bin add constraint plan_recycle_bin_business_epoch check (period_start is null or period_start >= date '2026-01-01');
alter table public.publication_drafts add constraint publication_drafts_business_epoch check (period_start is null or period_start >= date '2026-01-01');
alter table public.publication_versions add constraint publication_versions_business_epoch check (period_start is null or period_start >= date '2026-01-01');
alter table acf_private.plan_tasks add constraint plan_tasks_business_epoch check (period_start >= date '2026-01-01');
