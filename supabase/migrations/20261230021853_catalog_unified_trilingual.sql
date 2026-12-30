-- Shared trilingual catalog; work records keep their original stored values.
alter table public.system_settings
 add column if not exists line_translations jsonb not null default '{}'::jsonb,
 add column if not exists quick_word_translations jsonb not null default '{}'::jsonb;
update public.system_settings set
 line_translations='{"1":{"en":"1","es":"1"},"2":{"en":"2","es":"2"},"3":{"en":"3","es":"3"},"4":{"en":"4","es":"4"},"5":{"en":"5","es":"5"},"6":{"en":"6","es":"6"},"7":{"en":"7","es":"7"},"8":{"en":"8","es":"8"},"9":{"en":"9","es":"9"},"10":{"en":"10","es":"10"},"1A":{"en":"1A","es":"1A"},"1B":{"en":"1B","es":"1B"},"2A":{"en":"2A","es":"2A"},"2B":{"en":"2B","es":"2B"}}'::jsonb,
 quick_word_translations='{"维修":{"en":"Repair","es":"Reparación"},"保养":{"en":"Maintenance","es":"Mantenimiento"},"更换":{"en":"Replace","es":"Reemplazo"},"检查":{"en":"Inspect","es":"Inspección"},"调整":{"en":"Adjust","es":"Ajuste"},"清理":{"en":"Clean","es":"Limpieza"}}'::jsonb
where id=1 and line_translations='{}'::jsonb and quick_word_translations='{}'::jsonb;
create or replace function public.save_multilingual_catalog(
 kind text,previous text[],previous_inactive text[],previous_translations jsonb,
 choices text[],inactive text[],translations jsonb
) returns public.system_settings language plpgsql security definer set search_path='' as $catalog$
declare result public.system_settings; all_values text[]=choices||inactive;
begin
 if not acf_private.settings_access('can_edit_catalog')
 or kind is null or kind not in ('areas','lines','quick_words')
 or previous is null or previous_inactive is null or choices is null or inactive is null
 or previous_translations is null or translations is null
 or cardinality(choices)>(case when kind='quick_words' then 60 else 100 end)
 or cardinality(all_values)>500
 or exists(select 1 from unnest(all_values) v where v is null or length(btrim(v)) not between 1 and 100)
 or not ((previous||previous_inactive)<@all_values)
 or (select count(distinct v) from unnest(all_values) v)<>cardinality(all_values)
 or jsonb_typeof(translations) is distinct from 'object'
 or (select count(*) from jsonb_object_keys(translations))>500
 or exists(select 1 from jsonb_each(translations) t(k,v)
   where length(t.k)>100 or t.k !~ '[^[:space:]]'
   or jsonb_typeof(t.v) is distinct from 'object'
   or (t.v - array['en','es']) <> '{}'::jsonb
   or (t.v ? 'en' and (jsonb_typeof(t.v->'en') is distinct from 'string' or length(t.v->>'en')>100))
   or (t.v ? 'es' and (jsonb_typeof(t.v->'es') is distinct from 'string' or length(t.v->>'es')>100))
 ) then raise exception '无权保存或选项无效';end if;
 update public.system_settings set
  areas=case when kind='areas' then choices else areas end,
  inactive_areas=case when kind='areas' then inactive else inactive_areas end,
  area_translations=case when kind='areas' then translations else area_translations end,
  lines=case when kind='lines' then choices else lines end,
  inactive_lines=case when kind='lines' then inactive else inactive_lines end,
  line_translations=case when kind='lines' then translations else line_translations end,
  quick_words=case when kind='quick_words' then choices else quick_words end,
  inactive_quick_words=case when kind='quick_words' then inactive else inactive_quick_words end,
  quick_word_translations=case when kind='quick_words' then translations else quick_word_translations end
 where id=1 and case kind
  when 'areas' then areas=previous and inactive_areas=previous_inactive and area_translations=previous_translations
  when 'lines' then lines=previous and inactive_lines=previous_inactive and line_translations=previous_translations
  when 'quick_words' then quick_words=previous and inactive_quick_words=previous_inactive and quick_word_translations=previous_translations
  else false end returning * into result;
 if result.id is null then raise exception '资料已变化，请刷新后重新核对';end if;
 return result;
