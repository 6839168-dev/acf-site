-- ONE-TIME OWNER-OPERATED MAINTENANCE, NOT A MIGRATION OR RPC.
-- Execute only on the ACF project expressly designated as test data.
-- The caller supplies a transaction-local confirmation and an exact digest
-- of the preflight owner, account IDs and current generation. No ID or
-- credential is stored in this file. All changes fail atomically.
do $cleanup$
declare
  owner_id uuid; old_generation uuid;
  expected text:=current_setting('acf.cleanup.snapshot',true);
  observed text; rel text; actual text[]; n bigint;
  owner_profile jsonb; owner_auth jsonb; config jsonb;
  owner_prefs jsonb; owner_registry jsonb; owner_audit jsonb;
  clear_tables text[]:=array[
    'public.publication_hides',
    'public.publication_reads',
    'public.publication_recipients',
    'public.publication_versions',
    'public.publication_drafts',
    'acf_private.publication_save_receipts',
    'public.publications',
    'acf_private.plan_review_dismissals',
    'acf_private.report_review_dismissals',
    'acf_private.plan_tasks',
    'public.plan_requests',
    'public.report_requests',
    'public.report_tasks',
    'public.plan_drafts',
    'public.work_drafts',
    'public.plan_recycle_bin',
    'public.report_recycle_bin',
    'public.plan_versions',
    'public.report_versions',
    'acf_private.draft_save_receipts',
    'acf_private.employee_auth_changes',
    'acf_private.operation_grants',
    'acf_private.employee_recycle_auth_guard',
    'acf_private.retired_account_confirmation',
    'acf_private.reset_challenges',
    'acf_private.business_restore_history',
    'acf_private.configuration_restore_history',
    'acf_private.full_restore_history',
    'acf_private.employee_identity_log',
    'acf_private.operation_grant_audit',
    'acf_private.publication_audit',
    'public.report_management_logs'
  ];
  expected_tables text[]:=array[
    'acf_private.business_restore_history',
    'acf_private.configuration_restore_history',
    'acf_private.draft_save_receipts',
    'acf_private.employee_auth_changes',
    'acf_private.employee_identity_log',
    'acf_private.employee_purge_guard',
    'acf_private.employee_recycle_auth_guard',
    'acf_private.full_restore_history',
    'acf_private.logical_login_registry',
    'acf_private.operation_grant_audit',
    'acf_private.operation_grants',
    'acf_private.owner_email_audit',
    'acf_private.owner_email_change_lock',
    'acf_private.plan_review_dismissals',
    'acf_private.plan_tasks',
    'acf_private.publication_audit',
    'acf_private.publication_save_receipts',
    'acf_private.report_review_dismissals',
    'acf_private.report_system_state',
    'acf_private.reset_challenges',
    'acf_private.retired_account_confirmation',
    'acf_private.system_owner',
    'public.plan_drafts',
    'public.plan_recycle_bin',
    'public.plan_requests',
    'public.plan_versions',
    'public.profiles',
    'public.publication_drafts',
    'public.publication_hides',
    'public.publication_reads',
    'public.publication_recipients',
    'public.publication_versions',
    'public.publications',
    'public.report_management_logs',
    'public.report_recycle_bin',
    'public.report_requests',
    'public.report_tasks',
    'public.report_versions',
    'public.system_settings',
    'public.user_preferences',
    'public.work_drafts'
  ];
