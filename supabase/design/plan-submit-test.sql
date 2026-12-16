begin;
create temporary table plan_submit_actor(id uuid, d date);
insert into plan_submit_actor values(gen_random_uuid(),acf_private.factory_today());
insert into auth.users(id,email) select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid' from plan_submit_actor;
insert into public.profiles(id,display_name) select id,'plan submit test' from plan_submit_actor;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true) from acf_private.report_system_state;
grant select on plan_submit_actor to authenticated;
set local role authenticated;
do $$
declare f plan_submit_actor; item jsonb; tokens uuid[]; late_token uuid;
begin
 select * into f from plan_submit_actor;
 perform set_config('request.jwt.claim.sub',f.id::text,true);
 item:=jsonb_build_object('period_start',f.d,'period_end',f.d,'content','first');
 perform public.save_new_plan_draft(gen_random_uuid(),item);
 perform public.save_new_plan_draft(gen_random_uuid(),item||'{"content":"second"}');
 select array_agg(change_token) into tokens from public.my_plan_drafts();
 if public.submit_plan_drafts(tokens)<>2 then raise exception 'batch count mismatch';end if;
 if exists(select from public.my_plan_drafts()) then raise exception 'submitted drafts retained';end if;
 perform public.save_new_plan_draft(gen_random_uuid(),item||'{"content":"third"}');
 select array_agg(change_token) into tokens from public.my_plan_drafts();
 perform public.submit_plan_drafts(tokens);
 perform public.save_new_plan_draft(gen_random_uuid(),item||jsonb_build_object('period_start',f.d-1,'period_end',f.d-1));
 perform public.save_new_plan_draft(gen_random_uuid(),item);
 select array_agg(change_token) into tokens from public.my_plan_drafts();
 begin perform public.submit_plan_drafts(tokens);raise exception 'overdue batch accepted';
 exception when raise_exception then if sqlerrm<>'计划已超期，请申请补交或修改' then raise;end if;end;
 if (select count(*) from public.my_plan_drafts())<>2 then raise exception 'failed batch lost drafts';end if;
end $$;
reset role;
do $$
begin
 if (select count(*) from public.plan_versions)<>2 or (select jsonb_array_length(items) from public.plan_versions where revision=2)<>3 then raise exception 'append version mismatch';end if;
 if (select jsonb_array_length(items) from public.plan_versions where revision=1)<>2 then raise exception 'original version changed';end if;
end $$;
 
set local role authenticated;
do $range_test$
declare f plan_submit_actor; a date; b date; tokens uuid[];
begin
 select * into f from plan_submit_actor;
 perform set_config('request.jwt.claim.sub',f.id::text,true);
 a:=make_date(extract(year from f.d)::integer+1,12,30);
 b:=a+4;
 perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',a,'period_end',b,'content','cross year one'));
 perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',a,'period_end',b,'content','cross year two'));
 perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',a+1,'period_end',b+1,'content','overlapping range'));
 select array_agg(change_token) into tokens from public.my_plan_drafts() where period_start>=a;
 if public.submit_plan_drafts(tokens)<>3 then raise exception 'range submission count mismatch';end if;
 if (select count(*) from public.my_plan_versions(a+2,a+2))<>2 then raise exception 'overlap query mismatch';end if;
 if (select jsonb_array_length(items) from public.my_plan_versions(a,a) where period_start=a and period_end=b)<>2 then raise exception 'same range grouping mismatch';end if;
 if (select count(*) from public.my_plan_versions(b+1,b+1))<>1 then raise exception 'inclusive end query mismatch';end if;
 if exists(select 1 from public.my_plan_versions(b+2,b+2)) then raise exception 'nonoverlap query mismatch';end if;
end $range_test$;
reset role;

set local role authenticated;
do $deadline_range$
declare f plan_submit_actor; t uuid; tokens uuid[];
begin
 select * into f from plan_submit_actor;
 perform set_config('request.jwt.claim.sub',f.id::text,true);
 begin
  perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',f.d,'period_end',f.d-1,'content','invalid range'));
  raise exception 'reversed range accepted';
 exception when check_violation then null;
 end;
 begin
  perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',f.d,'content','missing end'));
  raise exception 'missing end accepted';
 exception when not_null_violation then null;
 end;
 perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',f.d-4,'period_end',f.d,'content','ends today'));
 select array_agg(change_token) into tokens from public.my_plan_drafts() where period_start=f.d-4 and period_end=f.d;
 if public.submit_plan_drafts(tokens)<>1 then raise exception 'end day submission failed';end if;
 perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',f.d-5,'period_end',f.d-1,'content','ended yesterday'));
 select change_token into strict t from public.my_plan_drafts() where period_start=f.d-5 and period_end=f.d-1;
 begin perform public.submit_plan_drafts(array[t]);raise exception 'overdue range accepted';
 exception when raise_exception then if sqlerrm<>'计划已超期，请申请补交或修改' then raise;end if;end;
 perform public.request_plan_drafts(array[t],0,'late multi-day plan');
 if not exists(select 1 from public.my_plan_requests('pending') where period_start=f.d-5 and period_end=f.d-1) then raise exception 'late range request missing';end if;
end $deadline_range$;
reset role;

set local role authenticated;
do $long_range_test$
declare f plan_submit_actor; a date; b date; tokens uuid[]; rev integer; req uuid;
begin
 select * into f from plan_submit_actor;
 perform set_config('request.jwt.claim.sub',f.id::text,true);
 a:=f.d-800;b:=f.d-2;
 -- A new overdue long-range draft must be discoverable without a long query window.
 perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',a,'period_end',b,'content','long overdue plan'));
 select array_agg(change_token) into tokens from public.my_plan_drafts() where period_start=a and period_end=b;
 select coalesce(max(revision),0) into rev from public.my_plan_versions(a,a) where period_start=a and period_end=b;
 if rev<>0 then raise exception 'unexpected long-range base revision';end if;
 req:=public.request_plan_drafts(tokens,rev,'long range late submission');
 if not exists(select 1 from public.my_plan_requests('pending') where id=req and period_start=a and period_end=b and base_revision=0) then raise exception 'long-range request missing';end if;
 a:=f.d-400;b:=f.d+10;
 perform public.save_new_plan_draft(gen_random_uuid(),jsonb_build_object('period_start',a,'period_end',b,'content','long active plan'));
 select array_agg(change_token) into tokens from public.my_plan_drafts() where period_start=a and period_end=b;
 if public.submit_plan_drafts(tokens)<>1 then raise exception 'long-range normal submission failed';end if;
 if not exists(select 1 from public.my_plan_versions(a,a) where period_start=a and period_end=b and revision=1) then raise exception 'long-range exact revision missing';end if;
 if not exists(select 1 from public.my_plan_versions(f.d,f.d) where period_start=a and period_end=b) then raise exception 'long-range intersection missing';end if;
 begin
  perform public.my_plan_versions(a,b);
  raise exception 'unbounded query accepted';
 exception when raise_exception then if sqlerrm<>'查询日期范围无效' then raise;end if;end;
end $long_range_test$;
reset role;
rollback;
