alter table public.profiles add column can_set_employee_status boolean not null default false;
alter table acf_private.report_grants drop constraint report_grants_permission_check;
alter table acf_private.report_grants add check(permission in ('can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports','can_create_employees','can_set_employee_status'));
create or replace function acf_private.sync_leader_grants() returns trigger language plpgsql security definer set search_path='' as $$
declare k text; root uuid;
begin
 select user_id into root from acf_private.system_owner;
 foreach k in array array['can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports','can_create_employees','can_set_employee_status'] loop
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
 can_export_reports,can_approve_reports,can_assign_tasks,can_manage_reports,can_rename_accounts,can_rename_employees,can_reset_passwords,can_restore_reports,can_set_deadline,can_edit_catalog,can_read_logs,can_purge_reports,can_create_employees,can_set_employee_status on public.profiles
 for each row execute function acf_private.sync_leader_grants();
create or replace function public.save_report_template(target_role text,selected text[]) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not public.is_system_owner() or target_role not in ('employee','leader') or selected is null or
 array_position(selected,null) is not null or not(selected <@ case when target_role='employee'
 then array['can_write'] else array['can_write','can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports','can_create_employees','can_set_employee_status'] end)
 then raise exception '权限模板无效或无权保存'; end if;
 update acf_private.report_templates set permissions=selected where role_name=target_role;
end $$;



create function public.employee_status_targets() returns table(employee_id uuid,display_name text,active boolean)
language sql stable security definer set search_path='' as $$
 select p.id,p.display_name,p.active from public.profiles p
 where not p.is_admin and not p.is_leader and p.id<>auth.uid()
 and acf_private.report_access('can_set_employee_status',p.id)
$$;
create function public.set_managed_employee_status(employee uuid,expected boolean,enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
 if employee=auth.uid() or enabled is null or not acf_private.report_access('can_set_employee_status',employee)
 then raise exception '无权修改该员工的状态'; end if;
 update public.profiles set active=enabled where id=employee and not is_admin and not is_leader and active=expected;
 if not found then raise exception '员工状态或职务已变化，请刷新'; end if;
end $$;
revoke all on function public.employee_status_targets(),public.set_managed_employee_status(uuid,boolean,boolean) from public,anon;
grant execute on function public.employee_status_targets(),public.set_managed_employee_status(uuid,boolean,boolean) to authenticated;
