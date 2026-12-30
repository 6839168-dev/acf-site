-- Final-state business reset test. All migrations must already be installed.
-- Isolated empty CI database only; BEGIN/ROLLBACK never modifies the test baseline.
begin;
do $$ begin
 if exists(select from auth.users) or exists(select from public.profiles)
 then raise exception 'business reset test requires an empty isolated database';end if;
end $$;
create temporary table reset_fixture(admin_id uuid, employee_id uuid, session_id uuid, fresh_session uuid, work_day date);
insert into reset_fixture select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),acf_private.factory_today();
insert into auth.users(id,email,encrypted_password)
 select admin_id,encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid','fixture-admin-password-verifier' from reset_fixture
 union all select employee_id,encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid','fixture-employee-password-verifier' from reset_fixture;
insert into public.profiles(id,display_name)
 select admin_id,'Reset owner' from reset_fixture
 union all select employee_id,'Reset employee' from reset_fixture;
-- Initial owner bootstrap is maintenance-only; normal UI cannot create admins.
alter table public.profiles disable trigger guard_sole_admin_profile;
update public.profiles set is_admin=true where id=(select admin_id from reset_fixture);
alter table public.profiles enable trigger guard_sole_admin_profile;
insert into acf_private.system_owner(user_id) select admin_id from reset_fixture;
insert into auth.sessions(id,user_id,created_at,updated_at)
 select session_id,admin_id,now(),now() from reset_fixture
 union all select fresh_session,admin_id,now(),now() from reset_fixture;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true)
 from acf_private.report_system_state;
-- Populate every business relation, including a revoked publication and
-- historical receipts. These are maintenance-only fixtures, not API grants.
insert into public.report_versions(user_id,work_date,revision,items,recorded_by,effective_submitted_at)
 select employee_id,work_day,1,'[{"shift":"日班","area":"","line":"","job":"reset report","hours":1,"status":"完成","note":""}]'::jsonb,employee_id,now() from reset_fixture;
insert into public.work_drafts(user_id,work_date,shift,job,hours,status)
 select employee_id,work_day,'日班','reset draft',1,'完成' from reset_fixture;
insert into public.report_requests(user_id,work_date,base_revision,items)
 select user_id,work_date,revision,items from public.report_versions;
insert into public.report_tasks(user_id,work_date,requested_by,task_type)
 select employee_id,work_day,admin_id,'revision' from reset_fixture;
insert into public.report_recycle_bin(user_id,work_date,deletion_revision,items,deleted_by,deleted_by_name)
 select r.user_id,r.work_date,2,r.items,f.admin_id,'Reset owner' from public.report_versions r cross join reset_fixture f;
insert into acf_private.report_review_dismissals(reviewer_id,request_id)
 select f.admin_id,r.id from reset_fixture f cross join public.report_requests r;
insert into public.plan_drafts(user_id,period_start,period_end,content)
 select employee_id,work_day,work_day,'reset fixture plan' from reset_fixture;
insert into public.plan_versions(user_id,period_start,period_end,revision,items,recorded_by)
 select employee_id,work_day,work_day,1,'[{"content":"reset plan"}]'::jsonb,employee_id from reset_fixture;
insert into public.plan_requests(user_id,period_start,period_end,base_revision,original_items,proposed_items)
 select user_id,period_start,period_end,revision,items,'[{"content":"reset plan revision"}]'::jsonb from public.plan_versions;
insert into acf_private.plan_tasks(user_id,requested_by,period_start,period_end,task_type)
 select employee_id,admin_id,work_day,work_day,'revision' from reset_fixture;
insert into public.plan_recycle_bin(user_id,period_start,period_end,deletion_revision,items,deleted_by,deleted_by_name)
 select v.user_id,v.period_start,v.period_end,2,v.items,f.admin_id,'Reset owner' from public.plan_versions v cross join reset_fixture f;
insert into acf_private.plan_review_dismissals(reviewer_id,request_id)
 select f.admin_id,r.id from reset_fixture f cross join public.plan_requests r;
insert into acf_private.draft_save_receipts(employee,draft_kind,request_id,payload_hash)
 select employee_id,k,gen_random_uuid(),md5(k) from reset_fixture cross join (values('work'),('plan')) kinds(k);
insert into public.publications(kind,current_version,original_publisher)
 select 'notice',1,admin_id from reset_fixture;
insert into public.publications(kind,status,current_version,original_publisher,revoked_by,revoked_at)
 select 'arrangement','revoked',1,admin_id,admin_id,now() from reset_fixture;
