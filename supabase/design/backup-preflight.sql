-- Validate report records without rewriting historical names or enforcing today's submission deadline.
create function acf_private.validate_backup_work_item(item jsonb)
returns void language plpgsql immutable set search_path='' as $work_item$
declare hours numeric; k text;
begin
 if jsonb_typeof(item) is distinct from 'object' then raise exception '备份数据结构无效';end if;
 foreach k in array array['shift','job','status'] loop
  if jsonb_typeof(item->k) is distinct from 'string' or length(btrim(item->>k))=0 then raise exception '备份数据结构无效';end if;
 end loop;
 if item->>'status' not in ('完成','未完成') or jsonb_typeof(item->'hours') is distinct from 'number' then raise exception '备份数据结构无效';end if;
 hours:=(item->>'hours')::numeric;
 if hours<0.01 or hours>24 or hours<>round(hours,2) then raise exception '备份数据结构无效';end if;
 foreach k in array array['area','line','note'] loop
  if item ? k and jsonb_typeof(item->k) not in ('string','null') then raise exception '备份数据结构无效';end if;
 end loop;
 if item ? 'item_id' and jsonb_typeof(item->'item_id') is distinct from 'null' then
  if jsonb_typeof(item->'item_id') is distinct from 'string' then raise exception '备份数据结构无效';end if;
  perform (item->>'item_id')::uuid;
 end if;
exception when data_exception then raise exception '备份数据结构无效';
end $work_item$;
revoke all on function acf_private.validate_backup_work_item(jsonb) from public,anon,authenticated;

create function acf_private.validate_backup_work_items(items jsonb)
returns void language plpgsql immutable set search_path='' as $work_items$
declare item jsonb;
begin
 if jsonb_typeof(items) is distinct from 'array' then raise exception '备份数据结构无效';end if;
 for item in select value from jsonb_array_elements(items) loop
  perform acf_private.validate_backup_work_item(item);
 end loop;
end $work_items$;
revoke all on function acf_private.validate_backup_work_items(jsonb) from public,anon,authenticated;

create function acf_private.validate_backup_reports(business jsonb)
returns void language plpgsql stable set search_path='' as $reports$
declare item jsonb; k text; d public.work_drafts%rowtype; v public.report_versions%rowtype; q public.report_requests%rowtype;
begin
 foreach k in array array['work_drafts','report_versions','report_requests'] loop
  for item in select value from jsonb_array_elements(business->k) loop
   if jsonb_typeof(item->'user_id') is distinct from 'string'
    or jsonb_typeof(item->'work_date') is distinct from 'string'
    or item->>'work_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception '备份数据结构无效';end if;
   if k='work_drafts' then
    d:=jsonb_populate_record(null::public.work_drafts,item);
    if d.id is null or d.user_id is null or d.work_date is null or d.change_token is null or d.created_at is null then raise exception '备份数据结构无效';end if;
    perform acf_private.validate_backup_work_item(item);
   elsif k='report_versions' then
    v:=jsonb_populate_record(null::public.report_versions,item);
    if v.user_id is null or v.work_date is null or v.revision is null or v.revision<1
     or jsonb_typeof(item->'revision') is distinct from 'number' or v.recorded_at is null or v.effective_submitted_at is null then raise exception '备份数据结构无效';end if;
    perform acf_private.validate_backup_work_items(v.items);
   else
    q:=jsonb_populate_record(null::public.report_requests,item);
    if q.id is null or q.user_id is null or q.work_date is null or q.base_revision is null or q.base_revision<0
     or jsonb_typeof(item->'base_revision') is distinct from 'number'
     or q.status is null or q.status not in ('pending','approved','returned','cancelled') then raise exception '备份数据结构无效';end if;
    perform acf_private.validate_backup_work_items(q.items);
   end if;
  end loop;
 end loop;
exception when data_exception then raise exception '备份数据结构无效';
end $reports$;
revoke all on function acf_private.validate_backup_reports(jsonb) from public,anon,authenticated;

