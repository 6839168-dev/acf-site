-- Validate full-backup application identities, never Auth credentials.
-- Historical audit actors may have been removed; do not require current profiles for them.
create function acf_private.validate_backup_full_identity(payload jsonb)
returns void language plpgsql stable set search_path='' as $identities$
declare item jsonb; field text; k text; section record; owner uuid; person uuid;
 g acf_private.operation_grants%rowtype; p public.user_preferences%rowtype;
begin
 owner:=(payload->>'owner_id')::uuid;
 for item in select value from jsonb_array_elements(payload->'employees') loop
  if jsonb_typeof(item) is distinct from 'object' then raise exception '备份数据结构无效';end if;
  if (select array_agg(key order by key) from jsonb_object_keys(item) key) is distinct from
    array['active','display_name','id','is_admin','is_leader','login_account','retired_at']::text[] then raise exception '备份数据结构无效';end if;
  if jsonb_typeof(item->'id') is distinct from 'string' or jsonb_typeof(item->'display_name') is distinct from 'string'
    or length(btrim(item->>'display_name'))=0 then raise exception '备份数据结构无效';end if;
  person:=(item->>'id')::uuid;
  foreach field in array array['active','is_admin','is_leader'] loop
   if jsonb_typeof(item->field) is distinct from 'boolean' then raise exception '备份数据结构无效';end if;
  end loop;
  if jsonb_typeof(item->'login_account') not in ('string','null') or jsonb_typeof(item->'retired_at') not in ('string','null') then raise exception '备份数据结构无效';end if;
  if item->>'retired_at' is not null then
   perform (item->>'retired_at')::timestamptz;
   if (item->>'active')::boolean or person=owner then raise exception '备份数据结构无效';end if;
  end if;
 end loop;
 if exists(select 1 from jsonb_array_elements(payload->'employees') e group by (e->>'id')::uuid having count(*)>1)
 or exists(select 1 from jsonb_array_elements(payload->'employees') e where nullif(btrim(e->>'login_account'),'') is not null
 group by lower(btrim(e->>'login_account')) having count(*)>1) then raise exception '备份数据结构无效';end if;
 for section in select * from (values
  ('user_preferences','public.user_preferences'::regclass),
  ('operation_grants','acf_private.operation_grants'::regclass),
  ('operation_grant_audit','acf_private.operation_grant_audit'::regclass),
  ('employee_identity_log','acf_private.employee_identity_log'::regclass),
  ('report_management_logs','public.report_management_logs'::regclass),
  ('owner_email_audit','acf_private.owner_email_audit'::regclass)
 ) as entries(name,relation) loop
  if exists(select 1 from jsonb_array_elements(payload->section.name) e where jsonb_typeof(e) is distinct from 'object') then raise exception '备份数据结构无效';end if;
  perform acf_private.validate_backup_unique_keys(payload->section.name,section.relation);
 end loop;
 for item in select value from jsonb_array_elements(payload->'user_preferences') loop
  p:=jsonb_populate_record(null::public.user_preferences,item);
  if p.user_id is null or not exists(select 1 from jsonb_array_elements(payload->'employees') e where (e->>'id')::uuid=p.user_id)
   or p.default_shift is null or length(btrim(p.default_shift))=0
   or jsonb_typeof(item->'show_personal_functions') is distinct from 'boolean'
   or (p.interface_language is not null and p.interface_language not in ('zh-CN','en','es'))
   or (item ? 'quick_words' and jsonb_typeof(item->'quick_words') not in ('array','null'))
  then raise exception '备份数据结构无效';end if;
  if jsonb_typeof(item->'quick_words')='array' then
   if exists(select 1 from jsonb_array_elements(item->'quick_words') w where jsonb_typeof(w) is distinct from 'string') then raise exception '备份数据结构无效';end if;
  end if;
 end loop;
 for item in select value from jsonb_array_elements(payload->'operation_grants') loop
  g:=jsonb_populate_record(null::acf_private.operation_grants,item);
  if g.holder is null or g.holder=owner or g.granted_by is distinct from owner or g.granted_at is null
   or g.permission is null or g.permission not in (
    'can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks',
    'can_manage_reports','can_restore_reports','can_read_logs','can_purge_reports',
    'can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status',
    'can_retire_accounts','can_create_employees','can_set_deadline','can_edit_catalog','can_clean_test_data',
    'can_publish_arrangements','can_publish_notices')
   or not exists(select 1 from jsonb_array_elements(payload->'employees') e where (e->>'id')::uuid=g.holder)
  then raise exception '备份数据结构无效';end if;
 end loop;
 -- Audit history is not an instruction to create or modify a login.
 if exists(select 1 from jsonb_array_elements(payload->'owner_email_audit') e
   where (e->>'owner_id')::uuid is distinct from owner) then raise exception '备份管理员身份不匹配';end if;
