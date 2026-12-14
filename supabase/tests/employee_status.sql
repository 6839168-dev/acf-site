begin;
-- Supply a distinct internal mailbox for each synthetic Auth user in this transaction.
alter table auth.users alter column email set default (encode(sha256(gen_random_uuid()::text::bytea),'hex') || '@login.acf.invalid');
do $$
declare boss uuid=gen_random_uuid(); worker uuid=gen_random_uuid(); subject uuid=gen_random_uuid();
begin
 insert into auth.users(id) values(boss),(worker),(subject);
 insert into public.profiles(id,display_name,is_leader,can_set_employee_status) values(boss,'领导',true,true),(worker,'受托人',false,false),(subject,'员工',false,false);
 insert into public.team_members values(boss,worker),(boss,subject);
 perform set_config('request.jwt.claim.sub',boss::text,true);
 perform public.set_report_delegation(worker,subject,'can_set_employee_status',true);
 perform set_config('request.jwt.claim.sub',worker::text,true);
 perform public.set_managed_employee_status(subject,true,false);
 if not exists(select from public.employee_status_targets() where employee_id=subject and not active) then raise exception 'status mismatch';end if;
 perform public.set_managed_employee_status(subject,false,true);
 begin perform public.set_managed_employee_status(boss,true,false);raise exception 'leader status changed';
 exception when raise_exception then if sqlerrm<>'无权修改该员工的状态' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',boss::text,true);
 perform public.set_report_delegation(worker,subject,'can_set_employee_status',false);
 perform set_config('request.jwt.claim.sub',worker::text,true);
 if exists(select from public.employee_status_targets()) then raise exception 'scope survived revocation';end if;
end $$;
rollback;
