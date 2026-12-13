alter table public.profiles add column can_read_logs boolean not null default false,add column can_purge_reports boolean not null default false;
alter table acf_private.report_grants drop constraint report_grants_permission_check;
alter table acf_private.report_grants add check(permission in ('can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports'));
create or replace function acf_private.sync_leader_grants() returns trigger language plpgsql security definer set search_path='' as $$
declare k text; root uuid;
begin
 select user_id into root from acf_private.system_owner;
 foreach k in array array['can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports'] loop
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
 can_export_reports,can_approve_reports,can_assign_tasks,can_manage_reports,can_rename_accounts,can_rename_employees,can_reset_passwords,can_restore_reports,can_set_deadline,can_edit_catalog,can_read_logs,can_purge_reports on public.profiles
 for each row execute function acf_private.sync_leader_grants();
create or replace function public.save_report_template(target_role text,selected text[]) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not public.is_system_owner() or target_role not in ('employee','leader') or selected is null or
 array_position(selected,null) is not null or not(selected <@ case when target_role='employee'
 then array['can_write'] else array['can_write','can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports'] end)
 then raise exception '权限模板无效或无权保存'; end if;
 update acf_private.report_templates set permissions=selected where role_name=target_role;
end $$;


-- Preserve existing log access for current management grants.
update public.profiles set can_read_logs=true where is_leader and can_manage_reports;
insert into acf_private.report_grants(parent_id,giver,holder,employee,permission)
 select p.id,g.giver,g.holder,g.employee,'can_read_logs'
 from acf_private.report_grants g join acf_private.report_grants p on p.holder=g.giver
 and p.permission='can_read_logs' and p.parent_id is null and p.revoked_at is null
 where g.permission='can_manage_reports' and g.parent_id is not null and g.revoked_at is null;

alter policy management_log_scope on public.report_management_logs using(acf_private.report_access('can_read_logs',user_id));

create function public.purgeable_recycle_entries() returns table(id uuid,user_id uuid,employee_name text,work_date date,items jsonb,deleted_at timestamptz)
language sql stable security definer set search_path='' as $$
 select b.id,b.user_id,p.display_name,b.work_date,b.items,b.deleted_at from public.report_recycle_bin b join public.profiles p on p.id=b.user_id where acf_private.report_access('can_purge_reports',b.user_id)
 and b.deleted_at>now()-interval '30 days'
$$;
revoke all on function public.purgeable_recycle_entries() from public,anon;
grant execute on function public.purgeable_recycle_entries() to authenticated;

create or replace function public.purge_work_reports(ids uuid[],clear_bin boolean) returns void language plpgsql security definer set search_path='' as $$
begin
 perform acf_private.check_generation();
 if coalesce(cardinality(ids),0)=0 or (clear_bin and not acf_private.allowed('admin')) or
 (select count(*) from public.purgeable_recycle_entries() b where b.id=any(ids))<>cardinality(ids)
 then raise exception '没有所选记录的永久删除权限';end if;
 if acf_private.purge_entries(ids,case when clear_bin then 'clear_bin' else 'purge' end)<>cardinality(ids) then raise exception '回收站已变化，请刷新';end if;
end $$;
