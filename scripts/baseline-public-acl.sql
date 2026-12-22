-- Generate the original public application API grants as SQL.
-- The local Supabase stack already assigns default privileges when a new
-- object is created. A schema-only dump assumes objects are created with
-- ordinary PostgreSQL defaults; on restore, platform defaults can add
-- privileges absent in the source. Rebuild the three Supabase API roles'
-- grants from the verified source, without touching extension objects or
-- ownership, roles outside anon/authenticated/service_role, RLS, or the
-- platform's other-role defaults. service_role must also be replayed:
-- a hosted-only or authenticated-only application RPC may explicitly withhold it.
set search_path = pg_catalog;
with relations as (
  select c.oid, c.relkind, c.relacl, c.relowner,
    format('%s %I.%I',case when c.relkind='S' then 'SEQUENCE' else 'TABLE' end,n.nspname,c.relname) as target
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind in ('r','p','v','m','f','S')
    and c.relowner='postgres'::regrole
    and not exists (select 1 from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e')
), objects as (
  select target,coalesce(relacl,acldefault(case when relkind='S' then 's'::"char" else 'r'::"char" end,relowner)) acl
  from relations
  union all
  select format('%s %I.%I(%s)',case when p.prokind='p' then 'PROCEDURE' else 'FUNCTION' end,
    n.nspname,p.proname,pg_get_function_identity_arguments(p.oid)),
    coalesce(p.proacl,acldefault('f',p.proowner))
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.prokind in ('f','p','w') and p.proowner='postgres'::regrole
    and not exists (select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')
), statements as (
  select 0 as phase,target as object_name,
    format('REVOKE ALL PRIVILEGES ON %s FROM anon, authenticated, service_role;',target) as statement
  from objects
  union all
  select 1,o.target,
    format('GRANT %s ON %s TO %I%s;',string_agg(a.privilege_type,', ' order by a.privilege_type),
      o.target,pg_get_userbyid(a.grantee),case when a.is_grantable then ' WITH GRANT OPTION' else '' end)
  from objects o cross join lateral aclexplode(o.acl) a
  where a.grantee in ('anon'::regrole,'authenticated'::regrole,'service_role'::regrole)
  group by o.target,a.grantee,a.is_grantable
  union all
  -- Table-level REVOKE may also clear column grants. Recreate any source
  -- column grants explicitly; do not assume the current schema has none.
  select 2,r.target,
    format('GRANT %s (%I) ON %s TO %I%s;',g.privilege_type,a.attname,r.target,
      pg_get_userbyid(g.grantee),case when g.is_grantable then ' WITH GRANT OPTION' else '' end)
  from relations r join pg_attribute a on a.attrelid=r.oid
  cross join lateral aclexplode(a.attacl) g
  where a.attnum>0 and not a.attisdropped
    and g.grantee in ('anon'::regrole,'authenticated'::regrole,'service_role'::regrole)
  union all
  -- Replay postgres-owned public defaults too. pg_dump may emit grants but
  -- not revoke pre-existing platform defaults. Do not touch supabase_admin
  -- or global defaults (including PostgreSQL's built-in PUBLIC EXECUTE).
  select 3,kind,
    format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL PRIVILEGES ON %s FROM anon, authenticated, service_role;',kind)
  from (values ('TABLES'),('SEQUENCES'),('FUNCTIONS')) v(kind)
  union all
  select 4,case d.defaclobjtype when 'r' then 'TABLES' when 'S' then 'SEQUENCES' when 'f' then 'FUNCTIONS' end,
    format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT %s ON %s TO %I%s;',
      string_agg(a.privilege_type,', ' order by a.privilege_type),
      case d.defaclobjtype when 'r' then 'TABLES' when 'S' then 'SEQUENCES' when 'f' then 'FUNCTIONS' end,
      pg_get_userbyid(a.grantee),case when a.is_grantable then ' WITH GRANT OPTION' else '' end)
  from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
  where d.defaclrole='postgres'::regrole and d.defaclnamespace='public'::regnamespace
    and d.defaclobjtype in ('r','S','f') and a.grantee in ('anon'::regrole,'authenticated'::regrole,'service_role'::regrole)
  group by d.defaclobjtype,a.grantee,a.is_grantable
)
select statement from statements order by phase,object_name collate "C",statement collate "C";
