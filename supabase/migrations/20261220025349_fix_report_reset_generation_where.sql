-- Fix safe-update rejection during report reset; retain existing authorization.
CREATE OR REPLACE FUNCTION acf_private.reset_report_system(challenge_id uuid, confirmation text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
 update acf_private.report_system_state set generation=gen_random_uuid() where generation=generation_before;
end $function$
;
