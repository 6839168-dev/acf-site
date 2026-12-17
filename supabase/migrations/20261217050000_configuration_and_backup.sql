-- ACF 新系统完整替换旧系统：批次 4/4 配置/备份
-- 由 supabase/design/ 原文按 CI fresh 安装序生成，未改写逻辑；
-- 每节文件头标注源文件。design 文件保留作源，CI 改跑本迁移。
-- 前置：20261217010000_clear_legacy_data.sql 已清空旧账号与测试数据。
-- 本文件为单事务：任一语句失败整批回滚。
begin;

-- ===== 源文件：supabase/design/report-pagination-config.sql（原文） =====
-- Stage 3 items 3-4: team report pagination by recorded dates and the five
-- configurable system settings (time zone, system name, unit name, print
-- titles, default language) plus the report page size in recorded dates.
-- Install after operation cutover and before the backup files: the backup
-- export/preflight/restore functions read these columns and the legacy
-- configuration expansion below.
--
-- Legacy backup contract: configuration/full backups exported before this
-- change carry only the eight original configuration keys. They remain
-- restorable; acf_private.expand_backup_configuration fills the new fields
-- with the column defaults below, so restoring an old backup resets the new
-- settings to defaults (the preflight flags this as configuration_legacy).
-- Backups with any other key set are rejected as before.

alter table public.system_settings
 add column report_page_days integer not null default 7
   check (report_page_days in (3,7,15,31)),
 add column system_name_zh text not null default 'ACF 工作管理系统'
   check (length(btrim(system_name_zh)) between 1 and 80),
 add column system_name_en text not null default 'ACF Work Management'
   check (length(btrim(system_name_en)) between 1 and 80),
 add column system_name_es text not null default 'ACF Gestión del Trabajo'
   check (length(btrim(system_name_es)) between 1 and 80),
 add column unit_name_zh text not null default 'ACF'
   check (length(btrim(unit_name_zh)) between 1 and 80),
 add column unit_name_en text not null default 'ACF'
   check (length(btrim(unit_name_en)) between 1 and 80),
 add column unit_name_es text not null default 'ACF'
   check (length(btrim(unit_name_es)) between 1 and 80),
 add column print_title_zh text not null default '机电工工作日报表'
   check (length(btrim(print_title_zh)) between 1 and 120),
 add column print_title_en text not null default 'Mechatronics Technician Daily Work Report'
   check (length(btrim(print_title_en)) between 1 and 120),
 add column print_title_es text not null default 'Reporte diario de mantenimiento'
   check (length(btrim(print_title_es)) between 1 and 120),
 add column plan_print_title_zh text not null default '工作计划表'
   check (length(btrim(plan_print_title_zh)) between 1 and 120),
 add column plan_print_title_en text not null default 'Work Plan'
   check (length(btrim(plan_print_title_en)) between 1 and 120),
 add column plan_print_title_es text not null default 'Plan de trabajo'
   check (length(btrim(plan_print_title_es)) between 1 and 120),
 add column default_language text not null default 'zh-CN'
   check (default_language in ('zh-CN','en','es'));

-- The factory time zone was pinned to America/New_York by a CHECK; it is now
-- administrator-configurable. Every consumer (factory_today, submission
-- deadline, plan overdue, task assignment, draft date guard) already reads
-- this column, so changing it re-bases all civil-date rules at once. A
-- trigger keeps the stored value a real IANA zone for every writer,
-- including backup restore.
alter table public.system_settings
 drop constraint if exists system_settings_factory_timezone_check;
create function acf_private.check_factory_timezone() returns trigger
language plpgsql set search_path='' as $tz$
begin
 if not exists (select 1 from pg_catalog.pg_timezone_names where name=new.factory_timezone) then
  raise exception '时区无效';
 end if;
 return new;
end $tz$;
create trigger check_factory_timezone
 before insert or update of factory_timezone on public.system_settings
 for each row execute function acf_private.check_factory_timezone();
revoke all on function acf_private.check_factory_timezone() from public,anon,authenticated;

