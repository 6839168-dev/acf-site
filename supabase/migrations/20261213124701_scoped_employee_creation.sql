alter table public.profiles add column can_create_employees boolean not null default false;
alter table acf_private.report_grants drop constraint report_grants_permission_check;
alter table acf_private.report_grants add check(permission in ('can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports','can_create_employees'));
create or replace function acf_private.sync_leader_grants() returns trigger language plpgsql security definer set search_path='' as $$
declare k text; root uuid;
begin
 select user_id into root from acf_private.system_owner;
 foreach k in array array['can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports','can_create_employees'] loop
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
 can_export_reports,can_approve_reports,can_assign_tasks,can_manage_reports,can_rename_accounts,can_rename_employees,can_reset_passwords,can_restore_reports,can_set_deadline,can_edit_catalog,can_read_logs,can_purge_reports,can_create_employees on public.profiles
 for each row execute function acf_private.sync_leader_grants();
create or replace function public.save_report_template(target_role text,selected text[]) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not public.is_system_owner() or target_role not in ('employee','leader') or selected is null or
 array_position(selected,null) is not null or not(selected <@ case when target_role='employee'
 then array['can_write'] else array['can_write','can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports','can_create_employees'] end)
 then raise exception '权限模板无效或无权保存'; end if;
 update acf_private.report_templates set permissions=selected where role_name=target_role;
end $$;


create or replace function public.set_report_delegation(recipient uuid,subject uuid,capability text,enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
declare source uuid;
begin
 if not acf_private.allowed('leader') or recipient=auth.uid() or (case when capability in ('can_set_deadline','can_edit_catalog','can_create_employees') then recipient is distinct from subject else recipient=subject end) or enabled is null then
   raise exception '请选择管理范围内的授权人员及报表所属员工'; end if;
 perform 1 from public.team_members where leader_id=auth.uid() and employee_id in(recipient,subject)
   order by employee_id for share;
 if (select count(*) from public.team_members where leader_id=auth.uid() and employee_id in(recipient,subject))<>(case when recipient=subject then 1 else 2 end) then
   raise exception '人员不在管理范围内'; end if;
 select id into source from acf_private.report_grants where holder=auth.uid() and permission=capability
 and parent_id is null and revoked_at is null for update;
 if not found then raise exception '缺少可下授的权限来源'; end if;
 if enabled then
   if not exists(select from public.profiles where id=recipient and active and not is_leader and not is_admin)
      then raise exception '只能下授给启用的员工'; end if;
   insert into acf_private.report_grants(parent_id,giver,holder,employee,permission)
    values(source,auth.uid(),recipient,subject,capability) on conflict do nothing;
 else
   update acf_private.report_grants set revoked_at=clock_timestamp() where parent_id=source
    and holder=recipient and employee=subject and revoked_at is null;
 end if;
end $$;


create function acf_private.creation_teams(actor uuid) returns table(leader_id uuid,display_name text)
language sql stable security definer set search_path='' as $$
 select distinct leader.id,leader.display_name from acf_private.report_grants g
 join public.profiles holder on holder.id=g.holder and holder.active
 join public.profiles leader on leader.id=case when g.parent_id is null then g.holder else g.giver end
 where g.holder=actor and g.permission='can_create_employees' and g.revoked_at is null
 and leader.active and leader.is_leader and (g.parent_id is null or (g.employee=actor and exists(
 select from acf_private.report_grants p where p.id=g.parent_id and p.revoked_at is null)))
$$;
create function public.employee_creation_teams() returns table(leader_id uuid,display_name text)
language sql stable security definer set search_path='' as $$
 select * from acf_private.creation_teams(auth.uid()) order by display_name,leader_id
$$;
revoke all on function acf_private.creation_teams(uuid),public.employee_creation_teams() from public,anon,authenticated;
grant execute on function public.employee_creation_teams() to authenticated;

-- app metadata is written by the authenticated management function using the Auth admin API.
create function acf_private.provision_employee() returns trigger language plpgsql security definer set search_path='' as $$
declare
 provision jsonb=new.raw_app_meta_data->'acf_provision';
 actor uuid=(provision->>'actor')::uuid;
 team uuid=(provision->>'team')::uuid;
begin
 if provision is null then return new;end if;
 if not exists(select from public.profiles where id=actor and active and is_admin and team is null)
 and not exists(select from acf_private.creation_teams(actor) where leader_id=team)
 then raise exception '没有在该团队创建员工的权限';end if;
 insert into public.profiles(id,display_name) values(new.id,trim(provision->>'name'));
 if team is not null then insert into public.team_members(leader_id,employee_id) values(team,new.id);end if;
 return new;
end $$;
revoke all on function acf_private.provision_employee() from public,anon,authenticated;
create trigger provision_acf_employee after insert on auth.users for each row
 when(new.raw_app_meta_data ? 'acf_provision') execute function acf_private.provision_employee();
