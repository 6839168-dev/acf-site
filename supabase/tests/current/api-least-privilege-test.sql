-- Exact service-role allowlist and absence of direct destructive client grants.
-- These checks run after all migrations AND after restoring the candidate.
begin;
do $test$
declare r record; role_name text; priv text; permitted boolean;
  helpers oid[]:=array[
    'public.acf_owner_auth_address(text)'::regprocedure::oid,
    'public.acf_owner_session_valid(uuid,uuid)'::regprocedure::oid,
    'public.acf_claim_owner_email_change(uuid,uuid,uuid)'::regprocedure::oid,
    'public.acf_owner_email_available(uuid,uuid,text)'::regprocedure::oid,
    'public.acf_release_owner_email_change(uuid,uuid)'::regprocedure::oid,
    'acf_private.employee_write_default()'::regprocedure::oid
  ];
begin
  if exists(select 1 from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
    where d.defaclrole='postgres'::regrole and d.defaclnamespace='public'::regnamespace
      and d.defaclobjtype in ('r','S','f')
      and a.grantee in ('anon'::regrole,'authenticated'::regrole,'service_role'::regrole))
  then raise exception 'unexpected platform default grant to ACF API roles'; end if;

  for r in select p.oid,n.nspname,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','acf_private') and p.proowner='postgres'::regrole
      and p.prokind in ('f','p','w') and p.prorettype<>'event_trigger'::regtype
      and not exists(select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')
  loop
    if has_function_privilege('service_role',r.oid,'EXECUTE') is distinct from (r.oid=any(helpers)) then
      raise exception 'service-role routine grant mismatch %.%',r.nspname,r.proname;
    end if;
  end loop;
  for r in select c.oid,n.nspname,c.relname,c.relkind from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('public','acf_private') and c.relowner='postgres'::regrole and c.relkind in ('r','p','v','m','f','S')
      and not exists(select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e')
  loop
    if r.relkind='S' then
      foreach priv in array array['USAGE','SELECT','UPDATE'] loop
        if has_sequence_privilege('service_role',r.oid,priv) then
          raise exception 'service-role sequence grant % %',r.relname,priv;
        end if;
      end loop;
    else
      foreach priv in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'] loop
        permitted=r.nspname='public' and r.relname='profiles' and priv in ('SELECT','INSERT');
        if has_table_privilege('service_role',r.oid,priv) is distinct from permitted then
          raise exception 'service-role relation grant mismatch % %',r.relname,priv;
        end if;
      end loop;
      if r.nspname='public' then
        foreach role_name in array array['anon','authenticated'] loop
          foreach priv in array array['TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'] loop
            if has_table_privilege(role_name,r.oid,priv) then
              raise exception 'client has management grant % % %',role_name,r.relname,priv;
            end if;
          end loop;
        end loop;
      end if;
    end if;
  end loop;
  if to_regprocedure('acf_private.purge_expired_reports()') is not null
    or to_regprocedure('acf_private.purge_expired_plans()') is not null
    or exists(select 1 from cron.job where jobname like 'acf-expire-%' or command ~* 'purge_expired_(reports|plans)') then
    raise exception 'obsolete automatic recycle cleanup remains';
  end if;
end
$test$;
rollback;
