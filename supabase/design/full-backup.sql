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
 'data',data,'checksum',encode(sha256(convert_to(data::text,'UTF8')),'hex'));
end $full$;
revoke all on function public.export_full_backup() from public,anon,authenticated;
grant execute on function public.export_full_backup() to authenticated;
