begin;
-- Supply a distinct internal mailbox for each synthetic Auth user in this transaction.
alter table auth.users alter column email set default (encode(sha256(gen_random_uuid()::text::bytea),'hex') || '@login.acf.invalid');
create temporary table staff(leader uuid,worker uuid);
insert into staff values(gen_random_uuid(),gen_random_uuid());
insert into auth.users(id) select leader from staff union all select worker from staff;
insert into public.profiles(id,display_name,is_leader,can_set_deadline)
 select leader,'领导',true,true from staff union all select worker,'员工',false,false from staff;
insert into public.team_members select leader,worker from staff;
grant select on staff to authenticated;
set local role authenticated;
do $$
declare f staff; config public.system_settings;
begin
 select * into f from staff;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.set_report_delegation(f.worker,f.worker,'can_set_deadline',true);
 perform set_config('request.jwt.claim.sub',f.worker::text,true);
 config=public.set_factory_deadline(5);
 if config.submission_deadline_days<>5 then raise exception 'deadline mismatch'; end if;
 begin
  perform public.save_catalog_choices('areas',config.areas,config.inactive_areas,config.areas,config.inactive_areas);
  raise exception 'unexpected catalog access';
 exception when raise_exception then if sqlerrm<>'无权保存或选项无效' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform public.set_report_delegation(f.worker,f.worker,'can_set_deadline',false);
 perform set_config('request.jwt.claim.sub',f.worker::text,true);
 begin perform public.set_factory_deadline(3);raise exception 'unexpected deadline access';
 exception when raise_exception then if sqlerrm<>'无权设置提交期限' then raise;end if;end;
end $$;
rollback;
