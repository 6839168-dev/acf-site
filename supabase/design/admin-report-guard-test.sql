-- Administrator report/plan delete guard (20261218050000). Runs inside a
-- transaction and rolls back every fixture, so it is safe against the
-- production database as well as the empty CI database: when a system
-- owner already exists it is used as the administrator actor (with a
-- throwaway session row for owner_session_current), otherwise a fixture
-- owner is bootstrapped the same way as session-revocation-audit-test.sql.
-- Fixture records use year-2000 dates so they never collide with real
-- reports. The leader holds every relevant grant (delete/restore/purge
-- plus the leader-fixed view/export/approve/assign), i.e. the strongest
-- non-administrator case.
begin;
create temporary table guard_fixture(admin uuid,leader uuid,staff uuid,admin_session uuid);
insert into guard_fixture
select coalesce((select user_id from acf_private.system_owner),gen_random_uuid()),
 gen_random_uuid(),gen_random_uuid(),gen_random_uuid();
insert into auth.users(id,email)
 select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid'
 from guard_fixture cross join lateral unnest(array[leader,staff]) id;
do $$ declare t guard_fixture; begin
 select * into t from guard_fixture;
 if not exists(select 1 from auth.users where id=t.admin) then
  insert into auth.users(id,email)
  values(t.admin,encode(sha256(t.admin::text::bytea),'hex')||'@login.acf.invalid');
  insert into public.profiles(id,display_name) values(t.admin,'QA-admin-'||t.admin::text);
  alter table public.profiles disable trigger guard_sole_admin_profile;
  update public.profiles set is_admin=true where id=t.admin;
  alter table public.profiles enable trigger guard_sole_admin_profile;
  insert into acf_private.system_owner(user_id) values(t.admin);
 end if;
end $$;
insert into public.profiles(id,display_name,is_leader,active)
 select id,'QA-'||id::text,id=leader,true
 from guard_fixture cross join lateral unnest(array[leader,staff]) id;
insert into auth.sessions(id,user_id,created_at,updated_at)
 select admin_session,admin,now(),now() from guard_fixture;
insert into acf_private.operation_grants(holder,permission,granted_by)
 select leader,p,admin from guard_fixture,
 unnest(array['can_manage_reports','can_restore_reports','can_purge_reports']) p;

-- Live report + plan (2000-01-03) and two already-deleted report/plan
-- pairs (restore target 2000-01-04 / period 01-10, purge target
-- 2000-01-05 / period 01-17) for both the administrator and the staff.
insert into public.report_versions(user_id,work_date,revision,items,submitted_at,recorded_by,effective_submitted_at)
 select u,d,r,case when r=2 then '[]'::jsonb else '[{"hours":2,"content":"QA guard"}]'::jsonb end,now(),u,now()
 from guard_fixture cross join unnest(array[admin,staff]) u
 cross join (values(date '2000-01-03',1),(date '2000-01-04',1),(date '2000-01-04',2),
                    (date '2000-01-05',1),(date '2000-01-05',2)) v(d,r);
insert into public.report_recycle_bin(user_id,work_date,deletion_revision,items,deleted_by,deleted_by_name)
 select u,d,2,'[{"hours":2,"content":"QA guard"}]'::jsonb,admin,'QA'
 from guard_fixture cross join unnest(array[admin,staff]) u
 cross join unnest(array[date '2000-01-04',date '2000-01-05']) d;
insert into public.plan_versions(user_id,period_start,period_end,revision,items,effective_submitted_at,recorded_by,recorded_at)
 select u,s,s+6,r,case when r=2 then '[]'::jsonb else '[{"content":"QA guard"}]'::jsonb end,now(),u,now()
 from guard_fixture cross join unnest(array[admin,staff]) u
 cross join (values(date '2000-01-03',1),(date '2000-01-10',1),(date '2000-01-10',2),
                    (date '2000-01-17',1),(date '2000-01-17',2)) v(s,r);
insert into public.plan_recycle_bin(user_id,period_start,period_end,deletion_revision,items,deleted_by,deleted_by_name)
 select u,s,s+6,2,'[{"content":"QA guard"}]'::jsonb,admin,'QA'
 from guard_fixture cross join unnest(array[admin,staff]) u
 cross join unnest(array[date '2000-01-10',date '2000-01-17']) s;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true)
 from acf_private.report_system_state;

