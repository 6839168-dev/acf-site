-- ACF initialization contract, read-only. Run with psql -X -qAt -v ON_ERROR_STOP=1
-- against the isolated CI databases *before* creating the Auth fixtures.
-- One ordered JSON record per object: no OIDs, timestamps, generation UUIDs
-- or business row contents. Both migration paths must produce the same inventory.
begin isolation level repeatable read read only;
set local search_path = pg_catalog;

do $$
begin
  if (select count(*) from public.system_settings where id=1) <> 1
     or (select count(*) from acf_private.report_system_state where singleton and generation is not null) <> 1 then
    raise exception 'ACF initialization is missing its configuration or generation singleton';
  end if;
  if exists (select 1 from public.profiles)
     or exists (select 1 from acf_private.system_owner)
     or exists (select 1 from auth.users) then
    raise exception 'ACF initialization inventory requires an empty, isolated database';
  end if;
  if exists (select 1 from cron.job where jobname in ('acf-expire-report-recycle-bin','acf-expire-plan-recycle-bin')) then
    raise exception 'ACF recycle-bin automatic cleanup must stay disabled';
  end if;
end
$$;

with app_schemas as (
  select * from pg_namespace where nspname in ('public','acf_private')
), app_relations as (
  select c.*, format('%I.%I',n.nspname,c.relname) as object_name
  from pg_class c join app_schemas n on n.oid=c.relnamespace
  where c.relkind in ('r','p','v','m','S','f')
    and not exists (select 1 from pg_depend d where d.classid='pg_class'::regclass
                    and d.objid=c.oid and d.deptype='e')
), app_routines as (
  select p.*, format('%I.%I(%s)',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid)) as object_name
  from pg_proc p join app_schemas n on n.oid=p.pronamespace
  where p.prokind in ('f','p','w')
    and not exists (select 1 from pg_depend d where d.classid='pg_proc'::regclass
                    and d.objid=p.oid and d.deptype='e')
), inventory(kind,object_name,details) as (
  select 'schema',n.nspname::text,jsonb_build_object(
    'owner',pg_get_userbyid(n.nspowner),
    'acl',array(select x::text from unnest(coalesce(n.nspacl,acldefault('n',n.nspowner))) x order by x::text collate "C"))
  from app_schemas n
  union all
  select 'relation',r.object_name,jsonb_build_object(
    'kind',r.relkind,'owner',pg_get_userbyid(r.relowner),'persistence',r.relpersistence,
    'rls',r.relrowsecurity,'force_rls',r.relforcerowsecurity,'replica_identity',r.relreplident,
    'options',array(select x from unnest(r.reloptions) x order by x collate "C"),
    'acl',array(select x::text from unnest(coalesce(r.relacl,acldefault(
      case when r.relkind='S' then 's'::"char" else 'r'::"char" end,r.relowner))) x order by x::text collate "C"),
    'view',case when r.relkind in ('v','m') then pg_get_viewdef(r.oid,false) end,
    'partition_key',case when r.relkind='p' then pg_get_partkeydef(r.oid) end,
    'partition_bound',pg_get_expr(r.relpartbound,r.oid))
  from app_relations r
  union all
  select 'column',format('%s.%I',r.object_name,a.attname),jsonb_build_object(
    'position',row_number() over (partition by r.oid order by a.attnum),
    'type',format_type(a.atttypid,a.atttypmod),'not_null',a.attnotnull,
    'default',pg_get_expr(d.adbin,d.adrelid),'identity',a.attidentity,'generated',a.attgenerated,
    'collation',case when a.attcollation<>0 then a.attcollation::regcollation::text end,
    'acl',array(select x::text from unnest(a.attacl) x order by x::text collate "C"))
  from app_relations r join pg_attribute a on a.attrelid=r.oid
  left join pg_attrdef d on d.adrelid=r.oid and d.adnum=a.attnum
  where a.attnum>0 and not a.attisdropped
  union all
  select 'constraint',format('%s.%I',r.object_name,c.conname),jsonb_build_object(
    'definition',pg_get_constraintdef(c.oid,false),'validated',c.convalidated)
  from app_relations r join pg_constraint c on c.conrelid=r.oid
  union all
  select 'index',format('%s.%I',r.object_name,i.relname),jsonb_build_object(
    'definition',pg_get_indexdef(i.oid),'valid',x.indisvalid,'ready',x.indisready)
  from app_relations r join pg_index x on x.indrelid=r.oid join pg_class i on i.oid=x.indexrelid
  union all
  select 'sequence',r.object_name,jsonb_build_object(
    'type',format_type(s.seqtypid,null),'start',s.seqstart,'increment',s.seqincrement,
    'min',s.seqmin,'max',s.seqmax,'cache',s.seqcache,'cycle',s.seqcycle,
    'owned_by',(select format('%I.%I.%I',n.nspname,t.relname,a.attname)
      from pg_depend d join pg_class t on t.oid=d.refobjid
      join pg_namespace n on n.oid=t.relnamespace
      join pg_attribute a on a.attrelid=t.oid and a.attnum=d.refobjsubid
      where d.classid='pg_class'::regclass and d.objid=r.oid and d.refclassid='pg_class'::regclass
        and d.deptype in ('a','i')))
  from app_relations r join pg_sequence s on s.seqrelid=r.oid
  union all
  select 'routine',p.object_name,jsonb_build_object(
    'owner',pg_get_userbyid(p.proowner),'security_definer',p.prosecdef,
    'definition_md5',md5(pg_get_functiondef(p.oid)),
    'acl',array(select x::text from unnest(coalesce(p.proacl,acldefault('f',p.proowner))) x order by x::text collate "C"))
  from app_routines p
  union all
  select 'policy',format('%s.%I',r.object_name,p.polname),jsonb_build_object(
    'command',p.polcmd,'permissive',p.polpermissive,
    'roles',array(select case when role_id=0 then 'PUBLIC' else pg_get_userbyid(role_id)::text end
                  from unnest(p.polroles) role_id order by (case when role_id=0 then 'PUBLIC' else pg_get_userbyid(role_id)::text end) collate "C"),
    'using',pg_get_expr(p.polqual,p.polrelid),'check',pg_get_expr(p.polwithcheck,p.polrelid))
  from app_relations r join pg_policy p on p.polrelid=r.oid
  union all
  -- Include triggers on auth.users (and other platform tables) when their
  -- implementation belongs to ACF. A schema-only dump of public/private
  -- by itself would miss these account-protection hooks.
  select 'trigger',format('%I.%I.%I',n.nspname,c.relname,t.tgname),jsonb_build_object(
    'definition',pg_get_triggerdef(t.oid,false),'enabled',t.tgenabled)
  from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
  where not t.tgisinternal and (t.tgrelid in (select oid from app_relations)
                                 or t.tgfoid in (select oid from app_routines))
  union all
  select 'event_trigger',e.evtname::text,jsonb_build_object(
    'event',e.evtevent,'enabled',e.evtenabled,'owner',pg_get_userbyid(e.evtowner),
    'routine',p.object_name,'tags',array(select x from unnest(e.evttags) x order by x collate "C"))
  from pg_event_trigger e join app_routines p on p.oid=e.evtfoid
  union all
  select 'default_acl',format('%s/%s/%s',pg_get_userbyid(d.defaclrole),coalesce(n.nspname::text,'GLOBAL'),d.defaclobjtype),
    jsonb_build_object('acl',array(select x::text from unnest(d.defaclacl) x order by x::text collate "C"))
  from pg_default_acl d left join pg_namespace n on n.oid=d.defaclnamespace
  where d.defaclnamespace in (select oid from app_schemas)
     or (d.defaclnamespace=0 and d.defaclrole in (
        select relowner from app_relations union select proowner from app_routines))
)
select jsonb_build_object('kind',kind,'object',object_name,'details',details)
from inventory order by kind collate "C",object_name collate "C";

