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
 req:=public.request_plan_change('day',f.d,0,proposed);
 begin perform public.request_plan_change('day',f.d,0,proposed);raise exception 'duplicate request accepted';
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
 req:=public.request_plan_change('day',f.d,1,'[{"content":"changed"}]');
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.decide_plan_request(req,'returned','test return');
end $$;
reset role;
do $$
begin
 if (select count(*) from public.plan_versions)<>1 or not exists(select from public.plan_versions where revision=1 and items='[{"content":"late plan"}]'::jsonb) then raise exception 'approval or return version mismatch';end if;
 if (select count(*) from public.plan_requests where status='approved')<>1 or (select count(*) from public.plan_requests where status='returned' and review_note='test return')<>1 then raise exception 'request state mismatch';end if;
end $$;
rollback;
