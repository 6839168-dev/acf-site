-- Business-only factory reset. Historical migrations remain immutable.
-- No data is deleted by installing this migration: deletes run ONLY after
-- the sole owner explicitly confirms the existing password challenge.
begin;
create or replace function acf_private.business_reset_counts()
returns jsonb language sql stable security definer set search_path='' as $$
 select acf_private.report_counts() || jsonb_build_object(
  'plan_drafts',(select count(*) from public.plan_drafts),
  'plan_versions',(select count(*) from public.plan_versions),
  'plan_requests',(select count(*) from public.plan_requests),
  'plan_tasks',(select count(*) from acf_private.plan_tasks),
  'plan_recycled',(select count(*) from public.plan_recycle_bin),
  'publications',(select count(*) from public.publications),
  'publication_drafts',(select count(*) from public.publication_drafts),
  'publication_receipts',
    (select count(*) from public.publication_recipients)
   +(select count(*) from public.publication_reads)
   +(select count(*) from public.publication_hides),
  'other_business',
    (select count(*) from acf_private.report_review_dismissals)
   +(select count(*) from acf_private.plan_review_dismissals)
   +(select count(*) from acf_private.draft_save_receipts)
   +(select count(*) from acf_private.publication_save_receipts)
   +(select count(*) from public.publication_versions)
   +(select count(*) from acf_private.publication_audit)
   +(select count(*) from acf_private.business_restore_history)
   +(select count(*) from acf_private.full_restore_history)
 );
$$;
revoke all on function acf_private.business_reset_counts() from public,anon,authenticated,service_role;

create function acf_private.preview_business_reset()
returns jsonb language plpgsql security definer set search_path='' as $$
declare ticket acf_private.reset_challenges;
begin
 perform acf_private.check_generation();
 if not acf_private.allowed('admin') then raise exception '仅管理员可重置'; end if;
 insert into acf_private.reset_challenges(actor_id,session_id,counts,generation)
 values(auth.uid(),(auth.jwt()->>'session_id')::uuid,acf_private.business_reset_counts(),public.report_generation())
 on conflict(actor_id) do update
 set session_id=excluded.session_id,issued_at=excluded.issued_at,
 challenge=excluded.challenge,counts=excluded.counts,generation=excluded.generation
 returning * into ticket;
 return jsonb_build_object('scope','business_v1','challenge',ticket.challenge,'counts',ticket.counts);
end $$;

create function acf_private.reset_business_data(challenge_id uuid,confirmation text)
returns void language plpgsql security definer set search_path='' as $$
declare ticket acf_private.reset_challenges;
 generation_before uuid;batch uuid:=gen_random_uuid();report public.report_versions;
begin
 if not acf_private.allowed('admin') or confirmation is distinct from '确认重置'
 then raise exception '需要管理员确认重置';end if;
 select generation into generation_before from acf_private.report_system_state for update;
 select * into ticket from acf_private.reset_challenges
 where actor_id=auth.uid() and challenge=challenge_id for update;
 if not found or ticket.generation<>generation_before
 or ticket.issued_at<clock_timestamp()-interval '5 minutes'
 or (auth.jwt()->>'session_id')::uuid is not distinct from ticket.session_id
 or not exists(select from jsonb_array_elements(auth.jwt()->'amr') method
     where method->>'method'='password'
       and (method->>'timestamp')::bigint>=floor(extract(epoch from ticket.issued_at)))
 then raise exception '请重新验证管理员身份';end if;
 if ticket.counts<>acf_private.business_reset_counts()
 then raise exception '数据数量发生变化，请重新确认重置范围';end if;
 perform acf_private.check_generation();
 -- Keep administrative logs and identities, audit this destructive action.
 for report in select * from public.work_reports loop
   perform acf_private.log_management(batch,'reset',report.user_id,report.work_date,report.items,null);
 end loop;
 perform acf_private.log_management(batch,'reset_system',null,null,'[]',null,0);
 -- Same parent/child delete order as the existing full-backup restore.
 -- Extra receipt/history tables are deleted before their parent objects.
 -- Previous backup snapshots may contain the old business payload.
 -- Remove snapshots but retain management audit records/checksums in the log.
 delete from acf_private.business_restore_history where true;
 delete from acf_private.full_restore_history where true;
 delete from acf_private.report_review_dismissals where true;
 delete from acf_private.plan_review_dismissals where true;
 delete from acf_private.plan_tasks where true;
 delete from acf_private.draft_save_receipts where true;
 delete from acf_private.publication_save_receipts where true;
 delete from public.work_drafts where true;
 delete from public.report_requests where true;
 delete from public.report_tasks where true;
 delete from public.report_recycle_bin where true;
 delete from public.report_versions where true;
 delete from public.plan_drafts where true;
 delete from public.plan_requests where true;
 delete from public.plan_recycle_bin where true;
 delete from public.plan_versions where true;
 delete from public.publication_hides where true;
 delete from public.publication_reads where true;
 delete from public.publication_recipients where true;
 delete from public.publication_versions where true;
 delete from public.publication_drafts where true;
 delete from acf_private.publication_audit where true;
 delete from public.publications where true;
 delete from acf_private.reset_challenges where true;
 update acf_private.report_system_state
 set generation=gen_random_uuid() where generation=generation_before;
end $$;
-- The old report-only UI can be cached or open during deployment.
-- Never route an old confirmation to the new, broader business reset.
-- Drop obsolete signatures (no CASCADE): a cached client cannot access
-- either the prior report-only action or the broader business reset.
drop function public.preview_report_reset();
drop function public.reset_report_system(uuid,text);
drop function acf_private.preview_report_reset();
drop function acf_private.reset_report_system(uuid,text);
revoke all on function acf_private.preview_business_reset(),acf_private.reset_business_data(uuid,text)
 from public,anon,authenticated,service_role;
create function public.preview_business_reset() returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 if not public.is_system_owner() then raise exception '仅总管理员可重置'; end if;
 return acf_private.preview_business_reset();
end $$;
create function public.reset_business_data(challenge_id uuid,confirmation text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not public.is_system_owner() then raise exception '需要管理员确认重置'; end if;
 perform acf_private.reset_business_data(challenge_id,confirmation);
end $$;
revoke all on function public.preview_business_reset(),public.reset_business_data(uuid,text)
 from public,anon,authenticated,service_role;
grant execute on function public.preview_business_reset(),public.reset_business_data(uuid,text) to authenticated;

-- Do not change owner identity, Auth, profiles, grants, catalog/settings,
-- account/management audit or user preferences.
-- Old test-only cleanup RPCs remain inaccessible after this release.
revoke all on function public.cleanup_employees() from public,anon,authenticated;
revoke all on function public.preview_catalog_cleanup(uuid,date,text,text) from public,anon,authenticated;
revoke all on function public.execute_catalog_cleanup(uuid,date,text,text,text,text) from public,anon,authenticated;
commit;
