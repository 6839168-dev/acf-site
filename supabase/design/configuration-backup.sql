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
  'quick_words',s.quick_words,'inactive_quick_words',s.inactive_quick_words
 ) into strict data from public.system_settings s where s.id=1;
 return jsonb_build_object('format','openaa-configuration-backup-v1','schema_version',1,
 'exported_at',statement_timestamp(),'data',data,
 'checksum',encode(sha256(convert_to(data::text,'UTF8')),'hex'));
end $config$;
revoke all on function public.export_configuration_backup() from public,anon,authenticated;
grant execute on function public.export_configuration_backup() to authenticated;
