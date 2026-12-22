-- Disposable isolated regression for my_plan_versions pagination
-- (20261218040000). Runs after that migration; rolls back.
begin;
do $$begin
 if exists(select from public.profiles) or exists(select from auth.users) then
   raise exception '计划分页测试仅允许在无账号的隔离数据库运行';
 end if;
end $$;
create temporary table actors(employee uuid,outsider uuid,admin_id uuid,d date);
insert into actors select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),acf_private.factory_today();
insert into auth.users(id,email) select fixture_users.id,encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid' from (select unnest(array[employee,outsider,admin_id]) from actors) as fixture_users(id);
insert into public.profiles(id,display_name,is_leader,is_admin) select employee,'paging employee',false,false from actors union all select outsider,'paging outsider',false,false from actors union all select admin_id,'paging administrator',false,false from actors;
do $$begin
 if exists(select 1 from pg_trigger where tgrelid='public.profiles'::regclass and tgname='guard_sole_admin_profile') then
  alter table public.profiles disable trigger guard_sole_admin_profile;
 end if;
end $$;
update public.profiles set is_admin=true where id=(select admin_id from actors);
do $$begin
 if exists(select 1 from pg_trigger where tgrelid='public.profiles'::regclass and tgname='guard_sole_admin_profile') then
  alter table public.profiles enable trigger guard_sole_admin_profile;
 end if;
end $$;
insert into acf_private.system_owner(user_id) select admin_id from actors;
-- Three effective periods (one with two revisions), plus a deleted period
-- whose empty latest version must stay hidden on every page.
insert into public.plan_versions(user_id,period_start,period_end,revision,items,recorded_by)
 select employee,d-21,d-15,1,'[{"content":"oldest"}]'::jsonb,employee from actors
 union all select employee,d-14,d-8,1,'[{"content":"middle v1"}]'::jsonb,employee from actors
 union all select employee,d-14,d-8,2,'[{"content":"middle v2"}]'::jsonb,employee from actors
 union all select employee,d-7,d-1,1,'[{"content":"newest"}]'::jsonb,employee from actors
 union all select employee,d,d+6,1,'[{"content":"deleted"}]'::jsonb,employee from actors
 union all select employee,d,d+6,2,'[]'::jsonb,employee from actors;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true) from acf_private.report_system_state;
grant select on actors to authenticated;
set local role authenticated;
do $test$
declare f actors; starts date[]; rev integer;
begin
 select * into f from actors;
 perform set_config('request.jwt.claim.sub',f.employee::text,true);
 -- Two-argument call keeps working through the defaults (1000/0) and
 -- returns every effective period newest first, deleted period excluded.
 select array_agg(period_start order by period_start desc) into starts
  from public.my_plan_versions(f.d-21,f.d+6);
 if starts<>array[f.d-7,f.d-14,f.d-21] then raise exception 'default page mismatch: %',starts;end if;
 -- Explicit pages tile the same ordered result without overlap or gaps.
 select array_agg(period_start order by period_start desc) into starts
  from public.my_plan_versions(f.d-21,f.d+6,2,0);
 if starts<>array[f.d-7,f.d-14] then raise exception 'first page mismatch: %',starts;end if;
 select array_agg(period_start) into starts
  from public.my_plan_versions(f.d-21,f.d+6,2,2);
 if starts<>array[f.d-21] then raise exception 'last page mismatch: %',starts;end if;
 if exists(select from public.my_plan_versions(f.d-21,f.d+6,2,3)) then
  raise exception 'page past the end not empty';end if;
 -- A one-row page still carries the latest revision of its period.
 select revision into strict rev from public.my_plan_versions(f.d-21,f.d+6,1,1);
 if rev<>2 then raise exception 'paged latest revision mismatch';end if;
 -- Invalid paging arguments are rejected, not silently clamped.
 begin perform public.my_plan_versions(f.d-21,f.d+6,0,0);raise exception 'zero page_size accepted';
 exception when raise_exception then if sqlerrm<>'查询日期范围无效' then raise;end if;end;
 begin perform public.my_plan_versions(f.d-21,f.d+6,1001,0);raise exception 'oversize page_size accepted';
 exception when raise_exception then if sqlerrm<>'查询日期范围无效' then raise;end if;end;
 begin perform public.my_plan_versions(f.d-21,f.d+6,null,0);raise exception 'null page_size accepted';
 exception when raise_exception then if sqlerrm<>'查询日期范围无效' then raise;end if;end;
 begin perform public.my_plan_versions(f.d-21,f.d+6,100,-1);raise exception 'negative page_offset accepted';
 exception when raise_exception then if sqlerrm<>'查询日期范围无效' then raise;end if;end;
 -- Paging never widens the personal scope.
 perform set_config('request.jwt.claim.sub',f.outsider::text,true);
 if exists(select from public.my_plan_versions(f.d-21,f.d+6,100,0)) then
  raise exception 'foreign personal plan exposed by paging';end if;
end $test$;
reset role;
-- Exactly one four-parameter function remains, executable by authenticated
-- only (the old two-parameter overload was dropped, not left ambiguous).
do $$begin
 if (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname='my_plan_versions')<>1
 then raise exception 'my_plan_versions overload count mismatch';end if;
 if not has_function_privilege('authenticated','public.my_plan_versions(date,date,integer,integer)','execute')
 then raise exception 'authenticated cannot execute my_plan_versions';end if;
 if has_function_privilege('anon','public.my_plan_versions(date,date,integer,integer)','execute')
 then raise exception 'anon can execute my_plan_versions';end if;
end $$;
rollback;
