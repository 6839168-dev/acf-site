begin;
-- Supply a distinct internal mailbox for each synthetic Auth user in this transaction.
alter table auth.users alter column email set default (encode(sha256(gen_random_uuid()::text::bytea),'hex') || '@login.acf.invalid');
create temporary table staff(admin uuid,leader uuid,worker uuid,subject uuid);
insert into staff select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid();
insert into auth.users(id) select unnest(array[admin,leader,worker,subject]) from staff;
insert into public.profiles(id,display_name,is_admin,is_leader,can_rename_employees)
 select id,'验收',id=admin,id=leader,id=leader from staff cross join lateral unnest(array[admin,leader,worker,subject]) id;
insert into public.team_members select leader,worker from staff union all select leader,subject from staff;
grant select on staff to authenticated;
set local role authenticated;
do $$
declare f staff;
begin
 select * into f from staff;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.set_report_delegation(f.worker,f.subject,'can_rename_employees',true);
 perform set_config('request.jwt.claim.sub',f.worker::text,true);
 if not exists(select from public.employee_admin_targets() where employee_id=f.subject and rename_name and not rename_account and not reset_password)
 then raise exception 'unexpected target rights';end if;
 perform public.rename_managed_employee(f.subject,'已改名');
 begin perform public.rename_managed_employee(f.worker,'本人改名');raise exception 'self edit accepted';
 exception when raise_exception then if sqlerrm='self edit accepted' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.set_report_delegation(f.worker,f.subject,'can_rename_employees',false);
 perform set_config('request.jwt.claim.sub',f.worker::text,true);
 if exists(select from public.employee_admin_targets() where employee_id=f.subject) then raise exception 'revocation failed';end if;
 perform set_config('request.jwt.claim.sub',f.admin::text,true);
 update public.system_settings set inactive_areas=array_append(inactive_areas,'临时验收工序') where id=1;
 perform public.remove_inactive_catalog_value('areas','临时验收工序');
 if exists(select from public.system_settings where '临时验收工序'=any(inactive_areas)) then raise exception 'inactive catalog removal failed';end if;
end $$;
rollback;
