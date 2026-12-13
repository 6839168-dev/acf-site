alter table public.profiles add column can_restore_reports boolean not null default false;
alter table acf_private.report_grants drop constraint report_grants_permission_check;
alter table acf_private.report_grants add check(permission in ('can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports'));
create or replace function acf_private.sync_leader_grants() returns trigger language plpgsql security definer set search_path='' as $$
declare k text; root uuid;
begin
 select user_id into root from acf_private.system_owner;
 foreach k in array array['can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports'] loop
   if new.active and new.is_leader and (to_jsonb(new)->>k)::boolean then
     insert into acf_private.report_grants(holder,permission,giver) values(new.id,k,coalesce(auth.uid(),root))
       on conflict do nothing;
   else
     with ended as (update acf_private.report_grants set revoked_at=clock_timestamp()
       where holder=new.id and permission=k and parent_id is null and revoked_at is null returning id)
     update acf_private.report_grants set revoked_at=clock_timestamp() where parent_id in(select id from ended) and revoked_at is null;
   end if;
 end loop;
 return new;
end $$;
drop trigger sync_leader_grants on public.profiles;
create trigger sync_leader_grants after insert or update of active,is_leader,can_view_team_reports,
 can_export_reports,can_approve_reports,can_assign_tasks,can_manage_reports,can_rename_accounts,can_rename_employees,can_reset_passwords,can_restore_reports on public.profiles
 for each row execute function acf_private.sync_leader_grants();
create or replace function public.save_report_template(target_role text,selected text[]) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not public.is_system_owner() or target_role not in ('employee','leader') or selected is null or
 array_position(selected,null) is not null or not(selected <@ case when target_role='employee'
 then array['can_write'] else array['can_write','can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports'] end)
 then raise exception '权限模板无效或无权保存'; end if;
 update acf_private.report_templates set permissions=selected where role_name=target_role;
end $$;


update public.profiles set can_restore_reports=true where is_leader and can_manage_reports;
insert into acf_private.report_grants(parent_id,giver,holder,employee,permission)
 select new_source.id,g.giver,g.holder,g.employee,'can_restore_reports'
 from acf_private.report_grants g join acf_private.report_grants old_source on old_source.id=g.parent_id
 join acf_private.report_grants new_source on new_source.holder=old_source.holder
 and new_source.permission='can_restore_reports' and new_source.parent_id is null and new_source.revoked_at is null
 where g.permission='can_manage_reports' and g.revoked_at is null;
alter policy recycle_scope on public.report_recycle_bin using(
 acf_private.report_access('can_restore_reports',user_id) and deleted_at>now()-interval '30 days');
create function public.restore_current_report(entry_id uuid) returns setof public.work_reports
language sql stable security definer set search_path='' as $$
 select r.* from public.report_recycle_bin b join public.work_reports r using(user_id,work_date)
 where b.id=entry_id and b.deleted_at>now()-interval '30 days' and acf_private.report_access('can_restore_reports',b.user_id)
$$;
revoke all on function public.restore_current_report(uuid) from public,anon;
grant execute on function public.restore_current_report(uuid) to authenticated;
create or replace function public.restore_work_reports(targets jsonb) returns void language plpgsql security definer set search_path='' as $$
declare target record;entry public.report_recycle_bin;head public.report_versions;restored jsonb;combined jsonb;batch uuid:=gen_random_uuid();
begin
 perform acf_private.check_generation();
 if jsonb_typeof(targets) is distinct from 'array' or jsonb_array_length(targets)=0 then raise exception '请选择回收记录';end if;
 for target in select t.* from jsonb_to_recordset(targets)t(id uuid,expected_revision integer,positions integer[]) left join public.report_recycle_bin b on b.id=t.id order by b.user_id,b.work_date,b.deletion_revision desc loop
  select * into entry from public.report_recycle_bin where id=target.id and deleted_at>now()-interval '30 days';
  if not found or not acf_private.report_access('can_restore_reports',entry.user_id) then raise exception '无权恢复或记录已失效';end if;
  perform 1 from public.profiles where id=entry.user_id for update;
  select * into entry from public.report_recycle_bin where id=target.id for update;
  if not found then raise exception '回收记录已处理';end if;
  select * into strict head from public.report_versions where user_id=entry.user_id and work_date=entry.work_date order by revision desc limit 1;
  if head.revision=entry.deletion_revision and target.positions is null then
   select items into strict combined from public.report_versions where user_id=entry.user_id and work_date=entry.work_date and revision=entry.deletion_revision-1;
   restored=entry.items;
  else
   if target.expected_revision is distinct from (case when head.items='[]' then 0 else head.revision end) or coalesce(cardinality(target.positions),0)=0 then raise exception '恢复冲突：该日期已有变动，请核对当前报表及回收内容';end if;
   select jsonb_agg(item order by pos) into restored from jsonb_array_elements(entry.items) with ordinality e(item,pos) where (pos-1)::integer=any(target.positions);
   if coalesce(jsonb_array_length(restored),0)<>cardinality(target.positions) or exists(select from jsonb_array_elements(restored)r where head.items @> jsonb_build_array(r)) then raise exception '所选项目已存在或已变化，请重新核对';end if;
   combined=head.items||restored;
  end if;
  insert into public.report_versions values(entry.user_id,entry.work_date,head.revision+1,combined,now(),auth.uid());
  if target.positions is not null and cardinality(target.positions)<jsonb_array_length(entry.items) then
   update public.report_recycle_bin set items=(select jsonb_agg(item order by pos) from jsonb_array_elements(entry.items) with ordinality e(item,pos) where not ((pos-1)::integer=any(target.positions))) where id=entry.id;
  else delete from public.report_recycle_bin where id=entry.id;end if;
  perform acf_private.cancel_conflicts(entry.user_id,entry.work_date,'管理人员已恢复报表，原申请已取消');
  perform acf_private.log_management(batch,'restore',entry.user_id,entry.work_date,restored,null);
 end loop;
end $$;
