begin;
create temporary table plan_review_actors(employee uuid,leader uuid,outsider uuid,d date);
insert into plan_review_actors values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),acf_private.factory_today()-1);
insert into auth.users(id,email) select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid' from (select employee id from plan_review_actors union all select leader from plan_review_actors union all select outsider from plan_review_actors) q;
insert into public.profiles(id,display_name,is_leader) select employee,'plan review employee',false from plan_review_actors union all select leader,'plan review leader',true from plan_review_actors union all select outsider,'plan review outsider',false from plan_review_actors;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true) from acf_private.report_system_state;
grant select on plan_review_actors to authenticated;
set local role authenticated;
do $$
declare f plan_review_actors; req uuid; proposed jsonb:='[{"content":"late plan"}]';
begin
 select * into f from plan_review_actors;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 req:=public.request_plan_change(f.d,f.d,0,proposed);
 begin perform public.request_plan_change(f.d,f.d,0,proposed);raise exception 'duplicate request accepted';
 exception when raise_exception then if sqlerrm<>'已有待审批申请' then raise;end if;end;
 begin perform public.decide_plan_request(req,'approved');raise exception 'self approval accepted';
 exception when raise_exception then if sqlerrm<>'没有审批权限' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 begin perform public.decide_plan_request(req,'approved');raise exception 'outsider approval accepted';
 exception when raise_exception then if sqlerrm<>'没有审批权限' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.decide_plan_request(req,'approved');
 begin perform public.decide_plan_request(req,'approved');raise exception 'duplicate approval accepted';
 exception when raise_exception then if sqlerrm<>'申请已处理' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 req:=public.request_plan_change(f.d,f.d,1,'[{"content":"changed"}]');
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.decide_plan_request(req,'returned','test return');
end $$;
reset role;
do $$
begin
 if (select count(*) from public.plan_versions)<>1 or not exists(select from public.plan_versions where revision=1 and items='[{"content":"late plan"}]'::jsonb) then raise exception 'approval or return version mismatch';end if;
 if (select count(*) from public.plan_requests where status='approved')<>1 or (select count(*) from public.plan_requests where status='returned' and review_note='test return')<>1 then raise exception 'request state mismatch';end if;
end $$;

-- A newer direct submission must not be overwritten by an older pending change.
set local role authenticated;
do $plan_test$
declare f plan_review_actors; req uuid; token uuid; draft uuid; future_day date;
begin
 select * into f from plan_review_actors;
 future_day:=f.d+2;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 draft:=public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',future_day,'period_end',future_day,'content','first'));
 select change_token into strict token from public.my_plan_drafts() where id=draft;
 perform public.submit_plan_drafts(array[token]);
 req:=public.request_plan_change(future_day,future_day,1,'[{"content":"old proposed change"}]');
 draft:=public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',future_day,'period_end',future_day,'content','new submission'));
 select change_token into strict token from public.my_plan_drafts() where id=draft;
 perform public.submit_plan_drafts(array[token]);
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 begin
  perform public.decide_plan_request(req,'approved');
  raise exception 'stale approval accepted';
 exception when raise_exception then
  if sqlerrm<>'计划已变化，请退回申请' then raise;end if;
 end;
 perform public.decide_plan_request(req,'returned','stale version');
end $plan_test$;
reset role;
do $plan_test$
begin
 if not exists(select 1 from public.plan_versions where revision=2 and items='[{"content":"first"},{"content":"new submission"}]'::jsonb) then raise exception 'newer plan lost';end if;
 if exists(select 1 from public.plan_versions where revision>2) then raise exception 'stale approval created version';end if;
 if not exists(select 1 from public.plan_requests where status='returned' and review_note='stale version') then raise exception 'stale request not returned';end if;
end $plan_test$;