end $catalog$;
revoke all on function public.save_multilingual_catalog(text,text[],text[],jsonb,text[],text[],jsonb) from public,anon,authenticated;
grant execute on function public.save_multilingual_catalog(text,text[],text[],jsonb,text[],text[],jsonb) to authenticated;
revoke all on function public.save_area_catalog(text[],text[],jsonb,text[],text[],jsonb) from public,anon,authenticated;
revoke all on function public.save_catalog_choices(text,text[],text[],text[],text[]) from public,anon,authenticated;

create or replace function acf_private.expand_backup_configuration(configuration jsonb)
returns jsonb language plpgsql stable set search_path='' as $expand$
declare keys text[];
begin
 if jsonb_typeof(configuration) is distinct from 'object' then
  raise exception '备份数据结构无效';
 end if;
 select array_agg(key order by key) into keys from jsonb_object_keys(configuration) key;
 if keys = array['area_translations','areas','default_language','factory_timezone','inactive_areas','inactive_lines',
   'inactive_quick_words','line_translations','lines','plan_print_title_en','plan_print_title_es','plan_print_title_zh',
   'print_title_en','print_title_es','print_title_zh','quick_word_translations','quick_words','report_page_days',
   'submission_deadline_days','system_name_en','system_name_es','system_name_zh',
   'unit_name_en','unit_name_es','unit_name_zh'] then
  return configuration;
 end if;
 if keys = array['areas','default_language','factory_timezone','inactive_areas','inactive_lines',
   'inactive_quick_words','lines','plan_print_title_en','plan_print_title_es','plan_print_title_zh',
   'print_title_en','print_title_es','print_title_zh','quick_words','report_page_days',
   'submission_deadline_days','system_name_en','system_name_es','system_name_zh',
   'unit_name_en','unit_name_es','unit_name_zh'] then
  return configuration||jsonb_build_object('area_translations','{}'::jsonb);
 end if;
 if keys = array['areas','factory_timezone','inactive_areas','inactive_lines',
   'inactive_quick_words','lines','quick_words','submission_deadline_days'] then
  return configuration || jsonb_build_object(
    'area_translations','{}'::jsonb,
   'report_page_days',7,
   'system_name_zh','ACF 工作管理系统','system_name_en','ACF Work Management',
   'system_name_es','ACF Gestión del Trabajo',
   'unit_name_zh','ACF','unit_name_en','ACF','unit_name_es','ACF',
   'print_title_zh','机电工工作日报表',
   'print_title_en','Mechatronics Technician Daily Work Report',
   'print_title_es','Reporte diario de mantenimiento',
   'plan_print_title_zh','工作计划表','plan_print_title_en','Work Plan',
   'plan_print_title_es','Plan de trabajo',
   'default_language','zh-CN');
 end if;
 raise exception '备份数据结构无效';
end $expand$;

create or replace function public.export_configuration_backup()
returns jsonb language plpgsql stable security definer set search_path='' as $config$
declare data jsonb;
begin
 if auth.uid() is null or not coalesce(acf_private.allowed('admin'),false) then
  raise exception '没有备份权限' using errcode='42501';
 end if;
 select jsonb_build_object(
  'submission_deadline_days',s.submission_deadline_days,
  'factory_timezone',s.factory_timezone,
  'areas',s.areas,'inactive_areas',s.inactive_areas,
   'area_translations',s.area_translations,
  'lines',s.lines,'inactive_lines',s.inactive_lines,
 'line_translations',s.line_translations,
  'quick_words',s.quick_words,'inactive_quick_words',s.inactive_quick_words,
 'quick_word_translations',s.quick_word_translations,
  'report_page_days',s.report_page_days,
  'system_name_zh',s.system_name_zh,'system_name_en',s.system_name_en,'system_name_es',s.system_name_es,
  'unit_name_zh',s.unit_name_zh,'unit_name_en',s.unit_name_en,'unit_name_es',s.unit_name_es,
  'print_title_zh',s.print_title_zh,'print_title_en',s.print_title_en,'print_title_es',s.print_title_es,
  'plan_print_title_zh',s.plan_print_title_zh,'plan_print_title_en',s.plan_print_title_en,
  'plan_print_title_es',s.plan_print_title_es,
  'default_language',s.default_language
 ) into strict data from public.system_settings s where s.id=1;
 return jsonb_build_object('format','openaa-configuration-backup-v1','schema_version',1,
 'exported_at',statement_timestamp(),'data',data,
 'checksum',acf_private.backup_checksum(data));