-- Fill the fields added by this change with their defaults when a backup
-- predates them; reject any other key set. New backups pass through as-is.
create function acf_private.expand_backup_configuration(configuration jsonb)
returns jsonb language plpgsql stable set search_path='' as $expand$
declare keys text[];
begin
 if jsonb_typeof(configuration) is distinct from 'object' then
  raise exception '备份数据结构无效';
 end if;
 select array_agg(key order by key) into keys from jsonb_object_keys(configuration) key;
 if keys = array['areas','default_language','factory_timezone','inactive_areas','inactive_lines',
   'inactive_quick_words','lines','plan_print_title_en','plan_print_title_es','plan_print_title_zh',
   'print_title_en','print_title_es','print_title_zh','quick_words','report_page_days',
   'submission_deadline_days','system_name_en','system_name_es','system_name_zh',
   'unit_name_en','unit_name_es','unit_name_zh'] then
  return configuration;
 end if;
 if keys = array['areas','factory_timezone','inactive_areas','inactive_lines',
   'inactive_quick_words','lines','quick_words','submission_deadline_days'] then
  return configuration || jsonb_build_object(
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
revoke all on function acf_private.expand_backup_configuration(jsonb) from public,anon,authenticated;

-- Display identity is shown before login (home and login pages), so it is
-- readable without an account. Only the display fields are exposed; the
-- fixed OpenAA brand is never part of this payload.
create function public.system_display_config()
returns jsonb language sql stable security definer set search_path='' as $display$
 select jsonb_build_object(
  'system_name_zh',s.system_name_zh,'system_name_en',s.system_name_en,'system_name_es',s.system_name_es,
  'unit_name_zh',s.unit_name_zh,'unit_name_en',s.unit_name_en,'unit_name_es',s.unit_name_es,
  'default_language',s.default_language)
 from public.system_settings s where s.id=1
$display$;
revoke all on function public.system_display_config() from public;
grant execute on function public.system_display_config() to anon,authenticated;

-- One administrator-only writer for the configurable settings. The
-- submission deadline keeps its existing grantable RPC; these five settings
-- (plus the page size) are administrator-only per specification 09/10.
create function public.save_system_configuration(config jsonb)
returns public.system_settings language plpgsql security definer set search_path='' as $save$
declare result public.system_settings; k text;
begin
 if auth.uid() is null or not coalesce(acf_private.allowed('admin'),false) then
  raise exception '无权修改系统配置' using errcode='42501';
 end if;
 if jsonb_typeof(config) is distinct from 'object'
 or not (config ?& array['factory_timezone','report_page_days','default_language',
   'system_name_zh','system_name_en','system_name_es','unit_name_zh','unit_name_en','unit_name_es',
   'print_title_zh','print_title_en','print_title_es',
   'plan_print_title_zh','plan_print_title_en','plan_print_title_es'])
 or config - array['factory_timezone','report_page_days','default_language',
   'system_name_zh','system_name_en','system_name_es','unit_name_zh','unit_name_en','unit_name_es',
   'print_title_zh','print_title_en','print_title_es',
   'plan_print_title_zh','plan_print_title_en','plan_print_title_es'] <> '{}'::jsonb
 then raise exception '系统配置无效'; end if;
 if jsonb_typeof(config->'factory_timezone') is distinct from 'string'
 or not exists (select 1 from pg_catalog.pg_timezone_names where name=config->>'factory_timezone')
 then raise exception '时区无效'; end if;
 if (config->>'report_page_days')::integer not in (3,7,15,31)
 or jsonb_typeof(config->'report_page_days') is distinct from 'number'
 then raise exception '系统配置无效'; end if;
 if config->>'default_language' not in ('zh-CN','en','es') then
  raise exception '系统配置无效';
 end if;
 foreach k in array array['system_name_zh','system_name_en','system_name_es',
   'unit_name_zh','unit_name_en','unit_name_es'] loop
  if jsonb_typeof(config->k) is distinct from 'string'
  or length(btrim(config->>k)) not between 1 and 80 then
   raise exception '系统配置无效';
  end if;
 end loop;
 foreach k in array array['print_title_zh','print_title_en','print_title_es',
   'plan_print_title_zh','plan_print_title_en','plan_print_title_es'] loop
  if jsonb_typeof(config->k) is distinct from 'string'
  or length(btrim(config->>k)) not between 1 and 120 then
   raise exception '系统配置无效';
  end if;
 end loop;
 update public.system_settings set
  factory_timezone=config->>'factory_timezone',
  report_page_days=(config->>'report_page_days')::integer,
  default_language=config->>'default_language',
  system_name_zh=btrim(config->>'system_name_zh'),
  system_name_en=btrim(config->>'system_name_en'),
  system_name_es=btrim(config->>'system_name_es'),
  unit_name_zh=btrim(config->>'unit_name_zh'),
  unit_name_en=btrim(config->>'unit_name_en'),
  unit_name_es=btrim(config->>'unit_name_es'),
  print_title_zh=btrim(config->>'print_title_zh'),
  print_title_en=btrim(config->>'print_title_en'),
  print_title_es=btrim(config->>'print_title_es'),
  plan_print_title_zh=btrim(config->>'plan_print_title_zh'),
  plan_print_title_en=btrim(config->>'plan_print_title_en'),
  plan_print_title_es=btrim(config->>'plan_print_title_es')
 where id=1 returning * into strict result;
 return result;
exception when data_exception then raise exception '系统配置无效';
end $save$;
revoke all on function public.save_system_configuration(jsonb) from public,anon,authenticated;
grant execute on function public.save_system_configuration(jsonb) to authenticated;

-- Team (all employees) work reports, paged on the server by recorded dates:
-- each call returns the newest page_days dates that have records (before
-- before_date when continuing) with every report on those dates, plus a
-- summary over the whole requested range so totals never depend on how
-- many pages are loaded. Personal and single-employee queries do not use
-- this function and stay complete. Export does not use it either.
create function public.team_work_reports_page(from_date date, to_date date, before_date date default null)
returns jsonb language plpgsql stable security definer set search_path='' as $page$
declare page_days integer; page_dates date[]; has_more boolean; result jsonb;
begin
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_view_team_reports'),false) then
  raise exception '没有查看权限' using errcode='42501';
 end if;
 if from_date is null or to_date is null or from_date>to_date
 or (before_date is not null and (before_date<=from_date or before_date>to_date+1)) then
  raise exception '查询日期范围无效';
 end if;
 select s.report_page_days into strict page_days from public.system_settings s where s.id=1;
 with visible as (
  select r.* from public.work_reports r
  where r.work_date between from_date and to_date
  and acf_private.operation_report_access('can_view_team_reports',r.user_id)
 ), recorded as (
  select distinct work_date from visible
  where before_date is null or work_date<before_date
  order by work_date desc limit page_days+1
 )
 select coalesce(array_agg(work_date order by work_date desc),'{}') into page_dates from recorded;
 has_more:=cardinality(page_dates)>page_days;
 if has_more then page_dates:=page_dates[1:page_days]; end if;
 with visible as (
  select r.* from public.work_reports r
  where r.work_date between from_date and to_date
  and acf_private.operation_report_access('can_view_team_reports',r.user_id)
 ), items as (
  select v.user_id,v.work_date,item
  from visible v cross join lateral jsonb_array_elements(v.items) item
 )
 select jsonb_build_object(
  'page_days',page_days,
  'dates',coalesce(to_jsonb(page_dates),'[]'::jsonb),
  'has_more',has_more,
  'next_before',case when has_more then to_jsonb(page_dates[page_days]) else 'null'::jsonb end,
  'reports',coalesce((select jsonb_agg(to_jsonb(r) order by r.work_date desc,
      r.effective_submitted_at,r.user_id)
    from visible r where r.work_date=any(page_dates)),'[]'::jsonb),
  'summary',jsonb_build_object(
   'days',(select count(distinct work_date) from visible),
   'items',(select count(*) from items),
   'hours',(select coalesce(sum((item->>'hours')::numeric),0) from items),
   'completed',(select count(*) from items where item->>'status'='完成'),
   'employees',coalesce((select jsonb_agg(employee order by employee->>'user_id') from (
      select jsonb_build_object('user_id',user_id,
        'days',count(distinct work_date),'items',count(*),
        'hours',coalesce(sum((item->>'hours')::numeric),0)) employee
      from items group by user_id) grouped),'[]'::jsonb)))
 into result;
 return result;
end $page$;
revoke all on function public.team_work_reports_page(date,date,date) from public,anon,authenticated;
grant execute on function public.team_work_reports_page(date,date,date) to authenticated;

-- ===== 源文件：supabase/design/business-backup.sql（原文） =====
-- Canonicalize numeric scale recursively: JSON transport may turn 1.50 into 1.5.
-- Preserve array order, strings, booleans and exact numeric value.
create function acf_private.backup_canonical(value jsonb)
returns jsonb language plpgsql immutable strict set search_path='' as $canonical$
begin
 case jsonb_typeof(value)
 when 'number' then return to_jsonb(trim_scale((value #>> '{}')::numeric));
 when 'array' then return (select coalesce(jsonb_agg(acf_private.backup_canonical(x.item) order by x.ord),'[]'::jsonb) from jsonb_array_elements(value) with ordinality x(item,ord));
 when 'object' then return (select coalesce(jsonb_object_agg(x.key,acf_private.backup_canonical(x.val)),'{}'::jsonb) from jsonb_each(value) x(key,val));
 else return value;
 end case;
end $canonical$;
revoke all on function acf_private.backup_canonical(jsonb) from public,anon,authenticated;
create function acf_private.backup_checksum(value jsonb)
returns text language sql immutable strict set search_path='' as $checksum$
 select encode(sha256(convert_to(acf_private.backup_canonical(value)::text,'UTF8')),'hex')
$checksum$;
revoke all on function acf_private.backup_checksum(jsonb) from public,anon,authenticated;

-- Candidate business backup. Apply after owner-email-change.sql,
-- plan-recycle.sql and arrangements-notices.sql (their tables are exported).
-- Explicit allowlist; no auth schema, password hashes, tokens, or credentials.
create function public.export_business_backup()
returns jsonb language plpgsql stable security definer set search_path='' as $backup$
declare data jsonb; counts jsonb;
begin
 if auth.uid() is null or not coalesce(acf_private.allowed('admin'),false) then
  raise exception '没有备份权限' using errcode='42501';
 end if;
 -- One read-only stable statement captures all sections in the same MVCC snapshot.
 select jsonb_build_object(
  'report_versions',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_versions x),
  'work_drafts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.work_drafts x),
  'report_requests',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_requests x),
  'report_tasks',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_tasks x),
  'report_recycle_bin',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_recycle_bin x),
  'report_task_history',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_task_history x),
  'report_review_dismissals',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.report_review_dismissals x),
  'plan_drafts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_drafts x),
  'plan_versions',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_versions x),
  'plan_requests',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_requests x),
  'plan_tasks',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.plan_tasks x),
  'plan_review_dismissals',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.plan_review_dismissals x),
  'draft_save_receipts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.draft_save_receipts x),
  'plan_recycle_bin',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.plan_recycle_bin x),
  'publication_drafts',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.publication_drafts x),
  'publications',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.publications x),
  'publication_versions',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.publication_versions x),
  'publication_recipients',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.publication_recipients x),
  'publication_reads',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.publication_reads x),
  'publication_hides',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.publication_hides x),
  'publication_audit',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.publication_audit x)
 ) into data;
 select jsonb_object_agg(key,jsonb_array_length(value)) into counts from jsonb_each(data);
 return jsonb_build_object('format','openaa-business-backup-v1','schema_version',1,
 'exported_at',statement_timestamp(),'counts',counts,'data',data,
 'checksum',acf_private.backup_checksum(data));
