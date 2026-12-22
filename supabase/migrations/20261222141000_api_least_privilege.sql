-- Restore least privilege on ACF-owned application objects. Hosted and local
-- Supabase have different default grants. Preserve all explicit client
-- SELECT/INSERT/UPDATE/DELETE grants, RLS, owners, and platform objects.
alter default privileges for role postgres in schema public revoke all privileges on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all privileges on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all privileges on functions from anon, authenticated, service_role;
-- PostgreSQL's global PUBLIC EXECUTE default remains a separate concern:
-- every new ACF routine must explicitly revoke PUBLIC and grant intended roles.

do $acl$
declare r record;
begin
  for r in
    select n.nspname,c.relname,c.relkind
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('public','acf_private') and c.relowner='postgres'::regrole
      and c.relkind in ('r','p','v','m','f','S')
      and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e')
  loop
    if r.relkind='S' then
      execute format('revoke all privileges on sequence %I.%I from service_role',r.nspname,r.relname);
    else
      execute format('revoke all privileges on table %I.%I from service_role',r.nspname,r.relname);
      if r.nspname='public' then
        execute format('revoke truncate, references, trigger, maintain on table %I.%I from anon, authenticated',r.nspname,r.relname);
      end if;
    end if;
  end loop;
  -- The only explicit service-role relation grant in the existing hosted
  -- application; keep the original employee provisioning contract.
  grant select, insert on public.profiles to service_role;

  for r in
    select n.nspname,p.proname,case when p.prokind='p' then 'procedure' else 'function' end as kind,
      pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','acf_private') and p.proowner='postgres'::regrole
      and p.prokind in ('f','p','w') and p.prorettype<>'event_trigger'::regtype
      and not exists(select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')
  loop
    execute format('revoke all privileges on %s %I.%I(%s) from service_role',r.kind,r.nspname,r.proname,r.args);
  end loop;
  -- Explicit service-only helpers used in the three Edge Functions, plus
  -- the historical employee default predicate used during provisioning.
  grant execute on function public.acf_owner_auth_address(text),
    public.acf_owner_session_valid(uuid,uuid),
    public.acf_claim_owner_email_change(uuid,uuid,uuid),
    public.acf_owner_email_available(uuid,uuid,text),
    public.acf_release_owner_email_change(uuid,uuid),
    acf_private.employee_write_default() to service_role;
end
$acl$;

-- These two disabled compatibility functions only return 0. No application
-- caller remains and the administrator-only retention migration unscheduled
-- the jobs. Fail closed if a scheduled invocation has reappeared; no CASCADE.
do $jobs$
begin
  if exists(select 1 from cron.job where jobname in ('acf-expire-report-recycle-bin','acf-expire-plan-recycle-bin')
    or command ~* 'purge_expired_(reports|plans)') then
    raise exception 'Automatic recycle cleanup must remain disabled';
  end if;
end
$jobs$;
drop function if exists acf_private.purge_expired_reports();
drop function if exists acf_private.purge_expired_plans();