-- Overdue draft conversion preserves data on rejection and consumes only successful selections.
set local role authenticated;
do $draft_request_test$
declare f plan_review_actors; draft uuid; token uuid; other_draft uuid; other_token uuid; req uuid; late_day date;
begin
 select * into f from plan_review_actors;
 late_day:=f.d-1;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 draft:=public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',late_day,'period_end',late_day,'content','late draft'));
 select change_token into strict token from public.my_plan_drafts() where id=draft;
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 begin
  perform public.request_plan_drafts(array[token],0);
  raise exception 'foreign draft accepted';
 exception when raise_exception then if sqlerrm<>'草稿已变化，请刷新后重试' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 begin
  perform public.request_plan_drafts(array[token,token],0);
  raise exception 'duplicate token accepted';
 exception when raise_exception then if sqlerrm<>'草稿已变化，请刷新后重试' then raise;end if;end;
 begin
  perform public.request_plan_drafts(array[token],1);
  raise exception 'wrong revision accepted';
 exception when raise_exception then if sqlerrm<>'计划已变化，请刷新后重试' then raise;end if;end;
 if not exists(select 1 from public.my_plan_drafts() where id=draft and change_token=token) then raise exception 'failed conversion lost draft';end if;
 req:=public.request_plan_drafts(array[token],0,'late reason');
 if exists(select 1 from public.my_plan_drafts() where id=draft) then raise exception 'converted draft remains';end if;
 other_draft:=public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',late_day,'period_end',late_day,'content','second draft'));
 select change_token into strict other_token from public.my_plan_drafts() where id=other_draft;
 begin
  perform public.request_plan_drafts(array[other_token],0);
  raise exception 'duplicate pending request accepted';
 exception when raise_exception then if sqlerrm<>'已有待审批申请' then raise;end if;end;
 if not exists(select 1 from public.my_plan_drafts() where id=other_draft and change_token=other_token) then raise exception 'duplicate request lost draft';end if;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.decide_plan_request(req,'returned','draft return');
end $draft_request_test$;
reset role;
do $draft_request_test$
begin
 if not exists(select 1 from public.plan_requests where status='returned' and reason='late reason' and review_note='draft return' and proposed_items='[{"content":"late draft"}]'::jsonb) then raise exception 'returned draft request content lost';end if;
 if exists(select 1 from public.plan_versions v join plan_review_actors f on v.user_id=f.employee where v.period_start=f.d-1) then raise exception 'returned request changed formal plan';end if;
end $draft_request_test$;


-- A normal-period or mixed-period selection must not consume drafts.
set local role authenticated;
do $period_test$
declare f plan_review_actors; a uuid; b uuid; ta uuid; tb uuid;
begin
 select * into f from plan_review_actors;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 a:=public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',f.d+3,'period_end',f.d+3,'content','normal draft'));
 b:=public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',f.d-3,'period_end',f.d-3,'content','older draft'));
 select change_token into strict ta from public.my_plan_drafts() where id=a;
 select change_token into strict tb from public.my_plan_drafts() where id=b;
 begin
  perform public.request_plan_drafts(array[ta],0);
  raise exception 'normal period request accepted';
 exception when raise_exception then if sqlerrm<>'请直接提交计划' then raise;end if;end;
 begin
  perform public.request_plan_drafts(array[ta,tb],0);
  raise exception 'mixed period request accepted';
 exception when raise_exception then if sqlerrm<>'请选择同一周期的草稿' then raise;end if;end;
 if (select count(*) from public.my_plan_drafts() where id in (a,b))<>2 then raise exception 'period rejection lost drafts';end if;
 perform public.submit_plan_drafts(array[ta]);
 if exists(select 1 from public.my_plan_drafts() where id=a) or not exists(select 1 from public.my_plan_drafts() where id=b) then raise exception 'direct submission affected unrelated draft';end if;
end $period_test$;
reset role;


-- Personal and team queries expose only effective versions and respect capabilities.
set local role authenticated;
do $query_test$
declare f plan_review_actors;
begin
 select * into f from plan_review_actors;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 if (select count(*) from public.my_plan_versions(f.d-3,f.d+3))<>3 then raise exception 'personal latest version count mismatch';end if;
 if not exists(select 1 from public.my_plan_versions(f.d+2,f.d+2) where revision=2) then raise exception 'personal latest revision missing';end if;
 begin
  perform public.team_plan_versions(f.d-3,f.d+3);
  raise exception 'employee team access accepted';
 exception when raise_exception then if sqlerrm<>'没有查看权限' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 if exists(select 1 from public.my_plan_versions(f.d-3,f.d+3)) then raise exception 'foreign personal plan exposed';end if;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if (select count(*) from public.team_plan_versions(f.d-3,f.d+3,f.employee))<>3 then raise exception 'team latest version count mismatch';end if;
 if exists(select 1 from public.team_plan_versions(f.d-3,f.d+3,f.outsider)) then raise exception 'team employee filter failed';end if;
 if (select count(*) from public.team_plan_versions(f.d-3,f.d+3,f.employee,1,1))<>1 then raise exception 'team pagination failed';end if;
 if not exists(select 1 from public.team_plan_versions(f.d-3,f.d+3,f.employee,1,1) where period_start=f.d+2 and revision=2) then raise exception 'team pagination ordering failed';end if;
