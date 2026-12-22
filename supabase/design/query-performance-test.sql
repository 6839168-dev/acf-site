-- Run only on the fully migrated isolated CI database; fixtures roll back.
begin;

-- Require usable non-partial indexes with the FK as the leading key.
do $test$
declare f record;
begin
 for f in select * from (values
   ('acf_private.operation_grants'::regclass,'granted_by'),
   ('acf_private.plan_tasks'::regclass,'completed_request_id'),
   ('acf_private.plan_tasks'::regclass,'requested_by'),
   ('acf_private.report_review_dismissals'::regclass,'request_id'),
   ('public.profiles'::regclass,'login_user_id')
 ) as expected(tab,col) loop
   if not exists (
     select 1 from pg_index i
     join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
     join pg_class c on c.oid=i.indexrelid
     join pg_am am on am.oid=c.relam
     where i.indrelid=f.tab and a.attname=f.col and i.indisvalid
       and i.indisready and i.indpred is null and am.amname='btree'
   ) then raise exception 'missing FK index: %.%', f.tab,f.col; end if;
 end loop;
end $test$;

-- Check the role, command and exact predicates (aside from the new
-- InitPlan subquery). The original restrictive guards must still exist.
do $test$
declare f record; p record; expr text;
begin
 for f in select * from (values
   ('profiles','profile_read','SELECT', $$((id=auth.uid())oracf_private.allowed('admin'::text))$$,null),
   ('user_preferences','preferences_read','SELECT', $$((user_id=auth.uid())andacf_private.allowed('active'::text))$$,null),
   ('user_preferences','preferences_insert','INSERT', null,$$((user_id=auth.uid())andacf_private.allowed('active'::text))$$),
   ('user_preferences','preferences_update','UPDATE', $$((user_id=auth.uid())andacf_private.allowed('active'::text))$$,$$((user_id=auth.uid())andacf_private.allowed('active'::text))$$),
   ('work_drafts','own_drafts','ALL', $$((user_id=auth.uid())andacf_private.allowed('write'::text))$$,$$((user_id=auth.uid())andacf_private.allowed('write'::text)and(work_date<=acf_private.factory_today()))$$),
   ('report_requests','request_read','SELECT', $$(acf_private.allowed('active'::text)and((user_id=auth.uid())oracf_private.can_review(user_id)))$$,null),
   ('report_versions','version_read','SELECT', $$(acf_private.allowed('active'::text)and((user_id=auth.uid())oracf_private.report_access('can_view_team_reports'::text,user_id)))$$,null),
   ('report_tasks','task_read','SELECT', $$(acf_private.allowed('active'::text)and((user_id=auth.uid())oracf_private.can_review(user_id)oracf_private.report_access('can_assign_tasks'::text,user_id)))$$,null)
 ) as expected(tab,name,command,qual,chk) loop
   select * into strict p from pg_policies where schemaname='public' and tablename=f.tab and policyname=f.name;
   if p.roles is distinct from array['authenticated']::name[] or p.permissive<>'PERMISSIVE' or p.cmd<>f.command
   then raise exception 'policy metadata changed: %',f.name; end if;
   if f.qual is not null and p.qual !~* 'select\s+auth\.uid\(\)' then raise exception 'missing USING initplan: %',f.name; end if;
   if f.chk is not null and p.with_check !~* 'select\s+auth\.uid\(\)' then raise exception 'missing CHECK initplan: %',f.name; end if;
   expr:=regexp_replace(regexp_replace(lower(p.qual),'\(\s*select\s+auth\.uid\(\)(\s+as\s+uid)?\s*\)','auth.uid()','g'),'\s+','','g');
   if expr is distinct from f.qual then raise exception 'USING predicate changed: %: %',f.name,expr; end if;
   expr:=regexp_replace(regexp_replace(lower(p.with_check),'\(\s*select\s+auth\.uid\(\)(\s+as\s+uid)?\s*\)','auth.uid()','g'),'\s+','','g');
   if expr is distinct from f.chk then raise exception 'CHECK predicate changed: %: %',f.name,expr; end if;
   if (select count(*) from pg_policies where schemaname='public' and tablename=f.tab
     and policyname in ('active_account_only','owner_session_current') and permissive='RESTRICTIVE'
     and cmd='ALL' and roles=array['authenticated']::name[])<>2 then
     raise exception 'restrictive guards missing: %',f.tab;
   end if;
 end loop;
end $test$;

-- Real RLS evaluation, not just inspection of policy definitions.
create temporary table performance_fixture(employee uuid,other_employee uuid,leader uuid,disabled uuid,d date,items jsonb);
insert into performance_fixture select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),acf_private.factory_today(),
 '[{"shift":"日班","area":"","line":"","job":"QA performance","hours":1,"status":"完成","note":""}]'::jsonb;
