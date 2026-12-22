-- Run against the fully migrated isolated database. This only reads
-- privileges and invokes the deliberately public display-config RPC.
begin;
do $audit$
declare f record; helper regprocedure;
begin
 for f in
   select p.oid,n.nspname,p.proname,p.pronargs,p.prorettype,p.prosecdef,p.proconfig
   from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname in ('public','acf_private') and p.prokind='f'
     and not exists(select 1 from pg_depend d where d.classid='pg_proc'::regclass
       and d.objid=p.oid and d.deptype='e')
 loop
   -- Supabase may install an event-trigger helper; it cannot be invoked
   -- as an ordinary RPC. All other app functions except login display
   -- configuration must be inaccessible to anonymous clients.
   if has_function_privilege('anon',f.oid,'EXECUTE') and not
      (f.nspname='public' and f.pronargs=0 and
        ((f.proname='system_display_config' and f.prorettype='jsonb'::regtype)
         or (f.proname='rls_auto_enable' and f.prorettype='event_trigger'::regtype)))
   then raise exception 'anonymous app function exposed: %.%',f.nspname,f.proname; end if;
   if f.prosecdef and not (coalesce(f.proconfig,'{}'::text[])
      && array['search_path=""','search_path=pg_catalog'])
   then raise exception 'unsafe security-definer search_path: %.%',f.nspname,f.proname; end if;
   -- Internal predicates shared by RLS/invoker functions are intentionally
   -- executable by authenticated users; new private grants need review.
   if f.nspname='acf_private' and has_function_privilege('authenticated',f.oid,'EXECUTE')
     and f.proname not in ('allowed','can_manage_reports','can_read_team_profiles',
       'can_review','check_generation','employee_write_default','factory_today',
       'management_log_scope','management_log_visible','manages',
       'owner_session_current','report_access')
   then raise exception 'unexpected authenticated private function: %',f.proname; end if;
 end loop;

 foreach helper in array array[
   'public.acf_claim_owner_email_change(uuid,uuid,uuid)'::regprocedure,
   'public.acf_owner_auth_address(text)'::regprocedure,
   'public.acf_owner_email_available(uuid,uuid,text)'::regprocedure,
   'public.acf_owner_session_valid(uuid,uuid)'::regprocedure,
   'public.acf_release_owner_email_change(uuid,uuid)'::regprocedure
 ] loop
   if has_function_privilege('anon',helper,'EXECUTE')
     or has_function_privilege('authenticated',helper,'EXECUTE')
     or not has_function_privilege('service_role',helper,'EXECUTE')
   then raise exception 'owner email helper grant changed: %',helper; end if;
 end loop;
 if not has_function_privilege('authenticated','public.save_publication_draft(text,jsonb,uuid[],uuid)','EXECUTE')
 then raise exception 'idempotent publication save not accessible'; end if;
end $audit$;

set local role anon;
do $audit$
declare cfg jsonb; keys text[];
begin
 cfg:=public.system_display_config();
 select array_agg(key order by key) into keys from jsonb_object_keys(cfg) as k(key);
 if keys is distinct from array['default_language','system_name_en','system_name_es',
    'system_name_zh','unit_name_en','unit_name_es','unit_name_zh']
 then raise exception 'unexpected public configuration fields: %',keys; end if;
 begin
   perform public.acf_owner_auth_address('qa-no-account');
   raise exception 'anonymous owner lookup executed';
 exception when insufficient_privilege then null; end;
end $audit$;
reset role;
set local role authenticated;
do $audit$
begin
 begin
   perform public.acf_owner_auth_address('qa-no-account');
   raise exception 'authenticated owner lookup executed';
 exception when insufficient_privilege then null; end;
end $audit$;
rollback;
