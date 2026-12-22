select md5(jsonb_build_object('owner',(select user_id from acf_private.system_owner),
 'generation',(select generation from acf_private.report_system_state),
 'auth',array(select id from auth.users order by id),
 'profiles',array(select id from public.profiles order by id),
 'config',(select to_jsonb(s) from public.system_settings s where id=1))::text) as snapshot;