end $backup$;
revoke all on function public.export_business_backup() from public,anon,authenticated;
grant execute on function public.export_business_backup() to authenticated;

-- ===== 源文件：supabase/design/configuration-backup.sql（原文） =====
-- Candidate configuration backup, after business-backup.sql.
-- Only explicitly identified business configuration columns are included.
-- Fixed brand, credentials, account identities, generation and internal state
-- are deliberately not part of the configuration restore contract.
create function public.export_configuration_backup()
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
  'lines',s.lines,'inactive_lines',s.inactive_lines,
  'quick_words',s.quick_words,'inactive_quick_words',s.inactive_quick_words,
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
revoke all on function public.export_configuration_backup() from public,anon,authenticated;
grant execute on function public.export_configuration_backup() to authenticated;

-- ===== 源文件：supabase/design/full-backup.sql（原文） =====
-- Candidate application-level full backup, not an Auth database dump.
-- Apply after configuration-backup.sql. All nested STABLE reads share a snapshot.
create function public.export_full_backup()
returns jsonb language plpgsql stable security definer set search_path='' as $full$
declare data jsonb;
begin
 if auth.uid() is null or not coalesce(acf_private.allowed('admin'),false) then
  raise exception '没有备份权限' using errcode='42501';
 end if;
 select jsonb_build_object(
  'business',public.export_business_backup()->'data',
  'configuration',public.export_configuration_backup()->'data',
  'employees',(select coalesce(jsonb_agg(jsonb_build_object(
    'id',p.id,'display_name',p.display_name,'active',p.active,'is_leader',p.is_leader,
    'is_admin',p.is_admin,'retired_at',p.retired_at,
    'login_account',nullif(u.raw_app_meta_data->>'acf_account','')
   ) order by p.id),'[]'::jsonb) from public.profiles p left join auth.users u on u.id=p.id),
  'owner_id',auth.uid(),
  'user_preferences',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.user_preferences x),
  'operation_grants',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.operation_grants x),
  'operation_grant_audit',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.operation_grant_audit x),
  'employee_identity_log',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.employee_identity_log x),
  'report_management_logs',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from public.report_management_logs x),
  'owner_email_audit',(select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),'[]'::jsonb) from acf_private.owner_email_audit x)
 ) into data;
 return jsonb_build_object('format','openaa-full-backup-v1','schema_version',1,
 'exported_at',statement_timestamp(),'authentication_included',false,
 'data',data,'checksum',acf_private.backup_checksum(data));