end $config$;

create or replace function acf_private.validate_backup_configuration(configuration jsonb)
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
 -- Callers expand pre-pagination backups first, so the new fields are
 -- always present here and are validated like every other exported field.
 if jsonb_typeof(configuration->'report_page_days') is distinct from 'number'
 or (configuration->>'report_page_days')::numeric not in (3,7,15,31)
 or configuration->>'default_language' not in ('zh-CN','en','es') then
  raise exception '备份数据结构无效';
 end if;
 foreach k in array array['system_name_zh','system_name_en','system_name_es',
   'unit_name_zh','unit_name_en','unit_name_es'] loop
  if jsonb_typeof(configuration->k) is distinct from 'string'
  or length(btrim(configuration->>k)) not between 1 and 80 then
   raise exception '备份数据结构无效';
  end if;
 end loop;
 foreach k in array array['print_title_zh','print_title_en','print_title_es',
   'plan_print_title_zh','plan_print_title_en','plan_print_title_es'] loop
  if jsonb_typeof(configuration->k) is distinct from 'string'
  or length(btrim(configuration->>k)) not between 1 and 120 then
   raise exception '备份数据结构无效';
  end if;
 end loop;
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
 foreach k in array array['area_translations','line_translations','quick_word_translations'] loop
 if jsonb_typeof(configuration->k) is distinct from 'object'
   or (select count(*) from jsonb_object_keys(configuration->k))>500
   or exists(select 1 from jsonb_each(configuration->k) t(k,v)
    where length(t.k)>100 or t.k !~ '[^[:space:]]'
    or jsonb_typeof(t.v) is distinct from 'object'
    or (t.v - array['en','es']) <> '{}'::jsonb
    or (t.v ? 'en' and (jsonb_typeof(t.v->'en') is distinct from 'string' or length(t.v->>'en')>100))
    or (t.v ? 'es' and (jsonb_typeof(t.v->'es') is distinct from 'string' or length(t.v->>'es')>100))
   ) then raise exception '备份数据结构无效';end if;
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

create or replace function public.restore_configuration_backup(backup jsonb, expected_current_checksum text)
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
 -- Legacy backups expand to defaults for the newer fields; verification
 -- compares against that expanded shape, while the receipt keeps the
 -- backup file checksum like the business/full receipts.
 target:=jsonb_populate_record(null::public.system_settings,
  acf_private.expand_backup_configuration(backup->'data'));
 update public.system_settings set
  submission_deadline_days=target.submission_deadline_days,
  factory_timezone=target.factory_timezone,
  areas=target.areas,inactive_areas=target.inactive_areas,
   area_translations=target.area_translations,
 line_translations=target.line_translations,quick_word_translations=target.quick_word_translations,
  lines=target.lines,inactive_lines=target.inactive_lines,
  quick_words=target.quick_words,inactive_quick_words=target.inactive_quick_words,
  report_page_days=target.report_page_days,
  system_name_zh=target.system_name_zh,system_name_en=target.system_name_en,
  system_name_es=target.system_name_es,
  unit_name_zh=target.unit_name_zh,unit_name_en=target.unit_name_en,unit_name_es=target.unit_name_es,
  print_title_zh=target.print_title_zh,print_title_en=target.print_title_en,
  print_title_es=target.print_title_es,
  plan_print_title_zh=target.plan_print_title_zh,plan_print_title_en=target.plan_print_title_en,
  plan_print_title_es=target.plan_print_title_es,
  default_language=target.default_language
 where id=1;
 actual:=public.export_configuration_backup();
 if actual->>'checksum' is distinct from
    acf_private.backup_checksum(acf_private.expand_backup_configuration(backup->'data'))
 then raise exception '备份校验失败';end if;
 insert into acf_private.configuration_restore_history(actor,previous_backup,restored_checksum)
 values(auth.uid(),previous,backup->>'checksum') returning id into receipt;
 return jsonb_build_object('kind','configuration','restored',true,'receipt_id',receipt,
 'previous_checksum',previous->>'checksum','restored_checksum',backup->>'checksum',
 'restored_configuration_checksum',actual->>'checksum',
 'configuration_legacy',preview->'configuration_legacy');
end $restore$;

