-- Candidate business backup. Apply after owner-email-change.sql.
-- Explicit allowlist; no auth schema, password hashes, tokens, or credentials.
create function public.export_business_backup()
returns jsonb language plpgsql stable security definer set search_path='' as $backup$
declare data jsonb; counts jsonb;
begin
 if auth.uid() is null or not coalesce(acf_private.allowed('admin'),false) then
  raise exception '没有备份权限' using errcode='42501';
 end if;
 -- One read-only stable statement captures all sections in the same MVCC snapshot.
 select jsonb_build_object(
  'report_versions',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_versions x),
  'work_drafts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.work_drafts x),
  'report_requests',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_requests x),
  'report_tasks',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_tasks x),
  'report_recycle_bin',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_recycle_bin x),
  'report_task_history',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_task_history x),
  'report_review_dismissals',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.report_review_dismissals x),
  'plan_drafts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_drafts x),
  'plan_versions',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_versions x),
  'plan_requests',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_requests x),
  'plan_tasks',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.plan_tasks x),
  'plan_review_dismissals',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.plan_review_dismissals x),
  'draft_save_receipts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.draft_save_receipts x)
 ) into data;
 select jsonb_object_agg(key,jsonb_array_length(value)) into counts from jsonb_each(data);
 return jsonb_build_object('format','openaa-business-backup-v1','schema_version',1,
 'exported_at',statement_timestamp(),'counts',counts,'data',data,
 'checksum',encode(sha256(convert_to(data::text,'UTF8')),'hex'));
end $backup$;
revoke all on function public.export_business_backup() from public,anon,authenticated;
grant execute on function public.export_business_backup() to authenticated;