do $$ declare t guard_fixture; cap text; bin uuid;
begin
 select * into t from guard_fixture;
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.leader,'role','authenticated')::text,true);

 -- 1) Capability matrix: destructive capabilities refuse the
 -- administrator as subject, view/export/approve/assign are unchanged,
 -- and every capability still applies to ordinary staff.
 foreach cap in array array['can_manage_reports','can_restore_reports','can_purge_reports'] loop
  if acf_private.report_access(cap,t.admin)
  then raise exception 'leader % on administrator accepted',cap; end if;
  if not acf_private.report_access(cap,t.staff)
  then raise exception 'leader % on staff refused',cap; end if;
 end loop;
 foreach cap in array array['can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks'] loop
  if not acf_private.report_access(cap,t.admin)
  then raise exception 'leader % on administrator changed',cap; end if;
 end loop;
 if not acf_private.operation_can_review(t.admin)
 then raise exception 'leader approval of administrator changed'; end if;

 -- 2) Manageable lists hide the administrator, keep the staff.
 if exists(select from public.manageable_work_reports() where user_id=t.admin)
 then raise exception 'administrator report in leader manageable list'; end if;
 if not exists(select from public.manageable_work_reports() where user_id=t.staff and work_date=date '2000-01-03')
 then raise exception 'staff report missing from leader manageable list'; end if;
 if exists(select from public.manageable_plan_versions() where user_id=t.admin)
 then raise exception 'administrator plan in leader manageable list'; end if;
 if not exists(select from public.manageable_plan_versions() where user_id=t.staff and period_start=date '2000-01-03')
 then raise exception 'staff plan missing from leader manageable list'; end if;

 -- 3) Report delete: administrator refused, staff works, and the staff
 -- entry the leader just created can be restored by the leader.
 begin
  perform public.delete_work_reports(
   jsonb_build_array(jsonb_build_object('user_id',t.admin,'work_date','2000-01-03','revision',1)),'QA','selection');
  raise exception 'leader deleted administrator report';
 exception when raise_exception then
  if sqlerrm<>'没有该员工的报表管理权限' then raise; end if; end;
 perform public.delete_work_reports(
  jsonb_build_array(jsonb_build_object('user_id',t.staff,'work_date','2000-01-03','revision',1)),'QA','selection');
 select id into strict bin from public.report_recycle_bin
  where user_id=t.staff and work_date=date '2000-01-03';
 perform public.restore_work_reports(jsonb_build_array(jsonb_build_object('id',bin)));
 if not exists(select from public.work_reports where user_id=t.staff and work_date=date '2000-01-03')
 then raise exception 'staff report restore failed'; end if;

 -- 4) Report restore/purge of pre-deleted entries: administrator
 -- refused (and absent from the purgeable list), staff purge works.
 select id into strict bin from public.report_recycle_bin
  where user_id=t.admin and work_date=date '2000-01-04';
 begin
  perform public.restore_work_reports(jsonb_build_array(jsonb_build_object('id',bin)));
  raise exception 'leader restored administrator report';
 exception when raise_exception then
  if sqlerrm<>'无权恢复或记录已失效' then raise; end if; end;
 if exists(select from public.restore_current_report(bin))
 then raise exception 'administrator restore context exposed to leader'; end if;
 select id into strict bin from public.report_recycle_bin
  where user_id=t.admin and work_date=date '2000-01-05';
 begin
  perform public.purge_work_reports(array[bin],false);
  raise exception 'leader purged administrator report';
 exception when raise_exception then
  if sqlerrm<>'没有所选记录的永久删除权限' then raise; end if; end;
 if exists(select from public.purgeable_recycle_entries() where user_id=t.admin)
 then raise exception 'administrator entry in leader purgeable list'; end if;
 select id into strict bin from public.report_recycle_bin
  where user_id=t.staff and work_date=date '2000-01-05';
 if not exists(select from public.purgeable_recycle_entries() where id=bin)
 then raise exception 'staff entry missing from leader purgeable list'; end if;
 perform public.purge_work_reports(array[bin],false);

 -- 5) Plan mirror: delete/restore/purge of the administrator refused,
 -- staff delete + restore + purge all still work.
 begin
  perform public.delete_plan_reports(
   jsonb_build_array(jsonb_build_object('user_id',t.admin,'period_start','2000-01-03','period_end','2000-01-09','revision',1)),'QA','selection');
  raise exception 'leader deleted administrator plan';
 exception when raise_exception then
  if sqlerrm<>'没有该员工的计划管理权限' then raise; end if; end;
 perform public.delete_plan_reports(
  jsonb_build_array(jsonb_build_object('user_id',t.staff,'period_start','2000-01-03','period_end','2000-01-09','revision',1)),'QA','selection');
 select id into strict bin from public.plan_recycle_bin
  where user_id=t.staff and period_start=date '2000-01-03';
 perform public.restore_plan_reports(jsonb_build_array(jsonb_build_object('id',bin)));
 select id into strict bin from public.plan_recycle_bin
  where user_id=t.admin and period_start=date '2000-01-10';
 begin
  perform public.restore_plan_reports(jsonb_build_array(jsonb_build_object('id',bin)));
  raise exception 'leader restored administrator plan';
 exception when raise_exception then
  if sqlerrm<>'无权恢复或记录已失效' then raise; end if; end;
 if exists(select from public.restore_current_plan(bin))
 then raise exception 'administrator plan restore context exposed to leader'; end if;
 select id into strict bin from public.plan_recycle_bin
  where user_id=t.admin and period_start=date '2000-01-17';
 begin
  perform public.purge_plan_reports(array[bin],false);
  raise exception 'leader purged administrator plan';
 exception when raise_exception then
  if sqlerrm<>'没有所选记录的永久删除权限' then raise; end if; end;
 if exists(select from public.purgeable_plan_recycle_entries() where user_id=t.admin)
 then raise exception 'administrator plan entry in leader purgeable list'; end if;
 select id into strict bin from public.plan_recycle_bin
  where user_id=t.staff and period_start=date '2000-01-17';
 perform public.purge_plan_reports(array[bin],false);

 -- 6) The administrator still operates on their own records.
 perform set_config('request.jwt.claim.sub',t.admin::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.admin,'session_id',t.admin_session,'role','authenticated')::text,true);
 if not acf_private.allowed('admin') then raise exception 'admin fixture authority missing'; end if;
 foreach cap in array array['can_manage_reports','can_restore_reports','can_purge_reports'] loop
  if not acf_private.report_access(cap,t.admin)
  then raise exception 'administrator % on self refused',cap; end if;
 end loop;
 perform public.delete_work_reports(
  jsonb_build_array(jsonb_build_object('user_id',t.admin,'work_date','2000-01-03','revision',1)),'QA','selection');
 select id into strict bin from public.report_recycle_bin
  where user_id=t.admin and work_date=date '2000-01-03';
 perform public.restore_work_reports(jsonb_build_array(jsonb_build_object('id',bin)));
 select id into strict bin from public.report_recycle_bin
  where user_id=t.admin and work_date=date '2000-01-05';
 perform public.purge_work_reports(array[bin],false);
 perform public.delete_plan_reports(
  jsonb_build_array(jsonb_build_object('user_id',t.admin,'period_start','2000-01-03','period_end','2000-01-09','revision',1)),'QA','selection');
 select id into strict bin from public.plan_recycle_bin
  where user_id=t.admin and period_start=date '2000-01-03';
 perform public.restore_plan_reports(jsonb_build_array(jsonb_build_object('id',bin)));
 select id into strict bin from public.plan_recycle_bin
  where user_id=t.admin and period_start=date '2000-01-17';
 perform public.purge_plan_reports(array[bin],false);
end $$;

-- 7) Recycle-bin RLS: the leader sees staff entries, never the
-- administrator's (the restore list reads through these policies).
grant select on guard_fixture to authenticated;
set local role authenticated;
do $$ declare t guard_fixture; begin
 select * into t from guard_fixture;
 perform set_config('request.jwt.claim.sub',t.leader::text,true);
 perform set_config('request.jwt.claims',
  jsonb_build_object('sub',t.leader,'role','authenticated')::text,true);
 if exists(select from public.report_recycle_bin where user_id=t.admin)
 then raise exception 'administrator recycle entries visible to leader'; end if;
 if not exists(select from public.report_recycle_bin where user_id=t.staff)
 then raise exception 'staff recycle entries hidden from leader'; end if;
 if exists(select from public.plan_recycle_bin where user_id=t.admin)
 then raise exception 'administrator plan recycle entries visible to leader'; end if;
 if not exists(select from public.plan_recycle_bin where user_id=t.staff)
 then raise exception 'staff plan recycle entries hidden from leader'; end if;
end $$;
reset role;
rollback;
