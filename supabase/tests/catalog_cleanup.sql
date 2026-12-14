begin;
-- Supply a distinct internal mailbox for each synthetic Auth user in this transaction.
alter table auth.users alter column email set default (encode(sha256(gen_random_uuid()::text::bytea),'hex') || '@login.acf.invalid');
do $$
declare boss uuid=gen_random_uuid(); emp uuid=gen_random_uuid(); d date=acf_private.factory_today(); info jsonb; gen uuid;
 seed_items jsonb='[{"shift":"日班","area":"测试","line":"","job":"清理","hours":1,"status":"完成","note":""},{"shift":"日班","area":"正常","line":"","job":"保留","hours":1,"status":"完成","note":""}]';
begin
 insert into auth.users(id) values(boss),(emp);
 insert into public.profiles(id,display_name,is_leader,can_clean_test_data) values(boss,'领导',true,true),(emp,'员工',false,false);
 insert into public.team_members values(boss,emp);
 select generation into gen from acf_private.report_system_state;
 perform set_config('request.headers',jsonb_build_object('x-report-generation',gen)::text,true);
 insert into public.report_versions values(emp,d,1,seed_items,now(),emp,now()),(emp,d-1,1,seed_items,now(),emp,now());
 insert into public.work_drafts(user_id,work_date,shift,area,job,hours,status) values(emp,d,'日班','测试','草稿',1,'完成');
 perform set_config('request.jwt.claim.sub',emp::text,true);
 begin perform public.preview_catalog_cleanup(emp,d,'area','测试');raise exception 'unauthorized preview';
 exception when raise_exception then if sqlerrm<>'请选择有权管理的员工、日期及资料' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',boss::text,true);
 info=public.preview_catalog_cleanup(emp,d,'area','测试');
 if info->>'live_items'<>'1' or info->>'drafts'<>'1' then raise exception 'bad preview %',info;end if;
 update public.work_drafts set job='改过' where user_id=emp;
 begin perform public.execute_catalog_cleanup(emp,d,'area','测试',info->>'fingerprint','确认清理');raise exception 'stale preview accepted';
 exception when raise_exception then if sqlerrm<>'清理范围已变化或为空，请重新预览' then raise;end if;end;
 info=public.preview_catalog_cleanup(emp,d,'area','测试');
 perform public.execute_catalog_cleanup(emp,d,'area','测试',info->>'fingerprint','确认清理');
 if exists(select from public.work_drafts where user_id=emp) or exists(select from public.report_versions where user_id=emp and work_date=d and items @> '[{"area":"测试"}]') or not exists(select from public.work_reports where user_id=emp and work_date=d and items->0->>'job'='保留' and revision=2) or not exists(select from public.work_reports where work_date=d-1 and jsonb_array_length(items)=2) then raise exception 'cleanup affected wrong items';end if;
 if not exists(select from public.report_management_logs where operation='catalog_cleanup' and user_id=emp) then raise exception 'missing audit';end if;
end $$;
rollback;
