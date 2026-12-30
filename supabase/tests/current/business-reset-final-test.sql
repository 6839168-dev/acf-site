-- Final-state business reset test. All migrations must already be installed.
-- Isolated empty CI database only; BEGIN/ROLLBACK never modifies the test baseline.
begin;
do $$ begin
 if exists(select from auth.users) or exists(select from public.profiles)
 then raise exception 'business reset test requires an empty isolated database';end if;
end $$;
create temporary table reset_fixture(admin_id uuid, employee_id uuid, session_id uuid, work_day date);
insert into reset_fixture select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),acf_private.factory_today();
insert into auth.users(id,email)
 select admin_id,encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid' from reset_fixture
 union all select employee_id,encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid' from reset_fixture;
insert into public.profiles(id,display_name)
 select admin_id,'Reset owner' from reset_fixture
 union all select employee_id,'Reset employee' from reset_fixture;
-- Initial owner bootstrap is maintenance-only; normal UI cannot create admins.
alter table public.profiles disable trigger guard_sole_admin_profile;
update public.profiles set is_admin=true where id=(select admin_id from reset_fixture);
alter table public.profiles enable trigger guard_sole_admin_profile;
insert into acf_private.system_owner(user_id) select admin_id from reset_fixture;
insert into auth.sessions(id,user_id,created_at,updated_at)
 select session_id,admin_id,now(),now() from reset_fixture;
insert into public.report_versions(user_id,work_date,revision,items,effective_submitted_at,recorded_by,recorded_at)
 select employee_id,work_day,1,
 '[{"shift":"日班","area":"","line":"","job":"reset fixture","hours":1,"status":"完成","note":""}]'::jsonb,
 now(),employee_id,now() from reset_fixture;
insert into public.plan_drafts(user_id,period_start,period_end,content)
 select employee_id,work_day,work_day,'reset fixture plan' from reset_fixture;
insert into public.publications(kind,current_version,original_publisher)
 select 'notice',1,admin_id from reset_fixture;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true)
 from acf_private.report_system_state;
grant select on reset_fixture to authenticated;
set local role authenticated;
do $test$
declare f reset_fixture;ticket jsonb; before_generation uuid;fresh_session uuid:=gen_random_uuid();
begin
 select * into strict f from reset_fixture;
 perform set_config('request.jwt.claim.sub',f.employee_id::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.employee_id,'session_id',gen_random_uuid())::text,true);
 begin
  perform public.preview_report_reset();
  raise exception 'employee was allowed to preview business reset';
 exception when raise_exception then
  if sqlerrm<>'仅管理员可重置' then raise;end if;
 end;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin_id,'session_id',f.session_id,'role','authenticated')::text,true);
 before_generation=public.report_generation();
 ticket=public.preview_report_reset();
 if (ticket->'counts'->>'reports')::integer<>1
 or (ticket->'counts'->>'plan_drafts')::integer<>1
 or (ticket->'counts'->>'publications')::integer<>1
 then raise exception 'reset preview omitted active business data';end if;
 begin
  perform public.reset_report_system((ticket->>'challenge')::uuid,'确认重置');
  raise exception 'reset accepted without fresh password reauthentication';
 exception when raise_exception then
  if sqlerrm<>'请重新验证管理员身份' then raise;end if;
 end;
 insert into auth.sessions(id,user_id,created_at,updated_at)
 values(fresh_session,f.admin_id,now(),now());
 perform set_config('request.jwt.claims',
   jsonb_build_object('sub',f.admin_id,'session_id',fresh_session,'role','authenticated',
     'amr',jsonb_build_array(jsonb_build_object('method','password',
       'timestamp',ceil(extract(epoch from clock_timestamp())))))::text,true);
 perform public.reset_report_system((ticket->>'challenge')::uuid,'确认重置');
 if exists(select from public.report_versions)
 or exists(select from public.plan_drafts)
 or exists(select from public.publications)
 or exists(select from public.publication_drafts)
 or exists(select from public.plan_versions)
 or exists(select from public.report_recycle_bin)
 or exists(select from public.plan_recycle_bin)
 then raise exception 'business reset left active or recycled data';end if;
 if (select count(*) from public.profiles)<>2
 or (select count(*) from auth.users)<>2
 or not exists(select from acf_private.system_owner where user_id=f.admin_id)
 or not exists(select from public.system_settings)
 then raise exception 'business reset changed accounts or configuration';end if;
 if not exists(select from public.report_management_logs where operation='reset_system')
 then raise exception 'business reset did not preserve audit';end if;
 if public.report_generation()=before_generation
 then raise exception 'business reset did not advance generation';end if;
end $test$;
reset role;
rollback;