insert into public.publication_versions(publication_id,version,period_start,period_end,title,items,recorded_by)
 select p.id,1,case when p.kind='arrangement' then f.work_day end,
  case when p.kind='arrangement' then f.work_day end,'Reset publication','[{"content":"reset publication body"}]'::jsonb,f.admin_id
 from public.publications p cross join reset_fixture f;
insert into public.publication_drafts(author_id,kind,title,items,recipients)
 select admin_id,'notice','Reset publication draft','[{"content":"reset draft"}]'::jsonb,array[employee_id] from reset_fixture;
insert into acf_private.publication_save_receipts(author_id,request_id,draft_id)
 select author_id,gen_random_uuid(),id from public.publication_drafts;
insert into public.publication_recipients(publication_id,recipient_id,added_by)
 select p.id,f.employee_id,f.admin_id from public.publications p cross join reset_fixture f;
insert into public.publication_reads(publication_id,recipient_id,version)
 select p.id,f.employee_id,1 from public.publications p cross join reset_fixture f;
insert into public.publication_hides(publication_id,recipient_id,version)
 select p.id,f.employee_id,1 from public.publications p cross join reset_fixture f;
insert into acf_private.publication_audit(publication_id,kind,action,version,original_publisher,actor,recipients)
 select p.id,p.kind,'publish',1,f.admin_id,f.admin_id,array[f.employee_id] from public.publications p cross join reset_fixture f;
insert into acf_private.business_restore_history(actor,previous_backup,previous_checksum,restored_checksum,counts)
 select admin_id,'{}','previous-fixture','reset-fixture','{}' from reset_fixture;
insert into acf_private.full_restore_history(actor,previous_backup,previous_checksum,restored_checksum,counts)
 select admin_id,'{}','previous-fixture','reset-fixture','{}' from reset_fixture;
-- Non-business data must survive exactly, including a nonempty grant and
-- preferences. Configuration includes the current trilingual catalogs.
insert into acf_private.operation_grants(holder,permission,granted_by)
 select employee_id,'can_view_team_reports',admin_id from reset_fixture;
insert into public.user_preferences(user_id,interface_language)
 select employee_id,'es' from reset_fixture on conflict(user_id) do update set interface_language=excluded.interface_language;
insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 select admin_id,employee_id,'can_view_team_reports',true from reset_fixture;
insert into public.report_management_logs(batch_id,actor_id,actor_name,operation,report_count,item_count,total_hours)
 select gen_random_uuid(),admin_id,'Reset owner','reset_system',0,0,0 from reset_fixture;
create temporary table reset_preserved(relation_name regclass primary key,snapshot jsonb);
create temporary table reset_business_relations(relation_name regclass primary key);
insert into reset_business_relations values
 ('public.work_drafts'),('public.report_requests'),('public.report_tasks'),('public.report_recycle_bin'),('public.report_versions'),
 ('acf_private.report_review_dismissals'),('public.plan_drafts'),('public.plan_requests'),('public.plan_versions'),
 ('acf_private.plan_tasks'),('public.plan_recycle_bin'),('acf_private.plan_review_dismissals'),
 ('acf_private.draft_save_receipts'),('public.publication_drafts'),('public.publications'),
 ('public.publication_versions'),('public.publication_recipients'),('public.publication_reads'),('public.publication_hides'),
 ('acf_private.publication_audit'),('acf_private.publication_save_receipts'),
 ('acf_private.business_restore_history'),('acf_private.full_restore_history');
do $seed$
declare rel regclass;n bigint;snapshot jsonb;
begin
 for rel in select relation_name from reset_business_relations loop
  execute format('select count(*) from %s',rel) into n;
  if n=0 then raise exception 'empty reset fixture: %',rel; end if;
 end loop;
 foreach rel in array array['auth.users'::regclass,'auth.sessions'::regclass,'public.profiles'::regclass,
 'acf_private.system_owner'::regclass,'public.system_settings'::regclass,'public.user_preferences'::regclass,
 'acf_private.operation_grants'::regclass,'acf_private.operation_grant_audit'::regclass] loop
  execute format('select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),''[]''::jsonb) from %s x',rel) into snapshot;
  if jsonb_array_length(snapshot)=0 then raise exception 'empty preserved fixture: %',rel; end if;
  insert into reset_preserved values(rel,snapshot);
 end loop;
