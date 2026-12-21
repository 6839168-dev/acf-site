-- Isolated test only. More than the REST cap, tied timestamps, stale
-- confirmation, role gate and category isolation. All fixtures roll back.
begin;
create temporary table recycle_fixture(admin uuid,leader uuid,admin_session uuid);
insert into recycle_fixture values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid());
insert into auth.users(id,email)
 select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid'
 from recycle_fixture cross join lateral unnest(array[admin,leader]) id;
insert into public.profiles(id,display_name,is_leader,active)
 select id,'recycle QA '||id::text,id=leader,true
 from recycle_fixture cross join lateral unnest(array[admin,leader]) id;
alter table public.profiles disable trigger guard_sole_admin_profile;
update public.profiles set is_admin=true where id=(select admin from recycle_fixture);
alter table public.profiles enable trigger guard_sole_admin_profile;
insert into acf_private.system_owner(user_id) select admin from recycle_fixture;
insert into auth.sessions(id,user_id,created_at,updated_at)
 select admin_session,admin,now(),now() from recycle_fixture;
insert into acf_private.operation_grants(holder,permission,granted_by)
 select leader,'can_manage_reports',admin from recycle_fixture;
create temporary table recycle_rows(id uuid,kind text,status text);
insert into recycle_rows select gen_random_uuid(),'notice','revoked' from generate_series(1,1005);
insert into recycle_rows select gen_random_uuid(),'arrangement','revoked' from generate_series(1,2);
insert into recycle_rows values(gen_random_uuid(),'notice','published');
insert into public.publications(id,kind,status,current_version,original_publisher,revoked_by,revoked_at)
 select r.id,r.kind,r.status,1,f.admin,case when r.status='revoked' then f.admin end,
 case when r.status='revoked' then now() end from recycle_rows r cross join recycle_fixture f;
insert into public.publication_versions(publication_id,version,title,period_start,period_end,items,recorded_by)
 select r.id,1,case when r.kind='notice' then 'QA notice' end,
 case when r.kind='arrangement' then current_date end,case when r.kind='arrangement' then current_date end,
 '[{"content":"QA recycle"}]',f.admin from recycle_rows r cross join recycle_fixture f;
insert into public.publication_recipients(publication_id,recipient_id,added_by)
 select id,leader,admin from recycle_rows cross join recycle_fixture;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true)
 from acf_private.report_system_state;
do $test$
declare f recycle_fixture; r record; cur_at timestamptz; cur_id uuid; seen uuid[]:='{}';
 expected jsonb; n integer; batch_count integer;
begin
 select * into strict f from recycle_fixture;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.leader,'role','authenticated')::text,true);
 if public.publication_recycle_preview('notice') is not null or exists(select from public.publication_recycle_page('notice',null,null)) then
  raise exception 'leader can read recycle'; end if;
 begin
  perform public.clear_publication_recycle('notice','{}');raise exception 'leader cleared recycle';
 exception when raise_exception then if sqlerrm<>'无权永久删除' then raise;end if;end;
 if has_function_privilege('anon','public.publication_recycle_page(text,timestamptz,uuid)','execute')
 or has_function_privilege('anon','public.publication_recycle_preview(text)','execute')
 or has_function_privilege('anon','public.clear_publication_recycle(text,jsonb)','execute') then
  raise exception 'anon allowed';end if;
 perform set_config('request.jwt.claim.sub',f.admin::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin,'role','authenticated','session_id',f.admin_session)::text,true);
 expected:=public.publication_recycle_preview('notice');
 if (expected->>'count')::int<>1005 then raise exception 'preview undercount: %',expected;end if;
 loop
  batch_count:=0;
  for r in select * from public.publication_recycle_page('notice',cur_at,cur_id) limit 50 loop
   if r.id=any(seen) then raise exception 'duplicate across pages';end if;
   seen:=array_append(seen,r.id);cur_at:=r.revoked_at;cur_id:=r.id;batch_count:=batch_count+1;
  end loop;
  exit when batch_count<50;
 end loop;
 if cardinality(seen)<>1005 then raise exception 'pagination lost rows: %',cardinality(seen);end if;
 update public.publications set change_token=gen_random_uuid() where id=seen[1];
 begin
  perform public.clear_publication_recycle('notice',expected);raise exception 'stale preview accepted';
 exception when raise_exception then if sqlerrm<>'内容已变化，请刷新后重试' then raise;end if;end;
 if (public.publication_recycle_preview('notice')->>'count')::int<>1005 then raise exception 'stale preview partially deleted';end if;
 expected:=public.publication_recycle_preview('notice');
 -- Count matches but ID/token fingerprint changed; retry uses fresh preview.
 n:=public.clear_publication_recycle('notice',expected);
 if n<>1005 or (public.publication_recycle_preview('notice')->>'count')::int<>0 then raise exception 'clear left records';end if;
 if (public.publication_recycle_preview('arrangement')->>'count')::int<>2
 or not exists(select from public.publications where kind='notice' and status='published') then
  raise exception 'clear affected other category or live content';end if;
 if exists(select from public.publication_versions where publication_id=any(seen))
 or exists(select from public.publication_recipients where publication_id=any(seen)) then
  raise exception 'clear left dependent rows';end if;
 if public.clear_publication_recycle('notice',public.publication_recycle_preview('notice'))<>0 then raise exception 'empty clear failed';end if;
end $test$;
rollback;