end $full$;
revoke all on function public.export_full_backup() from public,anon,authenticated;
grant execute on function public.export_full_backup() to authenticated;

-- ===== 源文件：supabase/design/backup-preflight.sql（原文） =====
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
 or exists(select 1 from jsonb_array_elements(payload->'employees') e
 group by lower(btrim(e->>'display_name')) having count(*)>1)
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
  -- Sections a full restore writes back verbatim must carry exactly the
  -- exported columns; audit sections are validated but never rewritten.
  if section.name in ('user_preferences','operation_grants') then
   if exists(select 1 from jsonb_array_elements(payload->section.name) entry
    where (select array_agg(key order by key) from jsonb_object_keys(entry) key) is distinct from
     (select array_agg(attname::text order by attname) from pg_catalog.pg_attribute
      where attrelid=section.relation and attnum>0 and not attisdropped))
   then raise exception '备份数据结构无效';end if;
  end if;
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
 ('draft_save_receipts','acf_private.draft_save_receipts'::regclass),
 ('plan_recycle_bin','public.plan_recycle_bin'::regclass),
 ('publication_drafts','public.publication_drafts'::regclass),
 ('publications','public.publications'::regclass),
 ('publication_versions','public.publication_versions'::regclass),
 ('publication_recipients','public.publication_recipients'::regclass),
 ('publication_reads','public.publication_reads'::regclass),
 ('publication_hides','public.publication_hides'::regclass),
 ('publication_audit','acf_private.publication_audit'::regclass)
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
 -- Publication children must belong to a publication in the same backup,
 -- and read/hide rows must name a version that exists in the backup.
 -- Recipient/actor UUIDs are historical references and may name employees
 -- who have since been disabled or removed; they are not required to
 -- resolve to a current profile.
 if exists(select 1 from jsonb_populate_recordset(null::public.publication_versions,business->'publication_versions') v
  where not exists(select 1 from jsonb_populate_recordset(null::public.publications,business->'publications') pub where pub.id=v.publication_id))
 or exists(select 1 from jsonb_populate_recordset(null::public.publication_recipients,business->'publication_recipients') r
  where not exists(select 1 from jsonb_populate_recordset(null::public.publications,business->'publications') pub where pub.id=r.publication_id))
 or exists(select 1 from jsonb_populate_recordset(null::public.publication_reads,business->'publication_reads') r
  where not exists(select 1 from jsonb_populate_recordset(null::public.publication_versions,business->'publication_versions') v
   where v.publication_id=r.publication_id and v.version=r.version))
 or exists(select 1 from jsonb_populate_recordset(null::public.publication_hides,business->'publication_hides') h
  where not exists(select 1 from jsonb_populate_recordset(null::public.publication_versions,business->'publication_versions') v
   where v.publication_id=h.publication_id and v.version=h.version))
 or exists(select 1 from jsonb_populate_recordset(null::public.publications,business->'publications') pub
  where not exists(select 1 from jsonb_populate_recordset(null::public.publication_versions,business->'publication_versions') v
   where v.publication_id=pub.id and v.version=pub.current_version))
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
 d public.plan_drafts%rowtype; v public.plan_versions%rowtype; q public.plan_requests%rowtype; t acf_private.plan_tasks%rowtype; b public.plan_recycle_bin%rowtype;
begin
 foreach k in array array['plan_drafts','plan_versions','plan_requests','plan_tasks','plan_recycle_bin'] loop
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
   elsif k='plan_recycle_bin' then
    b:=jsonb_populate_record(null::public.plan_recycle_bin,item);
    if b.id is null or b.user_id is null or b.deletion_revision is null or b.deletion_revision<1
      or jsonb_typeof(item->'deletion_revision') is distinct from 'number'
      or b.deleted_at is null or b.deleted_by is null
      or jsonb_typeof(item->'deleted_by_name') is distinct from 'string'
      or length(btrim(b.deleted_by_name))=0
      or (item->'deletion_reason' is not null and jsonb_typeof(item->'deletion_reason') not in ('string','null'))
    then raise exception '备份数据结构无效';end if;
    perform acf_private.validate_backup_plan_items(b.items);
    if jsonb_array_length(b.items)=0 then raise exception '备份数据结构无效';end if;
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