create function acf_private.validate_backup_plan_items(items jsonb)
returns void language plpgsql immutable set search_path='' as $items$
begin
 if jsonb_typeof(items) is distinct from 'array' then raise exception '备份数据结构无效';end if;
 if exists(select 1 from jsonb_array_elements(items) item where jsonb_typeof(item) is distinct from 'object' or jsonb_typeof(item->'content') is distinct from 'string' or length(btrim(item->>'content'))=0) then raise exception '备份数据结构无效';end if;
end $items$;
revoke all on function acf_private.validate_backup_plan_items(jsonb) from public,anon,authenticated;

-- Candidate: validate exported plan records against their actual table types and business constraints.
-- Read-only; historical reviewed/recorded actors need not still have active accounts.
create function acf_private.validate_backup_plans(business jsonb)
returns void language plpgsql stable set search_path='' as $plans$
declare item jsonb; k text; field text; starts date; ends date;
 d public.plan_drafts%rowtype; v public.plan_versions%rowtype; q public.plan_requests%rowtype; t acf_private.plan_tasks%rowtype;
begin
 foreach k in array array['plan_drafts','plan_versions','plan_requests','plan_tasks'] loop
  for item in select value from jsonb_array_elements(business->k) loop
   -- Require actual JSON string dates, not permissive PostgreSQL date aliases.
   foreach field in array array['user_id','period_start','period_end'] loop
    if jsonb_typeof(item->field) is distinct from 'string' then raise exception '备份数据结构无效';end if;
   end loop;
   if item->>'period_start' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or item->>'period_end' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception '备份数据结构无效';end if;
   starts:=(item->>'period_start')::date;ends:=(item->>'period_end')::date;
   if ends<starts then raise exception '备份数据结构无效';end if;
   if k='plan_drafts' then
    d:=jsonb_populate_record(null::public.plan_drafts,item);
    if d.id is null or d.user_id is null or d.change_token is null or d.created_at is null or d.updated_at is null
      or jsonb_typeof(item->'content') is distinct from 'string' or length(btrim(d.content))=0 then raise exception '备份数据结构无效';end if;
   elsif k='plan_versions' then
    v:=jsonb_populate_record(null::public.plan_versions,item);
    if v.user_id is null or v.revision is null or v.revision<1 or jsonb_typeof(item->'revision') is distinct from 'number'
      or v.recorded_by is null or v.recorded_at is null or v.effective_submitted_at is null then raise exception '备份数据结构无效';end if;
    perform acf_private.validate_backup_plan_items(v.items);
   elsif k='plan_requests' then
    q:=jsonb_populate_record(null::public.plan_requests,item);
    if q.id is null or q.user_id is null or q.base_revision is null or q.base_revision<0
      or jsonb_typeof(item->'base_revision') is distinct from 'number' or q.requested_at is null
      or q.status is null or q.status not in ('pending','approved','returned','cancelled')
      or (q.status='pending' and (q.reviewed_at is not null or q.reviewed_by is not null))
      or (q.status<>'pending' and (q.reviewed_at is null or q.reviewed_by is null)) then raise exception '备份数据结构无效';end if;
    perform acf_private.validate_backup_plan_items(q.original_items);
    perform acf_private.validate_backup_plan_items(q.proposed_items);
   else
    t:=jsonb_populate_record(null::acf_private.plan_tasks,item);
    if t.id is null or t.user_id is null or t.created_at is null or t.task_type is null or t.task_type not in ('revision','late')
      or (t.completed_at is not null and t.cancelled_at is not null) then raise exception '备份数据结构无效';end if;
   end if;
  end loop;
 end loop;
exception when data_exception then raise exception '备份数据结构无效';
end $plans$;
revoke all on function acf_private.validate_backup_plans(jsonb) from public,anon,authenticated;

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
  perform acf_private.validate_backup_plans(business);
  perform acf_private.validate_backup_reports(business);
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
