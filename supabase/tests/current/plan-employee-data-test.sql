-- Disposable isolated regression: exercise nonempty plan data and preserve other actors' records.
begin;
do $test$
declare owner uuid:=gen_random_uuid(); target uuid:=gen_random_uuid(); other_id uuid:=gen_random_uuid();
 d date:=acf_private.factory_today(); q uuid; other_q uuid; preview jsonb; backup jsonb; k text;
 account text:='plan-purge-'||target::text;
begin
 insert into auth.users(id,email,raw_app_meta_data)
 select x.id,encode(sha256(x.id::text::bytea),'hex')||'@login.acf.invalid',
 jsonb_build_object('acf_account',x.account,'acf_auth_address',encode(sha256(x.id::text::bytea),'hex')||'@login.acf.invalid')
 from (values(owner,'plan-owner-'||owner::text),(target,account),(other_id,'plan-other-'||other_id::text)) x(id,account);
 insert into public.profiles(id,display_name,is_admin) values(owner,'Plan purge owner',true),(target,'Plan purge target',false),(other_id,'Other employee',false);
 insert into acf_private.system_owner(user_id) values(owner);
 perform set_config('request.jwt.claim.sub',owner::text,true);
 -- Match the generation header sent by the real application; keep the guard enabled.
 perform set_config('request.headers',jsonb_build_object('x-report-generation',public.report_generation())::text,true);
 insert into public.plan_drafts(user_id,period_start,period_end,content) values(target,d,d,'target draft'),(other_id,d,d,'other draft');
 insert into public.plan_versions(user_id,period_start,period_end,revision,items,recorded_by)
 values(target,d,d,1,'[{"content":"target plan"}]',target),(other_id,d,d,1,'[{"content":"other plan"}]',target);
 insert into public.plan_requests(user_id,period_start,period_end,base_revision,original_items,proposed_items,status,reviewed_by,reviewed_at)
 values(target,d,d,1,'[{"content":"target plan"}]','[{"content":"target proposal"}]','returned',owner,now()) returning id into q;
 insert into public.plan_requests(user_id,period_start,period_end,base_revision,original_items,proposed_items,status,reviewed_by,reviewed_at)
 values(other_id,d,d,1,'[{"content":"other plan"}]','[{"content":"other proposal"}]','returned',target,now()) returning id into other_q;
 insert into acf_private.plan_tasks(user_id,requested_by,period_start,period_end,task_type,reason)
 values(target,owner,d,d,'revision','target reminder'),(other_id,target,d,d,'revision','other reminder');
 insert into acf_private.plan_review_dismissals(reviewer_id,request_id) values(target,other_q),(owner,q);
 backup:=public.employee_removal_backup(target);
 preview:=backup->'preview';
 if backup->>'format'<>'openaa-employee-backup-v2' then raise exception 'backup version missing';end if;
 foreach k in array array['plan_drafts','plan_versions','plan_requests','plan_tasks','plan_review_dismissals'] loop
  if (preview->>k)::integer is distinct from 1 or jsonb_array_length(backup->k) is distinct from 1 then
   raise exception 'plan section missing: %',k;
  end if;
 end loop;
 if backup ? 'auth' then raise exception 'auth data exposed';end if;
 update public.plan_drafts set content='changed after backup' where user_id=target;
 begin
  perform public.permanently_remove_employee(target,preview,account);
  raise exception 'stale plan preview accepted';
 exception when raise_exception then
  if sqlerrm<>'员工数据已变化，请重新检查并备份' then raise;end if;
 end;
 preview:=public.employee_removal_preview(target);
 begin
  perform public.permanently_remove_employee(target,preview,'wrong');
  raise exception 'wrong confirmation accepted';
 exception when raise_exception then
  if sqlerrm<>'确认账号不匹配' then raise;end if;
 end;
 if not exists(select 1 from public.plan_drafts where user_id=target and content='changed after backup') then raise exception 'failed deletion lost draft';end if;
 perform set_config('request.jwt.claim.sub',other_id::text,true);
 begin
  perform public.employee_removal_backup(target);
  raise exception 'unauthorized plan backup accepted';
 exception when raise_exception then
  if sqlerrm<>'无权完全删除该员工' then raise;end if;
 end;
 perform set_config('request.jwt.claim.sub',owner::text,true);
 perform public.permanently_remove_employee(target,preview,account);
 if exists(select 1 from public.profiles where id=target) or exists(select 1 from auth.users where id=target)
 or exists(select 1 from public.plan_drafts where user_id=target) or exists(select 1 from public.plan_versions where user_id=target)
 or exists(select 1 from public.plan_requests where user_id=target) or exists(select 1 from acf_private.plan_tasks where user_id=target)
 or exists(select 1 from acf_private.plan_review_dismissals where reviewer_id=target or request_id=q) then raise exception 'plan purge incomplete';end if;
 if not exists(select 1 from public.plan_drafts where user_id=other_id and content='other draft')
 or not exists(select 1 from public.plan_versions where user_id=other_id and recorded_by=target)
 or not exists(select 1 from public.plan_requests where id=other_q and reviewed_by=target)
 or not exists(select 1 from acf_private.plan_tasks where user_id=other_id and reason='other reminder' and requested_by is null)
 then raise exception 'unrelated plan records lost';end if;
end $test$;
rollback;