create or replace function public.restore_full_backup(backup jsonb, expected_current_checksum text)
returns jsonb language plpgsql volatile security definer set search_path='' as $restore$
declare previous jsonb; preview jsonb; receipt uuid; actual jsonb; payload jsonb; business jsonb;
 target public.system_settings%rowtype; owner_profile_before jsonb; owner_grants_before jsonb;
 scoped_grants_before jsonb; restored_counts jsonb;
begin
 if auth.uid() is null or not coalesce(acf_private.allowed('admin'),false) then
  raise exception '没有备份权限' using errcode='42501';
 end if;
 if backup->>'format' is distinct from 'openaa-full-backup-v1' then raise exception '备份格式无效';end if;
 perform set_config('lock_timeout','15s',true);
 perform set_config('statement_timeout','5min',true);
 -- Same first lock as business restore: writers hold the system-state row
 -- FOR SHARE through check_generation, so FOR UPDATE waits for in-flight
 -- writers and blocks new ones without deadlocking on later table locks.
 perform 1 from acf_private.report_system_state for update;
 perform acf_private.check_generation();
 lock table public.profiles,public.report_versions,public.work_drafts,public.report_requests,
  public.report_tasks,public.report_recycle_bin,acf_private.report_review_dismissals,
  public.plan_drafts,public.plan_versions,public.plan_requests,acf_private.plan_tasks,
  acf_private.plan_review_dismissals,acf_private.draft_save_receipts,public.plan_recycle_bin,
  public.publication_drafts,public.publications,public.publication_versions,
  public.publication_recipients,public.publication_reads,public.publication_hides,
  acf_private.publication_audit,
  public.system_settings,public.user_preferences,acf_private.operation_grants,
  acf_private.operation_grant_audit,acf_private.employee_identity_log,
  public.report_management_logs,acf_private.owner_email_audit
  in share row exclusive mode;
 previous:=public.export_full_backup();
 if expected_current_checksum is distinct from
    acf_private.backup_checksum(acf_private.normalize_full_data(previous->'data')) then
  raise exception '完整系统数据已变化，请重新检查备份';
 end if;
 preview:=public.preview_backup_restore(backup);
 if preview->>'kind' is distinct from 'full' then raise exception '备份格式无效';end if;
 if (preview->>'missing_current_employees')::bigint>0 then
  raise exception '备份缺少对应员工，无法恢复';
 end if;
 if (preview->>'retired_current_employees')::bigint>0 then
  raise exception '备份员工已注销登录账号，无法恢复其身份';
 end if;
 payload:=backup->'data';
 business:=payload->'business';
 -- An employee retired after the backup had their Auth login deleted;
 -- a restore must not resurrect that identity, so refuse before writing.
 if exists(select 1 from jsonb_array_elements(payload->'employees') e
   join public.profiles p on p.id=(e->>'id')::uuid
   where e->>'retired_at' is null and p.retired_at is not null) then
  raise exception '备份员工已注销登录账号，无法恢复其身份';
 end if;
 select to_jsonb(p) into strict owner_profile_before from public.profiles p where p.id=auth.uid();
 select coalesce(jsonb_agg(to_jsonb(g) order by to_jsonb(g)::text),'[]'::jsonb) into owner_grants_before
  from acf_private.operation_grants g where g.holder=auth.uid();
 select coalesce(jsonb_agg(to_jsonb(g)),'[]'::jsonb) into scoped_grants_before
  from acf_private.operation_grants g
  where g.holder<>auth.uid() and exists(select 1 from jsonb_array_elements(payload->'employees') e
   where (e->>'id')::uuid=g.holder);
 -- Historical records are restored verbatim, as in business restore. The
 -- retired-profile freeze and the role-change grant cleanup are likewise
 -- live-entry rules superseded here by the backup as the authority: the
 -- exact retired state is rewritten and grants are overwritten below with
 -- their own diff audit. The sole-admin and owner-protection guards, the
 -- generation guard and the name-change audit stay enabled.
 alter table public.work_drafts disable trigger check_draft_date;
 alter table public.report_versions disable trigger tag_version_items;
 alter table public.report_requests disable trigger tag_requested_items;
 alter table public.profiles disable trigger preserve_retired_profile;
 alter table public.profiles disable trigger review_operation_grants_on_role_change;
 alter table public.profiles disable trigger log_employee_name;
 -- Business sections: children before parents out, parents before children in.
 delete from acf_private.report_review_dismissals where true;
 delete from acf_private.plan_review_dismissals where true;
 delete from acf_private.plan_tasks where true;
 delete from acf_private.draft_save_receipts where true;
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
 perform acf_private.restore_business_section(business->'plan_recycle_bin','public.plan_recycle_bin');
 perform acf_private.restore_business_section(business->'publications','public.publications');
 perform acf_private.restore_business_section(business->'publication_versions','public.publication_versions');
 perform acf_private.restore_business_section(business->'publication_recipients','public.publication_recipients');
 perform acf_private.restore_business_section(business->'publication_reads','public.publication_reads');
 perform acf_private.restore_business_section(business->'publication_hides','public.publication_hides');
 perform acf_private.restore_business_section(business->'publication_drafts','public.publication_drafts');
 perform acf_private.restore_business_section(business->'publication_audit','acf_private.publication_audit');
 -- System configuration, exactly the exported fields.
 target:=jsonb_populate_record(null::public.system_settings,
  acf_private.expand_backup_configuration(payload->'configuration'));
 update public.system_settings set
  submission_deadline_days=target.submission_deadline_days,
  factory_timezone=target.factory_timezone,
  areas=target.areas,inactive_areas=target.inactive_areas,
   area_translations=target.area_translations,
 line_translations=target.line_translations,quick_word_translations=target.quick_word_translations,
  lines=target.lines,inactive_lines=target.inactive_lines,
  quick_words=target.quick_words,inactive_quick_words=target.inactive_quick_words,
  report_page_days=target.report_page_days,
  system_name_zh=target.system_name_zh,system_name_en=target.system_name_en,
  system_name_es=target.system_name_es,
  unit_name_zh=target.unit_name_zh,unit_name_en=target.unit_name_en,unit_name_es=target.unit_name_es,
  print_title_zh=target.print_title_zh,print_title_en=target.print_title_en,
  print_title_es=target.print_title_es,
  plan_print_title_zh=target.plan_print_title_zh,plan_print_title_en=target.plan_print_title_en,
  plan_print_title_es=target.plan_print_title_es,
  default_language=target.default_language
 where id=1;
 -- Employee identities: exported profile fields only, never the owner's
 -- own row, never a login account. Validation already proved the backup
 -- has exactly one administrator and it is the caller. Names are unique
 -- system-wide, so audit the net change, park every restored name on a
 -- per-employee temporary value, then write the backup names; this also
 -- restores a pair of names that were swapped after the backup.
 insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
 select p.id,auth.uid(),'display_name',p.display_name,e.display_name
 from public.profiles p
 join jsonb_to_recordset(payload->'employees') as e(id uuid,display_name text) on e.id=p.id
 where e.id<>auth.uid() and p.display_name is distinct from e.display_name;
 update public.profiles p set display_name='__acf_restore__'||p.id::text
 where p.id<>auth.uid()
 and exists(select 1 from jsonb_array_elements(payload->'employees') e where (e->>'id')::uuid=p.id);
 update public.profiles p set
  display_name=e.display_name,active=e.active,is_leader=e.is_leader,
  is_admin=e.is_admin,retired_at=e.retired_at
 from jsonb_to_recordset(payload->'employees') as e(
  id uuid,display_name text,active boolean,is_leader boolean,is_admin boolean,
  retired_at timestamptz,login_account text)
 where p.id=e.id and e.id<>auth.uid();
 -- Personal preferences and extra grants for backup employees, verbatim;
 -- the owner's grants are outside the scope and stay untouched.
 delete from public.user_preferences
  where user_id in (select (e->>'id')::uuid from jsonb_array_elements(payload->'employees') e);
 perform acf_private.restore_business_section(payload->'user_preferences','public.user_preferences');
 delete from acf_private.operation_grants
  where holder<>auth.uid() and holder in
   (select (e->>'id')::uuid from jsonb_array_elements(payload->'employees') e);
 perform acf_private.restore_business_section(payload->'operation_grants','acf_private.operation_grants');
 alter table public.work_drafts enable trigger check_draft_date;
 alter table public.report_versions enable trigger tag_version_items;
 alter table public.report_requests enable trigger tag_requested_items;
 alter table public.profiles enable trigger preserve_retired_profile;
 alter table public.profiles enable trigger review_operation_grants_on_role_change;
 alter table public.profiles enable trigger log_employee_name;
 -- Audit the net grant change once; name changes were audited above.
 insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 select auth.uid(),b.holder,b.permission,false
 from jsonb_populate_recordset(null::acf_private.operation_grants,scoped_grants_before) b
 where not exists(select 1 from jsonb_populate_recordset(null::acf_private.operation_grants,payload->'operation_grants') a
  where a.holder=b.holder and a.permission=b.permission);
 insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 select auth.uid(),a.holder,a.permission,true
 from jsonb_populate_recordset(null::acf_private.operation_grants,payload->'operation_grants') a
 where not exists(select 1 from jsonb_populate_recordset(null::acf_private.operation_grants,scoped_grants_before) b
  where b.holder=a.holder and b.permission=a.permission);
 -- Verify the restored scope matches the backup exactly and the owner is
 -- untouched before recording success; any mismatch rolls everything back.
 actual:=public.export_full_backup();
 if acf_private.full_restore_scope(actual->'data',payload)
    is distinct from acf_private.full_restore_scope(payload,payload)
 then raise exception '备份校验失败';end if;
 if (select to_jsonb(p) from public.profiles p where p.id=auth.uid())
    is distinct from owner_profile_before
 or (select coalesce(jsonb_agg(to_jsonb(g) order by to_jsonb(g)::text),'[]'::jsonb)
     from acf_private.operation_grants g where g.holder=auth.uid())
    is distinct from owner_grants_before
 or (select count(*) from public.profiles p where p.is_admin)<>1
 or not exists(select 1 from public.profiles p where p.id=auth.uid() and p.is_admin and p.active)
 then raise exception '备份校验失败';end if;
 restored_counts:=(preview->'counts')||jsonb_build_object(
  'employees',jsonb_array_length(payload->'employees'),
  'user_preferences',jsonb_array_length(payload->'user_preferences'),
  'operation_grants',jsonb_array_length(payload->'operation_grants'));
 insert into acf_private.full_restore_history(actor,previous_backup,previous_checksum,restored_checksum,counts)
 values(auth.uid(),previous,previous->>'checksum',backup->>'checksum',restored_counts)
 returning id into receipt;
 perform acf_private.log_management(gen_random_uuid(),'full_restore',null,null,'[]','receipt:'||receipt,0);
 -- Invalidate stale pages so pre-restore state cannot be written back.
 update acf_private.report_system_state set generation=gen_random_uuid() where true;
 actual:=public.export_full_backup();
 return jsonb_build_object('kind','full','restored',true,'receipt_id',receipt,
 'previous_checksum',previous->>'checksum','restored_checksum',backup->>'checksum',
 'counts',restored_counts,
 'current_full_checksum',acf_private.backup_checksum(acf_private.normalize_full_data(actual->'data')));