-- Candidate: validate exported arrangement/notice records against their
-- actual table types and the publishing module's content rules. Read-only;
-- historical publisher/recipient/actor UUIDs need not still have accounts.
create function acf_private.validate_backup_publications(business jsonb)
returns void language plpgsql stable set search_path='' as $publications$
declare item jsonb;
 d public.publication_drafts%rowtype; pub public.publications%rowtype;
 v public.publication_versions%rowtype; r public.publication_recipients%rowtype;
 rd public.publication_reads%rowtype; h public.publication_hides%rowtype;
 a acf_private.publication_audit%rowtype;
begin
 for item in select value from jsonb_array_elements(business->'publication_drafts') loop
  d:=jsonb_populate_record(null::public.publication_drafts,item);
  if d.id is null or d.author_id is null or d.kind is null or d.kind not in ('arrangement','notice')
   or d.change_token is null or d.created_at is null or d.updated_at is null
   or d.recipients is null or array_position(d.recipients,null) is not null
   or jsonb_typeof(item->'recipients') is distinct from 'array'
   or ((d.kind='arrangement' and (d.period_start is null or d.period_end is null or d.period_end<d.period_start or d.title is not null))
    or (d.kind='notice' and (d.period_start is not null or d.period_end is not null
        or d.title is null or length(btrim(d.title))=0)))
  then raise exception '备份数据结构无效';end if;
  perform acf_private.validate_backup_plan_items(d.items);
  if jsonb_array_length(d.items)=0 or (d.kind='notice' and jsonb_array_length(d.items)<>1)
  then raise exception '备份数据结构无效';end if;
 end loop;
 for item in select value from jsonb_array_elements(business->'publications') loop
  pub:=jsonb_populate_record(null::public.publications,item);
  if pub.id is null or pub.kind is null or pub.kind not in ('arrangement','notice')
   or pub.status is null or pub.status not in ('published','revoked')
   or pub.current_version is null or pub.current_version<1
   or jsonb_typeof(item->'current_version') is distinct from 'number'
   or pub.original_publisher is null or pub.published_at is null or pub.change_token is null
   or ((pub.status='published' and (pub.revoked_at is not null or pub.revoked_by is not null))
    or (pub.status='revoked' and (pub.revoked_at is null or pub.revoked_by is null)))
  then raise exception '备份数据结构无效';end if;
 end loop;
 for item in select value from jsonb_array_elements(business->'publication_versions') loop
  v:=jsonb_populate_record(null::public.publication_versions,item);
  if v.publication_id is null or v.version is null or v.version<1
   or jsonb_typeof(item->'version') is distinct from 'number'
   or v.recorded_by is null or v.recorded_at is null
   or ((v.period_start is null) <> (v.period_end is null))
   or (v.period_start is not null and v.period_end<v.period_start)
   or (v.title is not null and length(btrim(v.title))=0)
  then raise exception '备份数据结构无效';end if;
  perform acf_private.validate_backup_plan_items(v.items);
  if jsonb_array_length(v.items)=0 then raise exception '备份数据结构无效';end if;
 end loop;
 for item in select value from jsonb_array_elements(business->'publication_recipients') loop
  r:=jsonb_populate_record(null::public.publication_recipients,item);
  if r.publication_id is null or r.recipient_id is null or r.added_by is null or r.added_at is null
   or ((r.removed_at is null) <> (r.removed_by is null))
  then raise exception '备份数据结构无效';end if;
 end loop;
 for item in select value from jsonb_array_elements(business->'publication_reads') loop
  rd:=jsonb_populate_record(null::public.publication_reads,item);
  if rd.publication_id is null or rd.recipient_id is null or rd.version is null or rd.version<1
   or jsonb_typeof(item->'version') is distinct from 'number' or rd.read_at is null
  then raise exception '备份数据结构无效';end if;
 end loop;
 for item in select value from jsonb_array_elements(business->'publication_hides') loop
  h:=jsonb_populate_record(null::public.publication_hides,item);
  if h.publication_id is null or h.recipient_id is null or h.version is null or h.version<1
   or jsonb_typeof(item->'version') is distinct from 'number' or h.hidden_at is null
  then raise exception '备份数据结构无效';end if;
 end loop;
 for item in select value from jsonb_array_elements(business->'publication_audit') loop
  a:=jsonb_populate_record(null::acf_private.publication_audit,item);
  if a.id is null or a.id<1 or jsonb_typeof(item->'id') is distinct from 'number'
   or a.publication_id is null or a.kind is null or a.kind not in ('arrangement','notice')
   or a.action is null or a.action not in ('publish','update_content','update_recipients','revoke')
   or a.version is null or a.version<1 or jsonb_typeof(item->'version') is distinct from 'number'
   or a.original_publisher is null or a.actor is null or a.created_at is null
   or a.recipients is null or array_position(a.recipients,null) is not null
   or jsonb_typeof(item->'recipients') is distinct from 'array'
  then raise exception '备份数据结构无效';end if;
 end loop;
