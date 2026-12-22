-- Isolated stage-3 pagination/configuration regression, rolled back after.
-- Requires report-pagination-config.sql plus the backup files (the legacy
-- backup section exercises export/preview/restore).
begin;
create temporary table page_actors(admin uuid,leader uuid,emp_a uuid,emp_b uuid,plain uuid,admin_session uuid);
insert into page_actors values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid());
insert into auth.users(id,email)
 select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid'
 from (select admin id from page_actors union all select leader from page_actors
       union all select emp_a from page_actors union all select emp_b from page_actors
       union all select plain from page_actors) q;
insert into public.profiles(id,display_name,is_admin,is_leader,active)
 select admin,'page admin',false,false,true from page_actors
 union all select leader,'page leader',false,true,true from page_actors
 union all select emp_a,'page employee A',false,false,true from page_actors
 union all select emp_b,'page employee B',false,false,true from page_actors
 union all select plain,'page plain employee',false,false,true from page_actors;
alter table public.profiles disable trigger guard_sole_admin_profile;
update public.profiles set is_admin=true where id=(select admin from page_actors);
alter table public.profiles enable trigger guard_sole_admin_profile;
insert into acf_private.system_owner(user_id) select admin from page_actors;
insert into auth.sessions(id,user_id,created_at,updated_at)
 select admin_session,admin,now(),now() from page_actors;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true)
from acf_private.report_system_state;
-- November 2026: A records on 10 even dates, B on 18/19/20.
-- Distinct recorded dates: 11. Items: 16. Hours: 32. Completed: 13.
insert into public.report_versions(user_id,work_date,revision,items,recorded_by,effective_submitted_at)
 select a.emp_a,date '2026-11-02'+((n-1)*2),1,
  jsonb_build_array(jsonb_build_object('shift','日班','area','','line','','job','A work',
   'hours',2,'status','完成','note','')),a.emp_a,now()
 from page_actors a cross join generate_series(1,10) n;
insert into public.report_versions(user_id,work_date,revision,items,recorded_by,effective_submitted_at)
 select a.emp_b,d,1,
  jsonb_build_array(
   jsonb_build_object('shift','日班','area','','line','','job','B done','hours',3,'status','完成','note',''),
   jsonb_build_object('shift','日班','area','','line','','job','B open','hours',1,'status','未完成','note','')),
  a.emp_b,now()
 from page_actors a cross join unnest(array[date '2026-11-18',date '2026-11-19',date '2026-11-20']) d;
grant select on page_actors to authenticated,anon;
-- Test-fixture only (rolled back): direct draft rows and legacy checksum
-- construction bypass the product RPC surface on purpose.
grant insert,select on public.work_drafts,public.plan_drafts to authenticated;
create policy page_test_plan_drafts on public.plan_drafts to authenticated using(true) with check(true);
grant execute on function acf_private.backup_checksum(jsonb),acf_private.backup_canonical(jsonb) to authenticated;
grant execute on function acf_private.plan_is_overdue(date),acf_private.factory_today() to authenticated;
set local role authenticated;
do $test$
declare f page_actors; page jsonb; page2 jsonb; cfg jsonb; saved public.system_settings;
 legacy jsonb; preview jsonb; receipt jsonb; exported jsonb; d date; token uuid;
