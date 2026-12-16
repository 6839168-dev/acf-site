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
rollback;