exception when data_exception then raise exception '备份数据结构无效';
end $publications$;
revoke all on function acf_private.validate_backup_publications(jsonb) from public,anon,authenticated;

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
  ('draft_save_receipts','acf_private.draft_save_receipts'::regclass),
  ('plan_recycle_bin','public.plan_recycle_bin'::regclass),
  ('publication_drafts','public.publication_drafts'::regclass),
  ('publications','public.publications'::regclass),
  ('publication_versions','public.publication_versions'::regclass),
  ('publication_recipients','public.publication_recipients'::regclass),
  ('publication_reads','public.publication_reads'::regclass),
  ('publication_hides','public.publication_hides'::regclass),
  ('publication_audit','acf_private.publication_audit'::regclass)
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
  ('draft_save_receipts','acf_private.draft_save_receipts'::regclass),
  ('plan_recycle_bin','public.plan_recycle_bin'::regclass),
  ('publication_drafts','public.publication_drafts'::regclass),
  ('publications','public.publications'::regclass),
  ('publication_versions','public.publication_versions'::regclass),
  ('publication_recipients','public.publication_recipients'::regclass),
  ('publication_reads','public.publication_reads'::regclass),
  ('publication_hides','public.publication_hides'::regclass),
  ('publication_audit','acf_private.publication_audit'::regclass)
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

-- Normalize a full-backup payload through the actual table types so the
-- concurrency token and post-restore comparison do not depend on array
-- ordering or timestamp text formats in the transported file.
create function acf_private.normalize_full_data(data jsonb)
returns jsonb language plpgsql stable set search_path='' as $normalize_full$
declare section record; result jsonb; rows jsonb; employees jsonb;
begin
 -- Timestamp JSON text follows the session timezone; pin it so the token
 -- is identical no matter which session settings preview and restore use.
 perform set_config('timezone','UTC',true);
 select coalesce(jsonb_agg(
   jsonb_set(e,'{retired_at}',case when e->'retired_at'='null'::jsonb then 'null'::jsonb
     else to_jsonb((e->>'retired_at')::timestamptz) end)
   order by e->>'id'),'[]'::jsonb)
 into employees from jsonb_array_elements(data->'employees') e;
 result:=jsonb_build_object(
  'business',acf_private.normalize_business_data(data->'business'),
  -- Legacy full backups expand to the same configuration shape a restore
  -- writes, so scope comparison and concurrency tokens stay comparable.
  'configuration',acf_private.expand_backup_configuration(data->'configuration'),
  'employees',employees,
  'owner_id',data->'owner_id');
 for section in select * from (values
  ('user_preferences','public.user_preferences'::regclass),
  ('operation_grants','acf_private.operation_grants'::regclass),
  ('operation_grant_audit','acf_private.operation_grant_audit'::regclass),
  ('employee_identity_log','acf_private.employee_identity_log'::regclass),
  ('report_management_logs','public.report_management_logs'::regclass),
  ('owner_email_audit','acf_private.owner_email_audit'::regclass)
 ) as entries(name,relation) loop
  execute format('select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),''[]''::jsonb) from jsonb_populate_recordset(null::%s,$1) x',section.relation)
   into rows using coalesce(data->section.name,'[]'::jsonb);
  result:=result||jsonb_build_object(section.name,rows);
 end loop;
 return result;
exception when data_exception then raise exception '备份数据结构无效';
end $normalize_full$;
revoke all on function acf_private.normalize_full_data(jsonb) from public,anon,authenticated;

-- The state a full restore is responsible for reproducing, taken from a
-- normalized payload relative to the backup being restored. Audit history
-- is append-only and never rewound, login accounts live in Auth and are
-- never rewritten, the sole owner's own profile row is preserved as-is,
-- and employees created after the backup keep their profile, preferences
-- and grants; none of those may make an otherwise exact restore fail.
create function acf_private.full_restore_scope(data jsonb, backup_data jsonb)
returns jsonb language plpgsql stable set search_path='' as $scope$
declare normalized jsonb:=acf_private.normalize_full_data(data); owner text:=backup_data->>'owner_id';
begin
 return jsonb_build_object(
  'business',normalized->'business',
  'configuration',normalized->'configuration',
  'owner_id',normalized->'owner_id',
  'employees',(select coalesce(jsonb_agg(e-'login_account' order by e->>'id'),'[]'::jsonb)
   from jsonb_array_elements(normalized->'employees') e where e->>'id'<>owner
   and exists(select 1 from jsonb_array_elements(backup_data->'employees') b where b->>'id'=e->>'id')),
  'user_preferences',(select coalesce(jsonb_agg(r order by r::text),'[]'::jsonb)
   from jsonb_array_elements(normalized->'user_preferences') r
   where exists(select 1 from jsonb_array_elements(backup_data->'employees') e where e->>'id'=r->>'user_id')),
  'operation_grants',(select coalesce(jsonb_agg(r order by r::text),'[]'::jsonb)
   from jsonb_array_elements(normalized->'operation_grants') r
   where exists(select 1 from jsonb_array_elements(backup_data->'employees') e where e->>'id'=r->>'holder')));
end $scope$;
revoke all on function acf_private.full_restore_scope(jsonb,jsonb) from public,anon,authenticated;