end $restore$;

create or replace function public.remove_inactive_catalog_value(kind text, label text)
returns void language plpgsql security definer set search_path='' as $function$
declare impact jsonb; matched integer;
begin
 if not acf_private.settings_access('can_edit_catalog') then
  raise exception '需要基础资料管理权限';
 end if;
 perform 1 from public.system_settings where id=1 for update;
 impact=public.catalog_references(kind,label);
 if exists(select from jsonb_each(impact) e
   where e.key<>'text_only' and (e.value::text)::int>0)
 then raise exception '仍有业务记录引用，请保留停用状态'; end if;
 update public.system_settings set
   inactive_areas=case when kind='areas' then array_remove(inactive_areas,label) else inactive_areas end,
   inactive_lines=case when kind='lines' then array_remove(inactive_lines,label) else inactive_lines end,
   inactive_quick_words=case when kind='quick_words' then array_remove(inactive_quick_words,label) else inactive_quick_words end,
   area_translations=case when kind='areas' then area_translations - label else area_translations end,
 line_translations=case when kind='lines' then line_translations - label else line_translations end,
 quick_word_translations=case when kind='quick_words' then quick_word_translations - label else quick_word_translations end
 where id=1 and label=any(case kind when 'areas' then inactive_areas
   when 'lines' then inactive_lines else inactive_quick_words end);
 get diagnostics matched=row_count;
 if matched<>1 then raise exception '资料已变动，请刷新'; end if;
end $function$;

