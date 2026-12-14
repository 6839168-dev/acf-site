begin;
-- Supply a distinct internal mailbox for each synthetic Auth user in this transaction.
alter table auth.users alter column email set default (encode(sha256(gen_random_uuid()::text::bytea),'hex') || '@login.acf.invalid');
do $$
declare employee uuid=gen_random_uuid(); receipt uuid=gen_random_uuid(); token uuid;
 item jsonb=jsonb_build_object('work_date',acf_private.factory_today(),'shift','日班','job','检修','hours',1.5,'status','完成','note','','area','','line','');
begin
 insert into auth.users(id) values(employee);
 insert into public.profiles(id,display_name) values(employee,'测试员工');
 perform set_config('request.jwt.claim.sub',employee::text,true);
 perform set_config('request.headers',jsonb_build_object('x-report-generation',public.report_generation())::text,true);
 perform public.save_new_work_draft(receipt,item);
 perform public.save_new_work_draft(receipt,item);
 select change_token into strict token from public.work_drafts where user_id=employee;
 begin perform public.save_new_work_draft(receipt,item||'{"hours":2}');raise exception 'changed payload accepted';
 exception when raise_exception then if sqlerrm<>'保存内容已变化，请核对已有草稿' then raise;end if;end;
 perform public.submit_work_reports(array[token]);
 perform public.save_new_work_draft(receipt,item);
 if exists(select from public.work_drafts where user_id=employee) or
 (select sum((i->>'hours')::numeric) from public.work_reports r cross join lateral jsonb_array_elements(r.items)i where r.user_id=employee) is distinct from 1.5 then raise exception 'retry duplicated work';end if;
 perform public.save_new_work_draft(gen_random_uuid(),item);
 if (select count(*) from public.work_drafts where user_id=employee)<>1 then raise exception 'intentional second item blocked';end if;
end $$;
rollback;
