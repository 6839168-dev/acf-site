begin;
-- Supply a distinct internal mailbox for each synthetic Auth user in this transaction.
alter table auth.users alter column email set default (encode(sha256(gen_random_uuid()::text::bytea),'hex') || '@login.acf.invalid');
do $$
declare boss uuid=gen_random_uuid(); a uuid=gen_random_uuid(); b uuid=gen_random_uuid(); outsider uuid=gen_random_uuid(); d date=acf_private.factory_today();
begin
 insert into auth.users(id) values(boss),(a),(b),(outsider);
 insert into public.profiles(id,display_name,is_leader,can_assign_tasks)
 select id,'测试',id=boss,id=boss from unnest(array[boss,a,b,outsider]) id;
 insert into public.team_members values(boss,a),(boss,b);
 perform set_config('request.jwt.claim.sub',boss::text,true);
 perform set_config('request.headers',jsonb_build_object('x-report-generation',public.report_generation())::text,true);
 if (select count(*) from public.task_recipients())<>2 then raise exception 'wrong recipients';end if;
 begin perform public.assign_team_tasks(array[a,outsider],array[d],'');
 raise exception 'unexpected success';exception when raise_exception then if sqlerrm<>'无法发送该任务' then raise;end if;end;
 if exists(select from public.report_tasks) then raise exception 'partial batch';end if;
 perform public.assign_team_tasks(array[a,b],array[d,d-1],'核对');
 perform public.assign_team_tasks(array[b,a,a],array[d,d-1],'核对');
 if (select count(*) from public.report_tasks)<>4 then raise exception 'wrong task count';end if;
end $$;
rollback;
