-- Validate only configuration fields exported by the existing backup format.
-- This function is read-only and cannot be called by application clients.
create function acf_private.validate_backup_configuration(configuration jsonb)
returns void language plpgsql stable set search_path='' as $validate$
declare k text; days numeric;
begin
 if jsonb_typeof(configuration->'factory_timezone') is distinct from 'string'
 or not exists(select 1 from pg_catalog.pg_timezone_names where name=configuration->>'factory_timezone') then
  raise exception '备份时区无效';
 end if;
 if jsonb_typeof(configuration->'submission_deadline_days') is distinct from 'null' then
  if jsonb_typeof(configuration->'submission_deadline_days') is distinct from 'number' then raise exception '备份数据结构无效';end if;
  days:=(configuration->>'submission_deadline_days')::numeric;
  if days not in (1,2,3,5,7,15,30) then raise exception '备份数据结构无效';end if;
 end if;
 foreach k in array array['areas','lines','quick_words'] loop
  if jsonb_array_length(configuration->k) > (case when k='quick_words' then 60 else 100 end) then raise exception '备份数据结构无效';end if;
  -- Preserve names verbatim; reject invalid values rather than silently repairing.
  if exists(select 1 from jsonb_array_elements_text((configuration->k)||(configuration->('inactive_'||k))) as labels(label)
    where char_length(label)>100 or label !~ '[^[:space:]]')
  then raise exception '备份数据结构无效';end if;
  if exists(select label from jsonb_array_elements_text((configuration->k)||(configuration->('inactive_'||k))) as labels(label)
    group by label having count(*)>1)
  then raise exception '备份数据结构无效';end if;
 end loop;
end $validate$;
revoke all on function acf_private.validate_backup_configuration(jsonb) from public,anon,authenticated;

-- Read-only backup preflight; no restore, delete, update, or authentication writes.
-- PostgreSQL JSONB canonical serialization matches the exporter checksum.
create function public.preview_backup_restore(backup jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $preview$
declare kind text; payload jsonb; business jsonb; configuration jsonb; expected jsonb; counts jsonb; current_counts jsonb; k text; missing_users bigint:=0; owner_matches boolean:=true;
begin
 if auth.uid() is null or not coalesce(acf_private.allowed('admin'),false) then
  raise exception '没有备份权限' using errcode='42501';
 end if;
 if jsonb_typeof(backup) is distinct from 'object' or backup->'schema_version' is distinct from '1'::jsonb
 or jsonb_typeof(backup->'data') is distinct from 'object' then raise exception '备份格式无效';end if;
 kind:=case backup->>'format' when 'openaa-business-backup-v1' then 'business' when 'openaa-configuration-backup-v1' then 'configuration' when 'openaa-full-backup-v1' then 'full' end;
 if kind is null then raise exception '备份格式无效';end if;
 payload:=backup->'data';
 if backup->>'checksum' is distinct from acf_private.backup_checksum(payload) then raise exception '备份校验失败';end if;
 if kind='full' then
  expected:=public.export_full_backup()->'data';
  if backup->'authentication_included' is distinct from 'false'::jsonb then raise exception '备份格式无效';end if;
  if (select array_agg(key order by key) from jsonb_object_keys(payload) key) is distinct from
     (select array_agg(key order by key) from jsonb_object_keys(expected) key) then raise exception '备份数据结构无效';end if;
  owner_matches:=payload->>'owner_id'=auth.uid()::text;
  if owner_matches is distinct from true then raise exception '备份管理员身份不匹配';end if;
  foreach k in array array['employees','user_preferences','operation_grants','operation_grant_audit','employee_identity_log','report_management_logs','owner_email_audit'] loop
   if jsonb_typeof(payload->k) is distinct from 'array' then raise exception '备份数据结构无效';end if;
  end loop;
  if (select count(*) from jsonb_array_elements(payload->'employees') p where p->'is_admin'='true'::jsonb)<>1
   or not exists(select 1 from jsonb_array_elements(payload->'employees') p where p->>'id'=auth.uid()::text and p->'is_admin'='true'::jsonb and p->'active'='true'::jsonb)
   then raise exception '备份管理员身份不匹配';end if;
  business:=payload->'business'; configuration:=payload->'configuration';
 elsif kind='business' then business:=payload;
 else configuration:=payload;
 end if;
 if kind in ('business','full') then
  expected:=public.export_business_backup()->'data';
  if jsonb_typeof(business) is distinct from 'object' then raise exception '备份数据结构无效';end if;
  if (select array_agg(key order by key) from jsonb_object_keys(business) key) is distinct from
     (select array_agg(key order by key) from jsonb_object_keys(expected) key) then raise exception '备份数据结构无效';end if;
  for k in select jsonb_object_keys(expected) loop
   if jsonb_typeof(business->k) is distinct from 'array' then raise exception '备份数据结构无效';end if;
   if exists(select 1 from jsonb_array_elements(business->k) item where jsonb_typeof(item) is distinct from 'object') then raise exception '备份数据结构无效';end if;
  end loop;
  select jsonb_object_agg(key,jsonb_array_length(value)) into counts from jsonb_each(business);
  select jsonb_object_agg(key,jsonb_array_length(value)) into current_counts from jsonb_each(expected);
  if kind='business' and backup->'counts' is distinct from counts then raise exception '备份记录数量不匹配';end if;
  -- Every record owner must resolve to a current employee. Historical actor IDs are separate.
  select count(distinct owners.id) into missing_users from (
   select coalesce(item->>'user_id',item->>'employee',item->>'reviewer_id') id
   from jsonb_each(business) t cross join lateral jsonb_array_elements(t.value) item
  ) owners where owners.id is not null and not exists(select 1 from public.profiles p where p.id::text=owners.id);
 end if;
 if kind in ('configuration','full') then
  expected:=public.export_configuration_backup()->'data';
  if jsonb_typeof(configuration) is distinct from 'object' then raise exception '备份数据结构无效';end if;
  if (select array_agg(key order by key) from jsonb_object_keys(configuration) key) is distinct from
     (select array_agg(key order by key) from jsonb_object_keys(expected) key) then raise exception '备份数据结构无效';end if;
  foreach k in array array['areas','inactive_areas','lines','inactive_lines','quick_words','inactive_quick_words'] loop
   if jsonb_typeof(configuration->k) is distinct from 'array' then raise exception '备份数据结构无效';end if;
   if exists(select 1 from jsonb_array_elements(configuration->k) item where jsonb_typeof(item) is distinct from 'string') then raise exception '备份数据结构无效';end if;
  end loop;
  perform acf_private.validate_backup_configuration(configuration);
 end if;
 return jsonb_build_object('kind',kind,'checksum_valid',true,'counts',counts,'current_counts',current_counts,
 'missing_current_employees',missing_users,'owner_matches',owner_matches,'restore_enabled',false,
 'preflight_scope','checksum_structure_and_current_record_owners');
end $preview$;
revoke all on function public.preview_backup_restore(jsonb) from public,anon,authenticated;
grant execute on function public.preview_backup_restore(jsonb) to authenticated;