exception when data_exception then raise exception '备份数据结构无效';
end $identities$;
revoke all on function acf_private.validate_backup_full_identity(jsonb) from public,anon,authenticated;

-- Match actual database primary/unique keys in the backup itself, not current live rows.
-- Use the typed catalog-backed composite records to normalize UUID/date representations.
create function acf_private.validate_backup_unique_keys(records jsonb, relation regclass)
returns void language plpgsql stable set search_path='' as $keys$
declare key_columns text; nonnull_columns text; duplicate_found boolean; idx record;
begin
 for idx in
  select i.indexrelid,i.indisprimary,i.indnkeyatts,i.indkey
  from pg_catalog.pg_index i
  where i.indrelid=relation and i.indisunique and i.indisvalid and i.indpred is null and i.indexprs is null
 loop
  select string_agg(format('%I',a.attname),',' order by keys.ord),string_agg(format('%I is not null',a.attname),' and ' order by keys.ord) into key_columns,nonnull_columns
  from unnest(idx.indkey) with ordinality keys(attnum,ord)
  join pg_catalog.pg_attribute a on a.attrelid=relation and a.attnum=keys.attnum
  where keys.ord<=idx.indnkeyatts;
  if key_columns is null then continue;end if;
  execute format('select exists(select 1 from jsonb_populate_recordset(null::%s,$1) x where %s group by %s having count(*)>1)',relation,nonnull_columns,key_columns)
   into duplicate_found using records;
  if duplicate_found then raise exception '备份数据结构无效';end if;
 end loop;
exception when data_exception then raise exception '备份数据结构无效';
end $keys$;
revoke all on function acf_private.validate_backup_unique_keys(jsonb,regclass) from public,anon,authenticated;

create function acf_private.validate_backup_business_links(business jsonb)
returns void language plpgsql stable set search_path='' as $links$
declare section record;
begin
 -- Explicit backup allowlist only. The catalog supplies unique keys, never arbitrary SQL.
 for section in select * from (values
 ('work_drafts','public.work_drafts'::regclass),('report_versions','public.report_versions'::regclass),
 ('report_requests','public.report_requests'::regclass),('report_tasks','public.report_tasks'::regclass),
 ('report_recycle_bin','public.report_recycle_bin'::regclass),('report_task_history','public.report_task_history'::regclass),
 ('report_review_dismissals','acf_private.report_review_dismissals'::regclass),
 ('plan_drafts','public.plan_drafts'::regclass),('plan_versions','public.plan_versions'::regclass),
 ('plan_requests','public.plan_requests'::regclass),('plan_tasks','acf_private.plan_tasks'::regclass),
 ('plan_review_dismissals','acf_private.plan_review_dismissals'::regclass),
 ('draft_save_receipts','acf_private.draft_save_receipts'::regclass)
 ) as entries(name,relation) loop
  perform acf_private.validate_backup_unique_keys(business->section.name,section.relation);
 end loop;
 -- Partial unique indexes: one pending plan request / open task per canonical period.
 if exists(select 1 from jsonb_populate_recordset(null::public.plan_requests,business->'plan_requests') q
  where q.status='pending' group by q.user_id,q.period_start,q.period_end having count(*)>1)
 or exists(select 1 from jsonb_populate_recordset(null::acf_private.plan_tasks,business->'plan_tasks') t
  where t.completed_at is null and t.cancelled_at is null group by t.user_id,t.period_start,t.period_end having count(*)>1)
 then raise exception '备份数据结构无效';end if;
 -- Dismissal rows must reference an existing request within the same backup.
 if exists(select 1 from jsonb_populate_recordset(null::acf_private.report_review_dismissals,business->'report_review_dismissals') h
  where h.reviewer_id is null or h.request_id is null or not exists(
   select 1 from jsonb_populate_recordset(null::public.report_requests,business->'report_requests') q where q.id=h.request_id))
 or exists(select 1 from jsonb_populate_recordset(null::acf_private.plan_review_dismissals,business->'plan_review_dismissals') h
  where h.reviewer_id is null or h.request_id is null or not exists(
   select 1 from jsonb_populate_recordset(null::public.plan_requests,business->'plan_requests') q where q.id=h.request_id))
 then raise exception '备份数据结构无效';end if;
 -- A completed plan task may have no request ID after deletion, but a retained
 -- reference must match the employee, period and approved outcome.
 if exists(select 1 from jsonb_populate_recordset(null::acf_private.plan_tasks,business->'plan_tasks') t
 where t.completed_request_id is not null and (t.completed_at is null or not exists(
 select 1 from jsonb_populate_recordset(null::public.plan_requests,business->'plan_requests') q
 where q.id=t.completed_request_id and q.user_id=t.user_id and q.period_start=t.period_start and q.period_end=t.period_end and q.status='approved')))
 then raise exception '备份数据结构无效';end if;
