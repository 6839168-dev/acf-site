-- Run inside a transaction and roll back. Fixtures never touch existing employees.
begin;
create temporary table fixture(employee uuid,leader uuid,outsider uuid,admin_id uuid, d date);
insert into fixture select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),acf_private.factory_today();
insert into auth.users(id,email) select fixture_users.id,encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid' from (select unnest(array[employee,leader,outsider,admin_id]) from fixture) as fixture_users(id);
insert into public.profiles(id,display_name,is_leader,is_admin)
 select employee,'Workflow test employee',false,false from fixture union all
 select leader,'Workflow test leader',true,false from fixture union all
 select outsider,'Workflow test outsider',false,false from fixture union all
 select admin_id,'Workflow test admin',false,true from fixture;
grant select on fixture to authenticated;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true) from acf_private.report_system_state;
-- Seed drafts while the day is eligible, then shorten the deadline in this
-- transaction to exercise the same path as a draft aging out overnight.
update public.system_settings set submission_deadline_days=5 where id=1;
insert into public.work_drafts(user_id,work_date,shift,job,hours,status)
select employee,d-3,'日班','test',1,'完成' from fixture;
insert into public.work_drafts(user_id,work_date,shift,job,hours,status)
select employee,d-3,'夜班','append overdue',0.5,'未完成' from fixture;
update public.system_settings set submission_deadline_days=3 where id=1;
set local role authenticated;
do $test$
declare f fixture; tokens uuid[]; req uuid; snapshot jsonb; late jsonb; review_snapshot jsonb;
begin
 select * into strict f from fixture;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 insert into public.work_drafts(work_date,shift,job,hours,status)
 select f.d-offset_days,'日班','test',1,'完成' from unnest(array[0,0,2]) offset_days;
 update public.work_drafts set note='edited' where work_date=f.d-3;
 begin
  insert into public.work_drafts(work_date,shift,job,hours,status) values(f.d+1,'日班','test',1,'完成');
  raise exception 'future date accepted';
 exception when insufficient_privilege then null; end;
 select array_agg(change_token) into tokens from public.work_drafts where work_date between f.d-2 and f.d;
 perform public.submit_work_reports(tokens);
 begin perform public.submit_work_reports(tokens);raise exception 'duplicate accepted';
 exception when raise_exception then if sqlerrm<>'草稿已变动，请刷新后重试' then raise;end if;end;
 if (select count(*) from public.work_reports where user_id=f.employee)<>2 then raise exception 'batch mismatch';end if;
 select array_agg(change_token) into tokens from public.work_drafts where job='test';
 begin perform public.submit_work_reports(tokens);raise exception 'late draft accepted';
 exception when raise_exception then if sqlerrm<>'日期已超出提交期限' then raise;end if;end;
 select items into snapshot from public.work_reports where work_date=f.d;
 select jsonb_build_array((snapshot->0)-'item_id') into late;
 req=public.request_report_change(f.d-3,0,late,'',tokens);
 begin perform public.request_report_change(f.d-3,0,late,'','{}');raise exception 'duplicate application accepted';
 exception when unique_violation then null;end;
 perform public.decide_report_request(req,'cancelled');
 req=public.request_report_change(f.d-3,0,late,null,'{}');
 insert into public.work_drafts(work_date,shift,job,hours,status) values(f.d,'夜班','private',2,'完成');
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 if exists(select from public.work_drafts) or exists(select from public.report_requests where id=req) or exists(select from public.work_reports where user_id=f.employee) then raise exception 'outsider read';end if;
 begin perform public.decide_report_request(req,'approved');raise exception 'outsider approved';
 exception when raise_exception then if sqlerrm<>'无权处理申请' then raise;end if;end;
 if exists(select from public.exportable_work_reports() where user_id=f.employee) then raise exception 'unauthorized team export';end if;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 if not exists(select from public.exportable_work_reports() where user_id=f.employee) then raise exception 'admin export missing';end if;
 perform public.set_operation_grant(f.outsider,'can_view_team_reports',true);
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 if not exists(select from public.work_reports where user_id=f.employee) then raise exception 'delegated team view missing';end if;
 if exists(select from public.exportable_work_reports() where user_id=f.employee) then raise exception 'view grant leaked export';end if;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform public.set_operation_grant(f.outsider,'can_export_reports',true);
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 if not exists(select from public.exportable_work_reports() where user_id=f.employee) then raise exception 'delegated export missing';end if;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform public.set_operation_grant(f.outsider,'can_export_reports',false);
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 if exists(select from public.exportable_work_reports() where user_id=f.employee) then raise exception 'revoked export retained';end if;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 if exists(select from public.work_drafts) then raise exception 'admin draft read';end if;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if exists(select from public.work_drafts) then raise exception 'leader draft read';end if;
 if not exists(select from public.exportable_work_reports() where user_id=f.employee) then raise exception 'leader export missing';end if;
 perform public.assign_report_tasks(f.employee,array[f.d,f.d-3],null);
 perform public.decide_report_request(req,'returned',null);
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 req=public.request_report_change(f.d-3,0,(select jsonb_agg(value-'item_id') from public.report_requests r cross join lateral jsonb_array_elements(r.items) where r.id=req),null,'{}');
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.decide_report_request(req,'approved');
 begin perform public.decide_report_request(req,'approved');raise exception 'duplicate approval accepted';
 exception when raise_exception then if sqlerrm<>'申请已处理' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 req=public.request_report_change(f.d,1,snapshot,null,'{}');
 perform public.submit_work_reports(array(select change_token from public.work_drafts where work_date=f.d));
 if (select jsonb_array_length(items) from public.work_reports where work_date=f.d)<>3 then raise exception 'append failed';end if;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 begin perform public.decide_report_request(req,'approved');raise exception 'stale approved';
 exception when raise_exception then if sqlerrm<>'申请已处理' then raise;end if;end;
 if not exists(select from public.report_requests where id=req and status='cancelled' and cancellation_reason is not null) then
   raise exception 'missing conflict notice'; end if;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 req=public.request_report_change(f.d,2,snapshot,null,'{}');
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.decide_report_request(req,'approved');
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 if (select count(*) from public.report_versions where user_id=f.employee and work_date=f.d)<>3 then raise exception 'history mismatch';end if;
 -- An overdue draft for an existing date must append to the proposed report.
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 select items into snapshot from public.work_reports where work_date=f.d-3;
 select array_agg(change_token) into tokens from public.work_drafts where work_date=f.d-3;
 req=public.request_report_change(f.d-3,1,snapshot||jsonb_build_array(jsonb_build_object(
   'shift','夜班','job','append overdue','hours',0.5,'status','未完成','area','','line','','note','')),null,tokens);
 if (select items from public.work_reports where work_date=f.d-3)<>snapshot then raise exception 'pending changed effective report';end if;
 begin perform public.decide_report_request(req,'approved');raise exception 'self approval accepted';
 exception when raise_exception then if sqlerrm<>'无权处理申请' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.decide_report_request(req,'approved');
 if (select jsonb_array_length(items) from public.work_reports where work_date=f.d-3)<>2 then raise exception 'overdue append mismatch';end if;
 if exists(select from public.report_tasks where user_id=f.employee and completed_at is null) then raise exception 'task left open';end if;
 -- Review dismissal must be independent of applicant visibility and other reviewers.
 if not exists(select from public.reviewed_report_requests(200,0) where id=req) then raise exception 'review history missing';end if;
 select to_jsonb(q) into strict review_snapshot from public.report_requests q where id=req;
 perform public.dismiss_report_review(req);
 perform public.dismiss_report_review(req);
 if exists(select from public.reviewed_report_requests(200,0) where id=req) then raise exception 'dismissed history visible';end if;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 if not exists(select from public.reviewed_report_requests(200,0) where id=req) then raise exception 'dismissal leaked to other reviewer';end if;
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 begin perform public.reviewed_report_requests();raise exception 'unauthorized history accepted';
 exception when raise_exception then if sqlerrm<>'没有审批权限' then raise;end if;end;
 begin perform public.dismiss_report_review(req);raise exception 'unauthorized dismissal accepted';
 exception when raise_exception then if sqlerrm<>'没有审批权限' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.dismiss_all_report_reviews();
 if exists(select from public.reviewed_report_requests()) then raise exception 'clear all incomplete';end if;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 if (select to_jsonb(q) from public.report_requests q where id=req) is distinct from review_snapshot then raise exception 'review dismissal altered applicant result';end if;
 if (select jsonb_array_length(items) from public.work_reports where work_date=f.d-3)<>2 then raise exception 'review dismissal altered report';end if;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);

 begin update public.report_versions set items=snapshot where user_id=f.employee;raise exception 'direct write accepted';
 exception when insufficient_privilege then null;end;
end $test$;
rollback;