begin
 select * into strict f from page_actors;

 -- Defaults: 7 recorded dates, America/New_York, zh-CN, ACF identity.
 if (select report_page_days from public.system_settings where id=1)<>7
 or (select factory_timezone from public.system_settings where id=1)<>'America/New_York'
 or (select default_language from public.system_settings where id=1)<>'zh-CN'
 or (select system_name_zh from public.system_settings where id=1)<>'ACF 工作管理系统'
 then raise exception 'configuration defaults changed'; end if;

 -- A plain employee cannot page team reports.
 perform set_config('request.jwt.claim.sub',f.plain::text,true);
 begin perform public.team_work_reports_page(date '2026-11-01',date '2026-11-30');
  raise exception 'plain employee paged team reports';
 exception when others then if sqlerrm<>'没有查看权限' then raise; end if; end;

 -- First page: newest 7 recorded dates, whole-range summary.
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 page:=public.team_work_reports_page(date '2026-11-01',date '2026-11-30');
 if page->'dates'<>'["2026-11-20","2026-11-19","2026-11-18","2026-11-16","2026-11-14","2026-11-12","2026-11-10"]'::jsonb
 or not (page->>'has_more')::boolean or page->>'next_before'<>'2026-11-10'
 or (page->>'page_days')::integer<>7 then raise exception 'first page dates wrong: %',page->'dates'; end if;
 if (page->'summary'->>'days')::integer<>11 or (page->'summary'->>'items')::integer<>16
 or (page->'summary'->>'hours')::numeric<>32 or (page->'summary'->>'completed')::integer<>13
 then raise exception 'whole-range summary wrong: %',page->'summary'; end if;
 if (select count(*) from jsonb_array_elements(page->'reports'))<>9
 then raise exception 'first page report count wrong'; end if;
 -- Per-employee summary covers the whole range, not the loaded page.
 if not exists(select 1 from jsonb_array_elements(page->'summary'->'employees') e
   where e->>'user_id'=f.emp_a::text and (e->>'days')::integer=10
   and (e->>'items')::integer=10 and (e->>'hours')::numeric=20)
 or not exists(select 1 from jsonb_array_elements(page->'summary'->'employees') e
   where e->>'user_id'=f.emp_b::text and (e->>'days')::integer=3
   and (e->>'items')::integer=6 and (e->>'hours')::numeric=12)
 then raise exception 'employee summary wrong: %',page->'summary'->'employees'; end if;

 -- Continuation appends the remaining recorded dates exactly once.
 page2:=public.team_work_reports_page(date '2026-11-01',date '2026-11-30',date '2026-11-10');
 if page2->'dates'<>'["2026-11-08","2026-11-06","2026-11-04","2026-11-02"]'::jsonb
 or (page2->>'has_more')::boolean or page2->'next_before'<>'null'::jsonb
 then raise exception 'second page wrong: %',page2->'dates'; end if;
 if exists(select 1 from jsonb_array_elements_text(page->'dates') a
   join jsonb_array_elements_text(page2->'dates') b on a=b)
 then raise exception 'pages overlap'; end if;
 -- Summary is identical on continuation pages.
 if page2->'summary'<>page->'summary' then raise exception 'summary drifted between pages'; end if;

 -- Custom range pages inside the range only.
 page:=public.team_work_reports_page(date '2026-11-05',date '2026-11-15');
 if page->'dates'<>'["2026-11-14","2026-11-12","2026-11-10","2026-11-08","2026-11-06"]'::jsonb
 or (page->>'has_more')::boolean then raise exception 'custom range page wrong: %',page->'dates'; end if;
 begin perform public.team_work_reports_page(date '2026-11-30',date '2026-11-01');
  raise exception 'reversed range accepted';
 exception when others then if sqlerrm<>'查询日期范围无效' then raise; end if; end;

 -- Single-employee month stays complete outside pagination (client query).
 if (select count(distinct work_date) from public.work_reports
     where user_id=f.emp_a and work_date between date '2026-11-01' and date '2026-11-30')<>10
 then raise exception 'single employee month incomplete'; end if;

 -- Export aggregate equals the paged summary for the same range.
 perform set_config('request.jwt.claim.sub',f.admin::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin,'session_id',f.admin_session,'role','authenticated')::text,true);
 if (select coalesce(sum(jsonb_array_length(items)),0) from public.exportable_work_reports()
     where work_date between date '2026-11-01' and date '2026-11-30')<>16
 then raise exception 'export items differ from summary'; end if;
 if (select coalesce(sum((item->>'hours')::numeric),0)
     from public.exportable_work_reports() r cross join lateral jsonb_array_elements(r.items) item
     where r.work_date between date '2026-11-01' and date '2026-11-30')<>32
 then raise exception 'export hours differ from summary'; end if;

 -- Only the administrator saves configuration.
 cfg:=jsonb_build_object('factory_timezone','America/New_York','report_page_days',3,
  'default_language','en','system_name_zh','测试系统','system_name_en','Test System',
  'system_name_es','Sistema de prueba','unit_name_zh','测试单位','unit_name_en','Test Unit',
  'unit_name_es','Unidad de prueba','print_title_zh','测试日报','print_title_en','Test Daily',
  'print_title_es','Diario de prueba','plan_print_title_zh','测试计划','plan_print_title_en','Test Plan',
  'plan_print_title_es','Plan de prueba');
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 begin perform public.save_system_configuration(cfg);
  raise exception 'leader saved system configuration';
 exception when others then if sqlerrm<>'无权修改系统配置' then raise; end if; end;
 perform set_config('request.jwt.claim.sub',f.admin::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin,'session_id',f.admin_session,'role','authenticated')::text,true);
 saved:=public.save_system_configuration(cfg);
 if saved.report_page_days<>3 or saved.default_language<>'en' or saved.system_name_zh<>'测试系统'
 then raise exception 'configuration save not applied'; end if;
 -- Page size 3 now applies to team paging.
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 page:=public.team_work_reports_page(date '2026-11-01',date '2026-11-30');
 if jsonb_array_length(page->'dates')<>3 or not (page->>'has_more')::boolean
 then raise exception 'configured page size not applied'; end if;
 -- Invalid values are refused without changing stored configuration.
 perform set_config('request.jwt.claim.sub',f.admin::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin,'session_id',f.admin_session,'role','authenticated')::text,true);
 begin perform public.save_system_configuration(cfg||'{"factory_timezone":"Not/AZone"}'::jsonb);
  raise exception 'invalid time zone accepted';
 exception when others then if sqlerrm<>'时区无效' then raise; end if; end;
 begin perform public.save_system_configuration(cfg||'{"report_page_days":5}'::jsonb);
  raise exception 'invalid page size accepted';
 exception when others then if sqlerrm<>'系统配置无效' then raise; end if; end;
 begin perform public.save_system_configuration(cfg||'{"default_language":"fr"}'::jsonb);
  raise exception 'invalid default language accepted';
 exception when others then if sqlerrm<>'系统配置无效' then raise; end if; end;
 begin perform public.save_system_configuration(cfg||'{"system_name_zh":"  "}'::jsonb);
  raise exception 'blank system name accepted';
 exception when others then if sqlerrm<>'系统配置无效' then raise; end if; end;
 if (select factory_timezone from public.system_settings where id=1)<>'America/New_York'
 then raise exception 'failed save changed time zone'; end if;

 -- Time zone drives every civil-date rule. Kiritimati (UTC+14) is always
 -- ahead of Niue (UTC-11), whatever the wall-clock time of this test.
 perform public.save_system_configuration(cfg||'{"factory_timezone":"Pacific/Kiritimati","report_page_days":7}'::jsonb);
 if acf_private.factory_today()<>(statement_timestamp() at time zone 'Pacific/Kiritimati')::date
 then raise exception 'factory_today ignores configured zone (Kiritimati)'; end if;
 d:=acf_private.factory_today();
 perform public.save_system_configuration(cfg||'{"factory_timezone":"Pacific/Niue","report_page_days":7}'::jsonb);
 if acf_private.factory_today()<>(statement_timestamp() at time zone 'Pacific/Niue')::date
 or acf_private.factory_today()>=d
 then raise exception 'factory_today ignores configured zone (Niue)'; end if;
 d:=acf_private.factory_today();

 -- Submission deadline follows the configured zone: with a 3-day window
 -- (today included) d-2 submits and d-3 is already overdue.
 perform set_config('request.jwt.claim.sub',f.emp_a::text,true);
 insert into public.work_drafts(user_id,work_date,shift,job,hours,status)
 values(f.emp_a,d-2,'日班','deadline ok',1,'完成') returning change_token into token;
 perform set_config('request.jwt.claim.sub',f.emp_a::text,true);
 perform public.submit_work_reports(array[token]);
 -- The draft guard itself refuses overdue dates; widen the window only to
 -- plant a draft, then restore it so submission must refuse the same date.
 begin
  insert into public.work_drafts(user_id,work_date,shift,job,hours,status)
  values(f.emp_a,d-3,'日班','deadline late',1,'完成');
  raise exception 'overdue draft accepted';
 exception when others then
  if sqlerrm<>'请选择允许录入的日期，超过期限请申请补交' then raise; end if; end;
 perform set_config('request.jwt.claim.sub',f.admin::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin,'session_id',f.admin_session,'role','authenticated')::text,true);
 perform public.set_factory_deadline(30);
 perform set_config('request.jwt.claim.sub',f.emp_a::text,true);
 insert into public.work_drafts(user_id,work_date,shift,job,hours,status)
 values(f.emp_a,d-3,'日班','deadline late',1,'完成') returning change_token into token;
 perform set_config('request.jwt.claim.sub',f.admin::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin,'session_id',f.admin_session,'role','authenticated')::text,true);
 perform public.set_factory_deadline(3);
 perform set_config('request.jwt.claim.sub',f.emp_a::text,true);
 begin perform public.submit_work_reports(array[token]);
  raise exception 'overdue draft submitted directly';
 exception when others then if sqlerrm<>'日期已超出提交期限' then raise; end if; end;
 -- Future work dates are refused in the configured zone.
 begin
  insert into public.work_drafts(user_id,work_date,shift,job,hours,status)
  values(f.emp_a,d+1,'日班','future',1,'完成');
  raise exception 'future draft accepted';
 exception when others then
  if sqlerrm='future draft accepted' then raise; end if; end;

 -- Plan deadline: the end date itself is still submittable, the day
 -- before factory today is overdue.
 if acf_private.plan_is_overdue(d) or not acf_private.plan_is_overdue(d-1)
 then raise exception 'plan overdue boundary wrong'; end if;
 insert into public.plan_drafts(user_id,period_start,period_end,content)
 values(f.emp_a,d,d,'plan ending today') returning change_token into token;
 perform public.submit_plan_drafts(array[token]);
 perform set_config('request.jwt.claim.sub',f.emp_b::text,true);
 insert into public.plan_drafts(user_id,period_start,period_end,content)
 values(f.emp_b,d-1,d-1,'plan ended yesterday') returning change_token into token;
 perform set_config('request.jwt.claim.sub',f.emp_b::text,true);
 begin perform public.submit_plan_drafts(array[token]);
  raise exception 'overdue plan submitted directly';
 exception when others then if sqlerrm<>'计划已超期，请申请补交或修改' then raise; end if; end;

 -- Task assignment (催办) rejects dates after factory today only.
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.assign_report_tasks(f.emp_b,array[d],null);
 begin perform public.assign_report_tasks(f.emp_b,array[d+1],null);
  raise exception 'future task date accepted';
 exception when others then if sqlerrm<>'无法发送该任务' then raise; end if; end;

 -- Configuration backup carries the new fields; a legacy backup without
 -- them previews as legacy and restores them to defaults.
 perform set_config('request.jwt.claim.sub',f.admin::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin,'session_id',f.admin_session,'role','authenticated')::text,true);
 perform public.save_system_configuration(cfg||'{"factory_timezone":"America/New_York","report_page_days":15}'::jsonb);
 exported:=public.export_configuration_backup();
 if exported->'data'->>'system_name_zh'<>'测试系统'
 or (exported->'data'->>'report_page_days')::integer<>15
 or exported->'data'->>'default_language'<>'en'
 then raise exception 'configuration backup missing new fields'; end if;
 legacy:=jsonb_set(exported,'{data}',(exported->'data')
  -'report_page_days'-'system_name_zh'-'system_name_en'-'system_name_es'
  -'unit_name_zh'-'unit_name_en'-'unit_name_es'
  -'print_title_zh'-'print_title_en'-'print_title_es'
  -'plan_print_title_zh'-'plan_print_title_en'-'plan_print_title_es'-'default_language');
 legacy:=jsonb_set(legacy,'{checksum}',
  to_jsonb(acf_private.backup_checksum(legacy->'data')));
 preview:=public.preview_backup_restore(legacy);
 if not (preview->>'configuration_legacy')::boolean
 then raise exception 'legacy configuration backup not flagged'; end if;
 receipt:=public.restore_configuration_backup(legacy,exported->>'checksum');
 if receipt->>'restored_checksum'<>legacy->>'checksum'
 or not (receipt->>'configuration_legacy')::boolean
 then raise exception 'legacy restore receipt wrong'; end if;
 if (select system_name_zh from public.system_settings where id=1)<>'ACF 工作管理系统'
 or (select report_page_days from public.system_settings where id=1)<>7
 or (select default_language from public.system_settings where id=1)<>'zh-CN'
 then raise exception 'legacy restore did not reset new fields to defaults'; end if;
 -- A legacy full backup (configuration without the new fields) also
 -- previews as legacy instead of being rejected for its key set.
 exported:=public.export_full_backup();
 legacy:=jsonb_set(exported,'{data,configuration}',(exported->'data'->'configuration')
  -'report_page_days'-'system_name_zh'-'system_name_en'-'system_name_es'
  -'unit_name_zh'-'unit_name_en'-'unit_name_es'
  -'print_title_zh'-'print_title_en'-'print_title_es'
  -'plan_print_title_zh'-'plan_print_title_en'-'plan_print_title_es'-'default_language');
 legacy:=jsonb_set(legacy,'{checksum}',
  to_jsonb(acf_private.backup_checksum(legacy->'data')));
 preview:=public.preview_backup_restore(legacy);
 if preview->>'kind'<>'full' or not (preview->>'configuration_legacy')::boolean
 then raise exception 'legacy full backup not flagged'; end if;
 -- A backup with an unknown key set is still rejected.
 exported:=public.export_configuration_backup();
 legacy:=jsonb_set(exported,'{data}',(exported->'data')||'{"surprise":1}'::jsonb);
 legacy:=jsonb_set(legacy,'{checksum}',
  to_jsonb(acf_private.backup_checksum(legacy->'data')));
 begin perform public.preview_backup_restore(legacy);
  raise exception 'unknown configuration keys accepted';
 exception when others then if sqlerrm<>'备份数据结构无效' then raise; end if; end;
end $test$;
-- Display identity is readable before login.
set local role anon;
do $display$
begin
 if public.system_display_config()->>'system_name_zh'<>'ACF 工作管理系统'
 or public.system_display_config()->>'default_language'<>'zh-CN'
 then raise exception 'display config wrong for anon'; end if;
end $display$;
reset role;
rollback;