grant select on performance_fixture to authenticated;
insert into auth.users(id,email)
 select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid'
 from performance_fixture cross join lateral unnest(array[employee,other_employee,leader,disabled]) id;
insert into public.profiles(id,display_name,is_leader,active)
 select id,'QA-performance-'||id::text,id=leader,id<>disabled
 from performance_fixture cross join lateral unnest(array[employee,other_employee,leader,disabled]) id;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true)
 from acf_private.report_system_state;
insert into public.report_versions(user_id,work_date,revision,items,recorded_by,effective_submitted_at)
 select employee,d,1,items,employee,now() from performance_fixture;
insert into public.report_requests(user_id,work_date,base_revision,items)
 select employee,d,1,items from performance_fixture;
insert into public.report_tasks(user_id,work_date,requested_by,task_type)
 select employee,d,leader,'revision' from performance_fixture;

set local role authenticated;
do $test$
declare f performance_fixture; n integer;
begin
 select * into strict f from performance_fixture;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.employee,'role','authenticated')::text,true);

 if not exists(select from public.profiles where id=f.employee)
 or exists(select from public.profiles where id=f.other_employee)
 or not exists(select from public.report_versions where user_id=f.employee)
 or not exists(select from public.report_requests where user_id=f.employee)
 or not exists(select from public.report_tasks where user_id=f.employee)
 then raise exception 'employee own read / profile isolation broken'; end if;

 insert into public.user_preferences(user_id,default_shift) values(f.employee,'日班')
 on conflict(user_id) do update set default_shift=excluded.default_shift;
 update public.user_preferences set interface_language='es' where user_id=f.employee;
 if not exists(select from public.user_preferences where user_id=f.employee and interface_language='es')
 then raise exception 'own preference update missing'; end if;
 begin
   insert into public.user_preferences(user_id,default_shift) values(f.other_employee,'夜班');
   raise exception 'cross-account preference insert accepted';
 exception when insufficient_privilege then null; end;

 insert into public.work_drafts(work_date,shift,job,hours,status) values(f.d,'日班','QA-private',1,'完成');
 update public.work_drafts set note='updated' where user_id=f.employee and job='QA-private';
 if not exists(select from public.work_drafts where user_id=f.employee and note='updated')
 then raise exception 'own draft update missing'; end if;
 begin
   insert into public.work_drafts(work_date,shift,job,hours,status) values(f.d+1,'日班','future',1,'完成');
   raise exception 'future draft accepted';
 exception when insufficient_privilege then null; end;
 begin
   insert into public.work_drafts(user_id,work_date,shift,job,hours,status)
     values(f.other_employee,f.d,'日班','cross-account',1,'完成');
   raise exception 'cross-account draft accepted';
 exception when insufficient_privilege then null; end;

 perform set_config('request.jwt.claim.sub',f.other_employee::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.other_employee,'role','authenticated')::text,true);
 if exists(select from public.user_preferences where user_id=f.employee)
 or exists(select from public.work_drafts where user_id=f.employee)
 or exists(select from public.report_versions where user_id=f.employee)
 or exists(select from public.report_requests where user_id=f.employee)
 or exists(select from public.report_tasks where user_id=f.employee)
 then raise exception 'ungranted employee data leak'; end if;
 update public.user_preferences set interface_language='en' where user_id=f.employee;
 get diagnostics n=row_count;
 if n<>0 then raise exception 'cross-account preference update accepted'; end if;
 update public.work_drafts set note='leak' where user_id=f.employee;
 get diagnostics n=row_count;
 if n<>0 then raise exception 'cross-account draft update accepted'; end if;

 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.leader,'role','authenticated')::text,true);
 if not exists(select from public.profiles where id=f.employee)
 or not exists(select from public.report_versions where user_id=f.employee)
 or not exists(select from public.report_requests where user_id=f.employee)
 or not exists(select from public.report_tasks where user_id=f.employee)
 or exists(select from public.work_drafts where user_id=f.employee)
 or exists(select from public.user_preferences where user_id=f.employee)
 then raise exception 'leader scope changed'; end if;

 perform set_config('request.jwt.claim.sub',f.disabled::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.disabled,'role','authenticated')::text,true);
 if exists(select from public.profiles where id=f.disabled)
 or exists(select from public.report_versions where user_id=f.employee)
 or exists(select from public.report_requests where user_id=f.employee)
 or exists(select from public.report_tasks where user_id=f.employee)
 then raise exception 'disabled account received data'; end if;
end $test$;
rollback;
