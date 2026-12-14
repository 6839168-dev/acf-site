begin;
-- Supply a distinct internal mailbox for each synthetic Auth user in this transaction.
alter table auth.users alter column email set default (encode(sha256(gen_random_uuid()::text::bytea),'hex') || '@login.acf.invalid');
create temporary table retirement_test(boss uuid,employee uuid,replacement uuid,d date);
insert into retirement_test select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),acf_private.factory_today();
grant select on retirement_test to authenticated;
do $$
declare f retirement_test; sample jsonb='[{"shift":"日班","area":"","line":"","job":"维护","hours":2,"status":"完成","note":""}]';
begin
 select * into f from retirement_test;
 insert into auth.users(id,email) values(f.boss,encode(sha256(f.boss::text::bytea),'hex')||'@login.acf.invalid'),(f.employee,encode(sha256(f.employee::text::bytea),'hex')||'@login.acf.invalid');
 insert into public.profiles(id,display_name,is_leader,can_retire_accounts,can_view_team_reports,can_export_reports)
 values(f.boss,'测试领导',true,true,true,true),(f.employee,'同名员工',false,false,false,false);
 insert into public.team_members values(f.boss,f.employee);
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 perform set_config('request.headers',jsonb_build_object('x-report-generation',public.report_generation())::text,true);
 insert into public.work_drafts(user_id,work_date,shift,job,hours,status) values(f.employee,f.d,'日班','私有',1,'完成');
 insert into public.report_versions(user_id,work_date,revision,items,recorded_by,effective_submitted_at) values(f.employee,f.d,1,sample,f.employee,now());
 insert into public.report_requests(user_id,work_date,base_revision,items) values(f.employee,f.d,1,sample);
 insert into public.report_tasks(user_id,work_date,requested_by,task_type) values(f.employee,f.d,f.boss,'revision');
end $$;
set local role authenticated;
do $$
declare f retirement_test; original_report jsonb;
begin
 select * into f from retirement_test;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 begin perform public.retire_employee_account(f.boss,'删除账号');raise exception 'unprivileged deletion';
 exception when raise_exception then if sqlerrm<>'无权删除该账号或账号已删除' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.boss::text,true);
 select to_jsonb(r) into strict original_report from public.exportable_work_reports() r where user_id=f.employee and work_date=f.d;
 perform public.retire_employee_account(f.employee,'删除账号');
 if (select to_jsonb(r) from public.exportable_work_reports() r where user_id=f.employee and work_date=f.d) is distinct from original_report then raise exception 'export or hours changed';end if;
 if exists(select from public.work_drafts where user_id=f.employee) then raise exception 'draft visible to leader';end if;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 if exists(select from public.work_reports) or exists(select from public.work_drafts) or exists(select from public.report_requests) or exists(select from public.report_tasks) or public.report_generation() is not null then raise exception 'retired session access';end if;
end $$;
reset role;
do $$
declare f retirement_test;
begin
 select * into f from retirement_test;
 if exists(select from auth.users where id=f.employee) or not exists(select from public.profiles where id=f.employee and not active and retired_at is not null and display_name='同名员工') or not exists(select from public.work_drafts where user_id=f.employee) or not exists(select from public.report_requests where user_id=f.employee) or not exists(select from public.report_tasks where user_id=f.employee) then raise exception 'identity or retention mismatch';end if;
 insert into auth.users(id,email) values(f.replacement,encode(sha256(f.employee::text::bytea),'hex')||'@login.acf.invalid');
 insert into public.profiles(id,display_name) values(f.replacement,'同名员工');
 if exists(select from public.work_reports where user_id=f.replacement) then raise exception 'old reports transferred';end if;
end $$;
rollback;