-- The singleton values are part of initialization, not just their table DDL.
-- The generation UUID must exist but must be different in each fresh database.
select jsonb_build_object('kind','seed','object','public.system_settings','details',to_jsonb(s))
from public.system_settings s order by id;
select jsonb_build_object('kind','seed','object','acf_private.report_system_state',
  'details',jsonb_build_object('singleton',singleton,'has_generation',generation is not null))
from acf_private.report_system_state order by singleton;

-- Counts expose accidental fixture/seed leakage without serializing users or
-- operational records. The config contents above are intentionally explicit.
select format('select jsonb_build_object(''kind'',''row_count'',''object'',%L,''details'',count(*)) from %I.%I;',
  format('%I.%I',n.nspname,c.relname),n.nspname,c.relname)
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname in ('public','acf_private') and c.relkind in ('r','p')
order by n.nspname collate "C",c.relname collate "C"
\gexec

-- ACF's scheduled jobs must not reappear after the recycle-retention change.
-- Job IDs and execution history are deliberately ignored.
select jsonb_build_object('kind','cron','object',jobname,'details',
  jsonb_build_object('schedule',schedule,'command',command,'active',active,'role',username,'database',database))
from cron.job where jobname like 'acf-%' order by jobname collate "C";
select jsonb_build_object('kind','cron_count','object','acf','details',count(*))
from cron.job where jobname like 'acf-%';

rollback;