-- Read-only backup preflight; no restore, delete, update, or authentication writes.
-- PostgreSQL JSONB canonical serialization matches the exporter checksum.
create function public.preview_backup_restore(backup jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $preview$
declare kind text; payload jsonb; business jsonb; configuration jsonb; expected jsonb; counts jsonb; current_counts jsonb; k text; missing_users bigint:=0; retired_users bigint:=0; owner_matches boolean:=true; current_business_checksum text; current_full_data jsonb; current_full_checksum text; configuration_legacy boolean:=false;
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
  current_full_data:=expected;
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
  -- A name now held by someone outside the backup (created after it) cannot
  -- be overwritten by a restore; display names stay unique system-wide.
  if exists(select 1 from jsonb_array_elements(payload->'employees') e
   join public.profiles p on lower(btrim(p.display_name))=lower(btrim(e->>'display_name'))
   where p.id<>(e->>'id')::uuid) then
   raise exception '姓名已被使用，请添加数字或其他文字区分';end if;
  business:=payload->'business'; configuration:=payload->'configuration';
 elsif kind='business' then business:=payload;
 else configuration:=payload;
 end if;
 if kind in ('business','full') then
  expected:=public.export_business_backup()->'data';
  if jsonb_typeof(business) is distinct from 'object' then raise exception '备份数据结构无效';end if;
  -- Backups exported before the plan recycle bin and publication sections
  -- existed remain restorable: absent sections read as empty (the file
  -- checksum above was verified against the file as exported). Unknown
  -- extra sections are still rejected by the exact key-set check.
  foreach k in array array['plan_recycle_bin','publication_drafts','publications',
   'publication_versions','publication_recipients','publication_reads',
   'publication_hides','publication_audit'] loop
   if not (business ? k) then business:=business||jsonb_build_object(k,'[]'::jsonb);end if;
  end loop;
  if (select array_agg(key order by key) from jsonb_object_keys(business) key) is distinct from
     (select array_agg(key order by key) from jsonb_object_keys(expected) key) then raise exception '备份数据结构无效';end if;
  for k in select jsonb_object_keys(expected) loop
   if jsonb_typeof(business->k) is distinct from 'array' then raise exception '备份数据结构无效';end if;
   if exists(select 1 from jsonb_array_elements(business->k) item where jsonb_typeof(item) is distinct from 'object') then raise exception '备份数据结构无效';end if;
  end loop;
  select jsonb_object_agg(key,jsonb_array_length(value)) into counts from jsonb_each(business);
  select jsonb_object_agg(key,jsonb_array_length(value)) into current_counts from jsonb_each(expected);
  current_business_checksum:=acf_private.backup_checksum(acf_private.normalize_business_data(expected));
  if kind='business' and backup->'counts' is distinct from
   (select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) from jsonb_each(counts)
    where backup->'counts' ? key)
  then raise exception '备份记录数量不匹配';end if;
  perform acf_private.validate_backup_plans(business);
  perform acf_private.validate_backup_publications(business);
  perform acf_private.validate_backup_reports(business);
  perform acf_private.validate_backup_business_links(business);
  perform acf_private.validate_backup_business_rows(business);
  -- Every record owner must resolve to a current employee. Historical actor IDs are separate.
  -- A full restore also rewrites employee identities, so every employee in
  -- the backup must still exist; Auth identities are never recreated.
  select count(distinct owners.id) into missing_users from (
   select coalesce(item->>'user_id',item->>'employee',item->>'reviewer_id') id
   from jsonb_each(business) t cross join lateral jsonb_array_elements(t.value) item
   union all
   select item->>'requested_by' from jsonb_array_elements(business->'plan_tasks') item
   union all
   select item->>'author_id' from jsonb_array_elements(business->'publication_drafts') item
   union all
   select item->>'id' from jsonb_array_elements(
     case when kind='full' then payload->'employees' else '[]'::jsonb end) item
  ) owners where owners.id is not null and not exists(select 1 from public.profiles p where p.id::text=owners.id);
  -- An employee whose login account has since been deleted (retired) blocks
  -- restore exactly like a missing employee: the preflight must say so up
  -- front instead of letting the restore fail after confirmation. A full
  -- backup taken after the retirement already records the retired state and
  -- stays restorable; a business backup carries no employee section, so any
  -- record owner who is retired now blocks it.
  if kind='full' then
   select count(distinct e->>'id') into retired_users
   from jsonb_array_elements(payload->'employees') e
   join public.profiles p on p.id=(e->>'id')::uuid
   where e->>'retired_at' is null and p.retired_at is not null;
  else
   select count(distinct owners.id) into retired_users from (
    select coalesce(item->>'user_id',item->>'employee',item->>'reviewer_id') id
    from jsonb_each(business) t cross join lateral jsonb_array_elements(t.value) item
    union all
    select item->>'requested_by' from jsonb_array_elements(business->'plan_tasks') item
    union all
    select item->>'author_id' from jsonb_array_elements(business->'publication_drafts') item
   ) owners join public.profiles p on p.id::text=owners.id
   where p.retired_at is not null;
  end if;
 end if;
 if kind in ('configuration','full') then
  expected:=public.export_configuration_backup()->'data';
  if jsonb_typeof(configuration) is distinct from 'object' then raise exception '备份数据结构无效';end if;
  -- Backups exported before the pagination/configuration fields existed
  -- carry only the original eight keys; they stay restorable and the new
  -- settings reset to defaults. Any other key set is rejected.
  configuration_legacy:=not (configuration ? 'report_page_days');
  configuration:=acf_private.expand_backup_configuration(configuration);
  if (select array_agg(key order by key) from jsonb_object_keys(configuration) key) is distinct from
     (select array_agg(key order by key) from jsonb_object_keys(expected) key) then raise exception '备份数据结构无效';end if;
  foreach k in array array['areas','inactive_areas','lines','inactive_lines','quick_words','inactive_quick_words'] loop
   if jsonb_typeof(configuration->k) is distinct from 'array' then raise exception '备份数据结构无效';end if;
   if exists(select 1 from jsonb_array_elements(configuration->k) item where jsonb_typeof(item) is distinct from 'string') then raise exception '备份数据结构无效';end if;
  end loop;
  perform acf_private.validate_backup_configuration(configuration);
 end if;
 if kind='full' then
  current_full_checksum:=acf_private.backup_checksum(acf_private.normalize_full_data(current_full_data));
 end if;
 return jsonb_build_object('kind',kind,'checksum_valid',true,'counts',counts,'current_counts',current_counts,
 'missing_current_employees',missing_users,'retired_current_employees',retired_users,'owner_matches',owner_matches,
 'restore_enabled',(kind='configuration' or (kind in ('business','full') and missing_users=0 and retired_users=0)),
 'current_business_checksum',current_business_checksum,
 'current_full_checksum',current_full_checksum,
 'current_configuration_checksum',case when kind in ('configuration','full') then acf_private.backup_checksum(expected) end,
 'configuration_legacy',configuration_legacy,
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
 -- Legacy backups expand to defaults for the newer fields; verification
 -- compares against that expanded shape, while the receipt keeps the
 -- backup file checksum like the business/full receipts.
 target:=jsonb_populate_record(null::public.system_settings,
  acf_private.expand_backup_configuration(backup->'data'));
 update public.system_settings set
  submission_deadline_days=target.submission_deadline_days,
  factory_timezone=target.factory_timezone,
  areas=target.areas,inactive_areas=target.inactive_areas,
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
revoke all on function public.restore_configuration_backup(jsonb,text) from public,anon,authenticated;
grant execute on function public.restore_configuration_backup(jsonb,text) to authenticated;

-- Candidate business restore: whole-batch overwrite of the 21 exported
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

-- Insert one backup section verbatim. Generated columns are excluded from
-- the column list; identity columns (publication_audit) are restored with
-- their exported values because they are part of the backup checksum, and
-- their sequence is advanced past the restored maximum.
create function acf_private.restore_business_section(records jsonb, relation regclass)
returns void language plpgsql volatile set search_path='' as $section$
declare columns text; identity_column text; sequence_name text;
begin
 select string_agg(format('%I',attname),',' order by attnum) into columns
 from pg_catalog.pg_attribute
 where attrelid=relation and attnum>0 and not attisdropped and attgenerated='';
 select attname into identity_column
 from pg_catalog.pg_attribute
 where attrelid=relation and attnum>0 and not attisdropped and attidentity<>''
 order by attnum limit 1;
 if identity_column is null then
  execute format('insert into %s(%s) select %s from jsonb_populate_recordset(null::%s,$1)',
    relation,columns,columns,relation) using records;
 else
  execute format('insert into %s(%s) overriding system value select %s from jsonb_populate_recordset(null::%s,$1)',
    relation,columns,columns,relation) using records;
  sequence_name:=pg_catalog.pg_get_serial_sequence(relation::text,identity_column);
  if sequence_name is not null then
   execute format('select pg_catalog.setval(%L,coalesce(max(%I),1),max(%I) is not null) from %s',
     sequence_name,identity_column,identity_column,relation);
  end if;
 end if;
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
  acf_private.plan_review_dismissals,acf_private.draft_save_receipts,public.plan_recycle_bin,
  public.publication_drafts,public.publications,public.publication_versions,
  public.publication_recipients,public.publication_reads,public.publication_hides,
  acf_private.publication_audit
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
 if (preview->>'retired_current_employees')::bigint>0 then
  raise exception '备份含已注销登录账号的员工，无法恢复业务数据';
 end if;
 business:=backup->'data';
 -- Historical drafts/items must be restored verbatim: the entry-date guard
 -- and item-identity tagging are for live entry, not for restore. The
 -- generation guard stays enabled; the caller's header was verified above.
 alter table public.work_drafts disable trigger check_draft_date;
 alter table public.report_versions disable trigger tag_version_items;
 alter table public.report_requests disable trigger tag_requested_items;
 -- Delete children before parents, then insert parents before children.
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
 update acf_private.report_system_state set generation=gen_random_uuid() where true;
 return jsonb_build_object('kind','business','restored',true,'receipt_id',receipt,
 'previous_checksum',previous->>'checksum','restored_checksum',backup->>'checksum','counts',preview->'counts');
end $restore$;
revoke all on function public.restore_business_backup(jsonb,text) from public,anon,authenticated;
grant execute on function public.restore_business_backup(jsonb,text) to authenticated;

-- Candidate full-system restore: business + configuration + employee
-- identities (profiles) + personal preferences + extra operation grants,
-- overwritten as one batch in a single transaction, with a protected
-- before-image snapshot and optimistic concurrency on the normalized
-- current full state. The sole owner's profile row and every Auth
-- credential are preserved untouched (auth.users is never written, login
-- accounts are not restored), no second administrator can be created
-- (backup validation plus the sole-admin guard stay enabled), and the
-- owner's own grants are never added to or removed. Audit sections in
-- the backup are validated but not rewound; the restore appends its own
-- grant-diff and management audit entries instead. Employees created
-- after the backup keep their profile, preferences and grants, because
-- their Auth identity cannot be deleted by a restore either.
create table acf_private.full_restore_history (
 id uuid primary key default gen_random_uuid(),
 actor uuid not null,
 restored_at timestamptz not null default clock_timestamp(),
 previous_backup jsonb not null,
 previous_checksum text not null,
 restored_checksum text not null,
 counts jsonb not null
);
alter table acf_private.full_restore_history enable row level security;
revoke all on acf_private.full_restore_history from public,anon,authenticated;

create function public.restore_full_backup(backup jsonb, expected_current_checksum text)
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
revoke all on function public.restore_full_backup(jsonb,text) from public,anon,authenticated;
grant execute on function public.restore_full_backup(jsonb,text) to authenticated;

commit;