end $seed$;
grant select on reset_fixture to authenticated;
set local role authenticated;
do $test$
declare f reset_fixture;ticket jsonb; before_generation uuid; k text;
begin
 select * into strict f from reset_fixture;
 raise notice 'business reset: employee denial';
 perform set_config('request.jwt.claim.sub',f.employee_id::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.employee_id,'session_id',gen_random_uuid())::text,true);
 begin
  perform public.preview_business_reset();
  raise exception 'employee was allowed to preview business reset';
 exception when raise_exception then
  if sqlerrm<>'仅总管理员可重置' then raise;end if;
 end;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin_id,'session_id',f.session_id,'role','authenticated')::text,true);
 raise notice 'business reset: owner generation';
 before_generation=public.report_generation();
 raise notice 'business reset: legacy preview denial';
 -- The legacy API is absent, not merely permission-revoked. Assert the
 -- catalog directly; the obsolete call cannot be resolved by PostgREST.
 if to_regprocedure('public.preview_report_reset()') is not null
  or to_regprocedure('public.reset_report_system(uuid,text)') is not null
  or to_regprocedure('acf_private.preview_report_reset()') is not null
  or to_regprocedure('acf_private.reset_report_system(uuid,text)') is not null
 then raise exception 'obsolete reset routine still exists';end if;
 if not has_function_privilege('authenticated','public.preview_business_reset()','EXECUTE')
  or not has_function_privilege('authenticated','public.reset_business_data(uuid,text)','EXECUTE')
  or has_function_privilege('anon','public.preview_business_reset()','EXECUTE')
  or has_function_privilege('anon','public.reset_business_data(uuid,text)','EXECUTE')
  or has_function_privilege('authenticated','acf_private.preview_business_reset()','EXECUTE')
  or has_function_privilege('authenticated','acf_private.reset_business_data(uuid,text)','EXECUTE')
 then raise exception 'business reset function ACL mismatch';end if;
 raise notice 'business reset: new preview';
 ticket=public.preview_business_reset();
 raise notice 'business reset: check counts';
 if ticket->>'scope' is distinct from 'business_v1' then raise exception 'missing business preview scope';end if;
 foreach k in array array['reports','items','drafts','requests','tasks','versions','recycled',
  'plan_drafts','plan_versions','plan_requests','plan_tasks','plan_recycled','publications','publication_drafts','publication_receipts','other_business'] loop
  if coalesce((ticket->'counts'->>k)::integer,0)<1 then raise exception 'reset preview omitted %',k;end if;
 end loop;
 raise notice 'business reset: deny unverified session';
 begin
  perform public.reset_business_data((ticket->>'challenge')::uuid,'确认重置');
  raise exception 'reset accepted without fresh password reauthentication';
 exception when raise_exception then
  if sqlerrm<>'请重新验证管理员身份' then raise;end if;
 end;
 perform set_config('request.jwt.claims',
   jsonb_build_object('sub',f.admin_id,'session_id',f.fresh_session,'role','authenticated',
     'amr',jsonb_build_array(jsonb_build_object('method','password',
       'timestamp',ceil(extract(epoch from clock_timestamp())))))::text,true);
 -- The old signature remains absent even with a fresh owner session.
 if to_regprocedure('public.reset_report_system(uuid,text)') is not null
 then raise exception 'legacy reset exposed after reauthentication';end if;
 raise notice 'business reset: execute new reset';
 perform public.reset_business_data((ticket->>'challenge')::uuid,'确认重置');
 raise notice 'business reset: check generation';
 if public.report_generation()=before_generation
 then raise exception 'business reset did not advance generation';end if;
end $test$;
-- Assertions need maintenance visibility, not broadened application grants.
reset role;
do $verify$
declare rel regclass;n bigint;entry record;actual jsonb;
begin
 for rel in select relation_name from reset_business_relations loop
  execute format('select count(*) from %s',rel) into n;
  if n<>0 then raise exception 'business reset left % rows in %',n,rel;end if;
 end loop;
 if exists(select from public.work_reports) or exists(select from public.report_task_history)
  or exists(select from acf_private.reset_challenges) then raise exception 'business reset left derived or challenge records';end if;
 for entry in select * from reset_preserved loop
  execute format('select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text),''[]''::jsonb) from %s x',entry.relation_name) into actual;
  if actual is distinct from entry.snapshot then raise exception 'reset changed preserved data: %',entry.relation_name;end if;
 end loop;
 if (select count(*) from public.report_management_logs where operation='reset_system')<>2
 then raise exception 'business reset did not preserve old audit and add new audit';end if;
end $verify$;
rollback;