exception when data_exception then raise exception '备份数据结构无效';
end $links$;
revoke all on function acf_private.validate_backup_business_links(jsonb) from public,anon,authenticated;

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
     or jsonb_typeof(item->'revision') is distinct from 'number' or v.effective_submitted_at is null then raise exception '备份数据结构无效';end if;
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
declare k text; days numeric; constraint_row record; candidate public.system_settings%rowtype; passes boolean;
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
 -- Evaluate the actual table CHECK constraints against the proposed complete row
 -- without writing anything. Current non-exported fields remain unchanged.
 select * into strict candidate from public.system_settings where id=1;
 candidate:=jsonb_populate_record(candidate,configuration);
 for constraint_row in select c.conname,pg_catalog.pg_get_expr(c.conbin,c.conrelid) as expression
  from pg_catalog.pg_constraint c where c.conrelid='public.system_settings'::regclass and c.contype='c'
 loop
  execute format('select (%s) is not false from (select ($1::public.system_settings).*) s',constraint_row.expression)
   into passes using candidate;
  if passes is distinct from true then
   if constraint_row.conname='system_settings_factory_timezone_check' then raise exception '备份时区无效';end if;
   raise exception '备份数据结构无效';
  end if;
 end loop;
exception when data_exception then raise exception '备份数据结构无效';
end $validate$;
revoke all on function acf_private.validate_backup_configuration(jsonb) from public,anon,authenticated;


-- Normalize business data through the actual table types so checksums do not
-- depend on session timezone text formats or derived sections/columns.
-- report_task_history is derived from report_tasks and excluded; the
-- generated report_requests.request_type is excluded likewise.
create function acf_private.normalize_business_data(business jsonb)
returns jsonb language plpgsql stable set search_path='' as $normalize$
declare section record; result jsonb:='{}'::jsonb; rows jsonb;
begin
 for section in select * from (values
  ('report_versions','public.report_versions'::regclass),('work_drafts','public.work_drafts'::regclass),
  ('report_requests','public.report_requests'::regclass),('report_tasks','public.report_tasks'::regclass),
  ('report_recycle_bin','public.report_recycle_bin'::regclass),
  ('report_review_dismissals','acf_private.report_review_dismissals'::regclass),
  ('plan_drafts','public.plan_drafts'::regclass),('plan_versions','public.plan_versions'::regclass),
  ('plan_requests','public.plan_requests'::regclass),('plan_tasks','acf_private.plan_tasks'::regclass),
  ('plan_review_dismissals','acf_private.plan_review_dismissals'::regclass),
  ('draft_save_receipts','acf_private.draft_save_receipts'::regclass)
 ) as entries(name,relation) loop
  execute format('select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),''[]''::jsonb) from jsonb_populate_recordset(null::%s,$1) x',section.relation)
   into rows using coalesce(business->section.name,'[]'::jsonb);
  if section.name='report_requests' then
   select coalesce(jsonb_agg(row-'request_type' order by (row-'request_type')::text),'[]'::jsonb) into rows
   from jsonb_array_elements(rows) row;
  end if;
  result:=result||jsonb_build_object(section.name,rows);
 end loop;
 return result;
exception when data_exception then raise exception '备份数据结构无效';
end $normalize$;
revoke all on function acf_private.normalize_business_data(jsonb) from public,anon,authenticated;