begin
  if current_user<>'postgres' or current_setting('acf.cleanup.confirm',true) is distinct from 'ACF_TEST_DATA_ONLY'
     or expected is null or expected !~ '^[a-f0-9]{32}$' then
    raise exception 'Explicit ACF test-only maintenance confirmation and preflight required';
  end if;
  -- Short, bounded exclusive-to-writers locks; do not disable triggers or
  -- cascade DDL. A changed schema or account list aborts instead of guessing.
  perform set_config('lock_timeout','5s',true);
  lock table auth.users in share row exclusive mode;
  select array_agg(nspname||'.'||relname order by nspname||'.'||relname)
    into actual from pg_class c join pg_namespace ns on ns.oid=c.relnamespace
    where nspname in ('public','acf_private') and relkind in ('r','p')
      and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e');
  if actual is distinct from expected_tables then raise exception 'Unexpected application table inventory; no cleanup'; end if;
  foreach rel in array expected_tables loop
    execute format('lock table %s in share row exclusive mode',rel::regclass);
  end loop;
  select user_id into strict owner_id from acf_private.system_owner;
  select generation into strict old_generation from acf_private.report_system_state;
  select md5(jsonb_build_object('owner',owner_id,'generation',old_generation,
    'auth',array(select id from auth.users order by id),
    'profiles',array(select id from public.profiles order by id),
    'config',(select to_jsonb(s) from public.system_settings s where id=1))::text) into observed;
  if observed is distinct from expected then raise exception 'Preflight snapshot changed; no cleanup'; end if;
  if (select count(*) from public.profiles where is_admin)<>1
     or not exists(select 1 from public.profiles where id=owner_id and active and is_admin and retired_at is null)
     or not exists(select 1 from auth.users where id=owner_id)
     or (select count(*) from public.system_settings)<>1
     or not exists(select 1 from public.system_settings where id=1)
     or (select count(*) from acf_private.logical_login_registry where user_id=owner_id)<>1
     or exists(select 1 from acf_private.owner_email_change_lock)
     or exists(select 1 from auth.users u where not exists(select 1 from public.profiles p where p.id=u.id))
     or exists(select 1 from acf_private.employee_purge_guard) then
    raise exception 'Owner/configuration/account consistency check failed';
  end if;
  if to_regclass('storage.objects') is not null then
    execute 'select count(*) from storage.objects' into n;
    if n<>0 then raise exception 'Storage is not empty; inspect independently before cleanup'; end if;
  end if;
  select to_jsonb(p) into strict owner_profile from public.profiles p where id=owner_id;
  select to_jsonb(u) into strict owner_auth from auth.users u where id=owner_id;
  select to_jsonb(s) into strict config from public.system_settings s where id=1;
  select coalesce(jsonb_agg(to_jsonb(p) order by to_jsonb(p)::text),'[]') into owner_prefs from public.user_preferences p where user_id=owner_id;
  select to_jsonb(l) into strict owner_registry from acf_private.logical_login_registry l where user_id=owner_id;
  select coalesce(jsonb_agg(to_jsonb(a) order by id),'[]') into owner_audit from acf_private.owner_email_audit a;
  -- Keep the generation guard active while deleting old drafts. The system
  -- generation is rotated only at the end, invalidating stale browser writes.
  perform set_config('request.headers',jsonb_build_object('x-report-generation',old_generation)::text,true);
  foreach rel in array clear_tables loop
    execute format('delete from %s where true',rel::regclass);
  end loop;
  delete from public.user_preferences where user_id<>owner_id;
  -- Retired profiles require the existing transaction-specific purge guard.
  -- Do not disable the protection trigger, even in this maintenance path.
  insert into acf_private.employee_purge_guard(employee_id,transaction_id)
    select id,txid_current() from public.profiles where id<>owner_id and retired_at is not null;
  delete from public.profiles where id<>owner_id;
  delete from acf_private.employee_purge_guard where true;
  delete from auth.refresh_tokens where user_id is distinct from owner_id::text;
  delete from auth.users where id<>owner_id;
  delete from acf_private.logical_login_registry where user_id<>owner_id;
  update acf_private.report_system_state set generation=gen_random_uuid() where generation=old_generation;

  -- The transaction fails before commit if any business row remains or if
  -- the owner's actual Auth row, profile, registry, preferences, security
  -- audit, or system configuration changes. Managed platform audits remain.
  foreach rel in array clear_tables loop
    execute format('select count(*) from %s',rel::regclass) into n;
    if n<>0 then raise exception 'Test data remains in %',rel; end if;
  end loop;
  if (select count(*) from auth.users)<>1 or (select count(*) from public.profiles)<>1
     or (select count(*) from acf_private.system_owner)<>1
     or (select count(*) from acf_private.employee_purge_guard)<>0
     or (select count(*) from acf_private.logical_login_registry)<>1
     or exists(select 1 from auth.sessions where user_id<>owner_id)
     or exists(select 1 from auth.identities where user_id<>owner_id)
     or exists(select 1 from auth.refresh_tokens where user_id is distinct from owner_id::text)
     or exists(select 1 from public.user_preferences where user_id<>owner_id)
     or (select to_jsonb(p) from public.profiles p where id=owner_id) is distinct from owner_profile
     or (select to_jsonb(u) from auth.users u where id=owner_id) is distinct from owner_auth
     or (select to_jsonb(s) from public.system_settings s where id=1) is distinct from config
     or (select coalesce(jsonb_agg(to_jsonb(p) order by to_jsonb(p)::text),'[]') from public.user_preferences p where user_id=owner_id) is distinct from owner_prefs
     or (select to_jsonb(l) from acf_private.logical_login_registry l where user_id=owner_id) is distinct from owner_registry
     or (select coalesce(jsonb_agg(to_jsonb(a) order by id),'[]') from acf_private.owner_email_audit a) is distinct from owner_audit
     or (select generation from acf_private.report_system_state) is not distinct from old_generation then
    raise exception 'Post-cleanup verification failed; rollback';
  end if;
end
$cleanup$;