end $query_test$;
reset role;

-- Applicant dismissal cannot change the review history or another user's queue.
set local role authenticated;
do $reminder_test$
declare f plan_review_actors; req uuid; pending_id uuid; before_count bigint;
begin
 select * into f from plan_review_actors;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 select id into strict req from public.my_plan_requests('approved');
 before_count:=public.my_plan_result_count();
 if before_count<>4 then raise exception 'initial result count mismatch';end if;
 pending_id:=public.request_plan_change(f.d,f.d,1,'[{"content":"pending test"}]');
 begin
  perform public.dismiss_plan_result(pending_id);
  raise exception 'pending request dismissed';
 exception when raise_exception then if sqlerrm<>'没有可清除的审批结果' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 if exists(select 1 from public.my_plan_requests()) then raise exception 'foreign request exposed';end if;
 begin
  perform public.dismiss_plan_result(req);
  raise exception 'foreign result dismissed';
 exception when raise_exception then if sqlerrm<>'没有可清除的审批结果' then raise;end if;end;
 begin
  perform public.team_plan_requests();
  raise exception 'unauthorized review queue exposed';
 exception when raise_exception then if sqlerrm<>'没有审批权限' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 perform public.dismiss_plan_result(req);
 perform public.dismiss_plan_result(req);
 if public.my_plan_result_count()<>before_count-1 then raise exception 'dismiss count mismatch';end if;
 if exists(select 1 from public.my_plan_requests() where id=req) then raise exception 'dismissed result visible';end if;
 if not exists(select 1 from public.my_plan_requests('pending') where id=pending_id) then raise exception 'pending request lost';end if;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if not exists(select 1 from public.team_plan_requests('approved',f.employee) where id=req) then raise exception 'dismissal removed reviewer history';end if;
 if not exists(select 1 from public.team_plan_requests('pending',f.employee) where id=pending_id) then raise exception 'pending review missing';end if;
end $reminder_test$;
reset role;


-- Clearing reviewer queues is private to each reviewer and preserves pending work.
update public.profiles set is_leader=true where id=(select outsider from plan_review_actors);
set local role authenticated;
do $review_dismiss_test$
declare f plan_review_actors; req uuid; pending_id uuid;
begin
 select * into f from plan_review_actors;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 select id into strict req from public.team_plan_requests('approved',f.employee);
 select id into strict pending_id from public.team_plan_requests('pending',f.employee);
 begin
  perform public.dismiss_plan_review(pending_id);
  raise exception 'pending review dismissed';
 exception when raise_exception then if sqlerrm<>'没有可清除的审批结果' then raise;end if;end;
 perform public.dismiss_plan_review(req);
 perform public.dismiss_plan_review(req);
 if exists(select 1 from public.team_plan_requests('approved',f.employee) where id=req) then raise exception 'review dismissal not applied';end if;
 if public.dismiss_all_plan_reviews()<>3 then raise exception 'bulk dismissal count mismatch';end if;
 if public.dismiss_all_plan_reviews()<>0 then raise exception 'bulk dismissal not idempotent';end if;
 if not exists(select 1 from public.team_plan_requests('pending',f.employee) where id=pending_id) then raise exception 'bulk dismissal hid pending review';end if;
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 if (select count(*) from public.team_plan_requests(null,f.employee))<>5 then raise exception 'other reviewer queue affected';end if;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 if public.my_plan_result_count()<>3 then raise exception 'review dismissal affected applicant';end if;
 begin
  perform public.dismiss_all_plan_reviews();
  raise exception 'employee bulk dismissal accepted';
 exception when raise_exception then if sqlerrm<>'没有审批权限' then raise;end if;end;