-- Row-level key sets must match the actual table columns exactly, and the
-- report-side partial unique indexes must hold inside the backup itself.
create function acf_private.validate_backup_business_rows(business jsonb)
returns void language plpgsql stable set search_path='' as $rows$
declare section record; expected_keys text[];
begin
 for section in select * from (values
  ('report_versions','public.report_versions'::regclass),('work_drafts','public.work_drafts'::regclass),
  ('report_requests','public.report_requests'::regclass),('report_tasks','public.report_tasks'::regclass),
  ('report_recycle_bin','public.report_recycle_bin'::regclass),('report_task_history','public.report_task_history'::regclass),
  ('report_review_dismissals','acf_private.report_review_dismissals'::regclass),
  ('plan_drafts','public.plan_drafts'::regclass),('plan_versions','public.plan_versions'::regclass),
  ('plan_requests','public.plan_requests'::regclass),('plan_tasks','acf_private.plan_tasks'::regclass),
  ('plan_review_dismissals','acf_private.plan_review_dismissals'::regclass),
  ('draft_save_receipts','acf_private.draft_save_receipts'::regclass)
 ) as entries(name,relation) loop
  select array_agg(attname order by attname) into expected_keys
  from pg_catalog.pg_attribute where attrelid=section.relation and attnum>0 and not attisdropped;
  if exists(select 1 from jsonb_array_elements(business->section.name) item
   where (select array_agg(key order by key) from jsonb_object_keys(item) key) is distinct from expected_keys)
  then raise exception '备份数据结构无效';end if;
 end loop;
 if exists(select 1 from jsonb_populate_recordset(null::public.report_requests,business->'report_requests') q
   where q.status='pending' group by q.user_id,q.work_date having count(*)>1)
 or exists(select 1 from jsonb_populate_recordset(null::public.report_tasks,business->'report_tasks') t
   where t.completed_at is null group by t.user_id,t.work_date having count(*)>1)
 then raise exception '备份数据结构无效';end if;
exception when data_exception then raise exception '备份数据结构无效';
end $rows$;
revoke all on function acf_private.validate_backup_business_rows(jsonb) from public,anon,authenticated;

