-- Final-schema regression: the applicant can hide a processed work
-- application without deleting it or affecting approval history.
begin;
create temporary table fixture(employee uuid, outsider uuid, disabled uuid, leader uuid, generation uuid);
insert into fixture select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),generation from acf_private.report_system_state;
insert into auth.users(id,email)
select u.id,encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid'
from (select unnest(array[employee,outsider,disabled,leader]) as id from fixture) u;
insert into public.profiles(id,display_name,active,is_leader)
select employee,'Applicant',true,false from fixture union all
select outsider,'Other employee',true,false from fixture union all
select disabled,'Disabled employee',false,false from fixture union all
select leader,'Reviewer',true,true from fixture;
create temporary table applications(id uuid,status text,employee uuid);
with inserted as (
  insert into public.report_requests(user_id,work_date,base_revision,items,status,reviewed_by,reviewed_at)
  select employee,acf_private.factory_today()-1,0,'[{"shift":"日班","job":"test","hours":1,"status":"完成","area":"","line":"","note":""}]'::jsonb,s,leader,now()
  from fixture cross join unnest(array['approved','returned','cancelled','pending']) s
  union all
  select disabled,acf_private.factory_today()-1,0,'[{"shift":"日班","job":"test","hours":1,"status":"完成","area":"","line":"","note":""}]'::jsonb,'returned',leader,now() from fixture
  returning id,status,user_id
) insert into applications select * from inserted;
-- Simulate a previously read result and a prior successful dismissal.
update public.report_requests q set result_read_at=now()-interval '1 day'
where q.id in (select a.id from applications a join fixture f on a.employee=f.employee where a.status in ('returned','cancelled'));
update public.report_requests q set applicant_hidden_at=now()-interval '1 day'
where q.id in (select a.id from applications a join fixture f on a.employee=f.employee where a.status='cancelled');
grant select on fixture,applications to authenticated;

do $test$
declare role_name text; privilege_name text;
begin
  if not has_function_privilege('authenticated','public.hide_report_request(uuid)','execute')
     or has_function_privilege('anon','public.hide_report_request(uuid)','execute')
     or has_function_privilege('service_role','public.hide_report_request(uuid)','execute') then
    raise exception 'applicant dismissal RPC grant mismatch';
  end if;
  if not has_table_privilege('authenticated','public.report_task_history','select')
     or has_table_privilege('anon','public.report_task_history','select') then
    raise exception 'task history read grant mismatch';
  end if;
  foreach role_name in array array['anon','authenticated'] loop
    foreach privilege_name in array array['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'] loop
      if has_table_privilege(role_name,'public.report_task_history',privilege_name) then
        raise exception 'task history unexpected grant: % %',role_name,privilege_name;
      end if;
    end loop;
    foreach privilege_name in array array['USAGE','SELECT','UPDATE'] loop
      if has_sequence_privilege(role_name,'public.report_management_logs_id_seq',privilege_name) then
        raise exception 'management log sequence exposed: % %',role_name,privilege_name;
      end if;
    end loop;
  end loop;
end $test$;

set local role authenticated;
do $test$
declare f fixture; req uuid; prior_hidden timestamptz; prior_read timestamptz;
 old_hidden timestamptz; old_read timestamptz;
begin
  select * into strict f from fixture;
  perform set_config('request.headers',jsonb_build_object('x-report-generation',f.generation)::text,true);
  perform set_config('request.jwt.claim.sub',f.employee::text,true);
  select id into strict req from applications where employee=f.employee and status='approved';
  -- Old generation must fail before changing any row.
  perform set_config('request.headers',jsonb_build_object('x-report-generation',gen_random_uuid())::text,true);
  begin
    perform public.hide_report_request(req); raise exception 'stale generation accepted';
  exception when raise_exception then
    if sqlerrm<>'报表系统已重置或页面版本已更新，请重新打开页面' then raise; end if;
  end;
  perform set_config('request.headers',jsonb_build_object('x-report-generation',f.generation)::text,true);
  if exists(select 1 from public.report_requests where id=req and applicant_hidden_at is not null) then
    raise exception 'stale generation changed result';
  end if;

  perform set_config('request.jwt.claim.sub',f.outsider::text,true);
  begin
    perform public.hide_report_request(req); raise exception 'other employee accepted';
  exception when raise_exception then
    if sqlerrm<>'没有可清除的审批结果' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub',f.disabled::text,true);
  begin
    perform public.hide_report_request((select id from applications where employee=f.disabled));
    raise exception 'disabled account accepted';
  exception when raise_exception then
    if sqlerrm<>'没有操作权限' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub',f.employee::text,true);
  begin
    perform public.hide_report_request((select id from applications where employee=f.employee and status='pending'));
    raise exception 'pending application accepted';
  exception when raise_exception then
    if sqlerrm<>'没有可清除的审批结果' then raise; end if;
  end;

  -- The existing UI supports all three terminal statuses. Repeated dismissal
  -- preserves both timestamps and does not remove the underlying request.
  for req in select id from applications where employee=f.employee and status<>'pending' loop
    select applicant_hidden_at,result_read_at into strict old_hidden,old_read
      from public.report_requests where id=req;
    perform public.hide_report_request(req);
    select applicant_hidden_at,result_read_at into strict prior_hidden,prior_read
      from public.report_requests where id=req;
    if prior_hidden is null or prior_read is null then raise exception 'missing dismissal timestamps'; end if;
    if (old_hidden is not null and old_hidden<>prior_hidden) or (old_read is not null and old_read<>prior_read) then
      raise exception 'existing dismissal/read timestamp overwritten';
    end if;
    perform public.hide_report_request(req);
    if not exists(select 1 from public.report_requests where id=req
      and applicant_hidden_at=prior_hidden and result_read_at=prior_read) then
      raise exception 'repeated dismissal changed timestamps';
    end if;
  end loop;
  if (select count(*) from public.report_requests where user_id=f.employee and applicant_hidden_at is null)<>1 then
    raise exception 'applicant list filter mismatch';
  end if;
  perform set_config('request.jwt.claim.sub',f.leader::text,true);
  if (select count(*) from public.reviewed_report_requests(200,0) where id in
      (select id from applications where employee=f.employee and status in ('approved','returned')))<>2 then
    raise exception 'applicant dismissal removed reviewer history';
  end if;
end $test$;
reset role;
do $test$
begin
  if (select count(*) from public.report_requests where id in (select id from applications))<>5
    or exists(select 1 from public.report_requests q join applications a on a.id=q.id where q.status<>a.status)
    or exists(select 1 from public.report_requests q join applications a on a.id=q.id
      join fixture f on a.employee=f.disabled where q.applicant_hidden_at is not null) then
    raise exception 'dismissal modified request identity or status';
  end if;
end $test$;
rollback;
