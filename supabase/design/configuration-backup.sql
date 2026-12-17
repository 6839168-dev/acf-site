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