-- Read-only backup preflight; no restore, delete, update, or authentication writes.
-- PostgreSQL JSONB canonical serialization matches the exporter checksum.
create function public.preview_backup_restore(backup jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $preview$
declare kind text; payload jsonb; business jsonb; configuration jsonb; expected jsonb; counts jsonb; current_counts jsonb; k text; missing_users bigint:=0; owner_matches boolean:=true; current_business_checksum text;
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
  perform acf_private.validate_backup_full_identity(payload);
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
  current_business_checksum:=acf_private.backup_checksum(acf_private.normalize_business_data(expected));
  if kind='business' and backup->'counts' is distinct from counts then raise exception '备份记录数量不匹配';end if;
  perform acf_private.validate_backup_plans(business);
  perform acf_private.validate_backup_reports(business);
  perform acf_private.validate_backup_business_links(business);
  perform acf_private.validate_backup_business_rows(business);
  -- Every record owner must resolve to a current employee. Historical actor IDs are separate.
  select count(distinct owners.id) into missing_users from (
   select coalesce(item->>'user_id',item->>'employee',item->>'reviewer_id') id
   from jsonb_each(business) t cross join lateral jsonb_array_elements(t.value) item
   union all
   select item->>'requested_by' from jsonb_array_elements(business->'plan_tasks') item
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
 'missing_current_employees',missing_users,'owner_matches',owner_matches,
 'restore_enabled',(kind='configuration' or (kind='business' and missing_users=0)),
 'current_business_checksum',current_business_checksum,
 'current_configuration_checksum',case when kind in ('configuration','full') then acf_private.backup_checksum(expected) end,
 'preflight_scope','checksum_structure_and_current_record_owners');
end $preview$;
revoke all on function public.preview_backup_restore(jsonb) from public,anon,authenticated;
grant execute on function public.preview_backup_restore(jsonb) to authenticated;

-- Candidate configuration-only restore. Atomic update + protected before-image.
-- Intentionally not exposed in the browser until integration and UI acceptance.
create table acf_private.configuration_restore_history (
 id uuid primary key default gen_random_uuid(),
 actor uuid not null,
 restored_at timestamptz not null default clock_timestamp(),
 previous_backup jsonb not null,
 restored_checksum text not null
);
alter table acf_private.configuration_restore_history enable row level security;
revoke all on acf_private.configuration_restore_history from public,anon,authenticated;

create function public.restore_configuration_backup(backup jsonb, expected_current_checksum text)
returns jsonb language plpgsql volatile security definer set search_path='' as $restore$
declare previous jsonb; preview jsonb; target public.system_settings%rowtype; receipt uuid; actual jsonb;
begin
 if auth.uid() is null or not coalesce(acf_private.allowed('admin'),false) then
  raise exception '没有备份权限' using errcode='42501';
 end if;
 if backup->>'format' is distinct from 'openaa-configuration-backup-v1' then raise exception '备份格式无效';end if;
 -- All ordinary settings writers contend on this same singleton row.
 perform 1 from public.system_settings where id=1 for update;
 if not found then raise exception '备份数据结构无效';end if;
 previous:=public.export_configuration_backup();
 if expected_current_checksum is distinct from previous->>'checksum' then
  raise exception '系统配置已变化，请重新检查备份';
 end if;
 preview:=public.preview_backup_restore(backup);
 if preview->>'kind' is distinct from 'configuration' then raise exception '备份格式无效';end if;
 target:=jsonb_populate_record(null::public.system_settings,backup->'data');
 update public.system_settings set
  submission_deadline_days=target.submission_deadline_days,
  factory_timezone=target.factory_timezone,
  areas=target.areas,inactive_areas=target.inactive_areas,
  lines=target.lines,inactive_lines=target.inactive_lines,
  quick_words=target.quick_words,inactive_quick_words=target.inactive_quick_words
 where id=1;
 actual:=public.export_configuration_backup();
 if actual->>'checksum' is distinct from backup->>'checksum' then raise exception '备份校验失败';end if;
 insert into acf_private.configuration_restore_history(actor,previous_backup,restored_checksum)
 values(auth.uid(),previous,actual->>'checksum') returning id into receipt;
 return jsonb_build_object('kind','configuration','restored',true,'receipt_id',receipt,
 'previous_checksum',previous->>'checksum','restored_checksum',actual->>'checksum');
end $restore$;
revoke all on function public.restore_configuration_backup(jsonb,text) from public,anon,authenticated;
grant execute on function public.restore_configuration_backup(jsonb,text) to authenticated;

-- Candidate business restore: whole-batch overwrite of the 13 exported
-- sections in one transaction. report_task_history is a derived view over
-- report_tasks, so it is never written directly; the post-restore export
-- checksum comparison verifies the derived rows match the backup exactly.
create table acf_private.business_restore_history (
 id uuid primary key default gen_random_uuid(),
 actor uuid not null,
 restored_at timestamptz not null default clock_timestamp(),
 previous_backup jsonb not null,
 previous_checksum text not null,
 restored_checksum text not null,
 counts jsonb not null
);
alter table acf_private.business_restore_history enable row level security;
revoke all on acf_private.business_restore_history from public,anon,authenticated;

-- Insert one backup section verbatim. Generated/identity columns are
-- excluded from the column list; every other column comes from the backup.
create function acf_private.restore_business_section(records jsonb, relation regclass)
returns void language plpgsql volatile set search_path='' as $section$
declare columns text;
begin
 select string_agg(format('%I',attname),',' order by attnum) into columns
 from pg_catalog.pg_attribute
 where attrelid=relation and attnum>0 and not attisdropped
   and attgenerated='' and attidentity='';
 execute format('insert into %s(%s) select %s from jsonb_populate_recordset(null::%s,$1)',
   relation,columns,columns,relation) using records;
end $section$;
revoke all on function acf_private.restore_business_section(jsonb,regclass) from public,anon,authenticated;

create function public.restore_business_backup(backup jsonb, expected_current_checksum text)
returns jsonb language plpgsql volatile security definer set search_path='' as $restore$
declare previous jsonb; preview jsonb; receipt uuid; actual jsonb; business jsonb;
begin
 if auth.uid() is null or not coalesce(acf_private.allowed('admin'),false) then
  raise exception '没有备份权限' using errcode='42501';
 end if;
 if backup->>'format' is distinct from 'openaa-business-backup-v1' then raise exception '备份格式无效';end if;
 perform set_config('lock_timeout','15s',true);
 perform set_config('statement_timeout','5min',true);
 -- Writers take the system-state row FOR SHARE first (check_generation);
 -- taking it FOR UPDATE first waits for in-flight writers and blocks new
 -- ones without deadlocking against their later profile/table locks.
 perform 1 from acf_private.report_system_state for update;
 perform acf_private.check_generation();
 lock table public.profiles,public.report_versions,public.work_drafts,public.report_requests,
  public.report_tasks,public.report_recycle_bin,acf_private.report_review_dismissals,
  public.plan_drafts,public.plan_versions,public.plan_requests,acf_private.plan_tasks,
  acf_private.plan_review_dismissals,acf_private.draft_save_receipts
  in share row exclusive mode;
 previous:=public.export_business_backup();
 if expected_current_checksum is distinct from
    acf_private.backup_checksum(acf_private.normalize_business_data(previous->'data')) then
  raise exception '业务数据已变化，请重新检查备份';
 end if;
 preview:=public.preview_backup_restore(backup);
 if preview->>'kind' is distinct from 'business' then raise exception '备份格式无效';end if;
 if (preview->>'missing_current_employees')::bigint>0 then
  raise exception '备份缺少对应员工，无法恢复';
 end if;
 business:=backup->'data';
 -- Historical drafts/items must be restored verbatim: the entry-date guard
 -- and item-identity tagging are for live entry, not for restore. The
 -- generation guard stays enabled; the caller's header was verified above.
 alter table public.work_drafts disable trigger check_draft_date;
 alter table public.report_versions disable trigger tag_version_items;
 alter table public.report_requests disable trigger tag_requested_items;
 -- Delete children before parents, then insert parents before children.
 delete from acf_private.report_review_dismissals;
 delete from acf_private.plan_review_dismissals;
 delete from acf_private.plan_tasks;
 delete from acf_private.draft_save_receipts;
 delete from public.work_drafts;
 delete from public.report_requests;
 delete from public.report_tasks;
 delete from public.report_recycle_bin;
 delete from public.report_versions;
 delete from public.plan_drafts;
 delete from public.plan_requests;
 delete from public.plan_versions;
 perform acf_private.restore_business_section(business->'report_versions','public.report_versions');
 perform acf_private.restore_business_section(business->'work_drafts','public.work_drafts');
 perform acf_private.restore_business_section(business->'report_requests','public.report_requests');
 perform acf_private.restore_business_section(business->'report_tasks','public.report_tasks');
 perform acf_private.restore_business_section(business->'report_recycle_bin','public.report_recycle_bin');
 perform acf_private.restore_business_section(business->'report_review_dismissals','acf_private.report_review_dismissals');
 perform acf_private.restore_business_section(business->'plan_versions','public.plan_versions');
 perform acf_private.restore_business_section(business->'plan_drafts','public.plan_drafts');
 perform acf_private.restore_business_section(business->'plan_requests','public.plan_requests');
 perform acf_private.restore_business_section(business->'plan_tasks','acf_private.plan_tasks');
 perform acf_private.restore_business_section(business->'plan_review_dismissals','acf_private.plan_review_dismissals');
 perform acf_private.restore_business_section(business->'draft_save_receipts','acf_private.draft_save_receipts');
 alter table public.work_drafts enable trigger check_draft_date;
 alter table public.report_versions enable trigger tag_version_items;
 alter table public.report_requests enable trigger tag_requested_items;
 actual:=public.export_business_backup();
 if acf_private.backup_checksum(acf_private.normalize_business_data(actual->'data'))
    is distinct from acf_private.backup_checksum(acf_private.normalize_business_data(business))
 then raise exception '备份校验失败';end if;
 insert into acf_private.business_restore_history(actor,previous_backup,previous_checksum,restored_checksum,counts)
 values(auth.uid(),previous,previous->>'checksum',backup->>'checksum',preview->'counts')
 returning id into receipt;
 perform acf_private.log_management(gen_random_uuid(),'business_restore',null,null,'[]','receipt:'||receipt,0);
 -- Invalidate stale pages so pre-restore state cannot be written back.
 update acf_private.report_system_state set generation=gen_random_uuid();
 return jsonb_build_object('kind','business','restored',true,'receipt_id',receipt,
 'previous_checksum',previous->>'checksum','restored_checksum',backup->>'checksum','counts',preview->'counts');
end $restore$;
revoke all on function public.restore_business_backup(jsonb,text) from public,anon,authenticated;
grant execute on function public.restore_business_backup(jsonb,text) to authenticated;
