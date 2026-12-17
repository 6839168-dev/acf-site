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