end $review_dismiss_test$;
reset role;
do $review_history_test$
begin
 if (select count(*) from public.plan_requests)<>5 then raise exception 'review history lost';end if;
 if (select count(*) from acf_private.plan_review_dismissals)<>4 then raise exception 'review dismissal records mismatch';end if;
end $review_history_test$;

set local role authenticated;
do $multi_range_review$
declare f plan_review_actors; a date; b date; tokens uuid[]; req uuid;
begin
 select * into f from plan_review_actors;
 a:=f.d+10;b:=a+4;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',a,'period_end',b,'content','original multi-day'));
 select array_agg(change_token) into tokens from public.my_plan_drafts() where period_start=a and period_end=b;
 perform public.submit_plan_drafts(tokens);
 req:=public.request_plan_change(a,b,1,'[{"content":"revised multi-day"}]');
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.decide_plan_request(req,'returned','revise again');
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 if not exists(select 1 from public.my_plan_versions(a,b) where period_start=a and period_end=b and revision=1 and items->0->>'content'='original multi-day') then raise exception 'return changed effective range';end if;
 req:=public.request_plan_change(a,b,1,'[{"content":"approved multi-day"}]');
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.decide_plan_request(req,'approved',null);
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 if not exists(select 1 from public.my_plan_versions(a+2,a+2) where period_start=a and period_end=b and revision=2 and items->0->>'content'='approved multi-day') then raise exception 'approved range revision missing';end if;
end $multi_range_review$;
reset role;

-- Result acknowledgment does not dismiss the request or affect another employee.
set local role authenticated;
do $plan_read_test$
declare f plan_review_actors; req uuid; pending_id uuid; n bigint; stamp timestamptz;
begin
 select * into f from plan_review_actors;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 n:=public.my_plan_result_count();
 if n<2 or (select count(*) from public.my_unread_plan_results())<>n then raise exception 'unread count mismatch';end if;
 select id into strict req from public.my_unread_plan_results() where period_start=f.d+10 and status='approved';
 select id into strict pending_id from public.my_plan_requests('pending');
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 if exists(select 1 from public.my_unread_plan_results()) then raise exception 'foreign unread result exposed';end if;
 begin
  perform public.read_plan_result(req);
  raise exception 'foreign acknowledgment accepted';
 exception when raise_exception then if sqlerrm<>'没有可阅读的审批结果' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 begin
  perform public.read_plan_result(pending_id);
  raise exception 'pending acknowledgment accepted';
 exception when raise_exception then if sqlerrm<>'没有可阅读的审批结果' then raise;end if;end;
 if public.my_plan_result_count()<>n then raise exception 'viewing or failed acknowledgment changed unread count';end if;
 perform public.read_plan_result(req);
 select result_read_at into strict stamp from public.my_plan_requests('approved') where id=req;
 if stamp is null then raise exception 'read timestamp missing';end if;
 perform public.read_plan_result(req);
 if not exists(select 1 from public.my_plan_requests('approved') where id=req and result_read_at=stamp and applicant_hidden_at is null) then raise exception 'acknowledgment changed history';end if;
 if public.my_plan_result_count()<>n-1 or exists(select 1 from public.my_unread_plan_results() where id=req) then raise exception 'read reminder not removed';end if;
 perform public.dismiss_plan_result(req);
 if public.my_plan_result_count()<>n-1 or exists(select 1 from public.my_plan_requests() where id=req) then raise exception 'read result dismissal mismatch';end if;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 if not exists(select 1 from public.team_plan_requests('approved',f.employee) where id=req) then raise exception 'applicant acknowledgment or dismissal affected reviewer';end if;
end $plan_read_test$;
reset role;

update public.profiles set active=false where id=(select employee from plan_review_actors);
set local role authenticated;
do $disabled_query_test$
declare f plan_review_actors;
begin
 select * into f from plan_review_actors;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 begin
  perform public.my_plan_versions(f.d-3,f.d+3);
  raise exception 'disabled personal access accepted';
 exception when raise_exception then if sqlerrm<>'没有查看权限' then raise;end if;end;
end $disabled_query_test$;
reset role;

rollback;
