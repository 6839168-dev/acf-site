alter table public.profiles add column can_retire_accounts boolean not null default false;
alter table acf_private.report_grants drop constraint report_grants_permission_check;
alter table acf_private.report_grants add check(permission in ('can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports','can_create_employees','can_set_employee_status','can_clean_test_data','can_retire_accounts'));
create or replace function acf_private.sync_leader_grants() returns trigger language plpgsql security definer set search_path='' as $$
declare k text; root uuid;
begin
 select user_id into root from acf_private.system_owner;
 foreach k in array array['can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports','can_create_employees','can_set_employee_status','can_clean_test_data','can_retire_accounts'] loop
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
 can_export_reports,can_approve_reports,can_assign_tasks,can_manage_reports,can_rename_accounts,can_rename_employees,can_reset_passwords,can_restore_reports,can_set_deadline,can_edit_catalog,can_read_logs,can_purge_reports,can_create_employees,can_set_employee_status,can_clean_test_data,can_retire_accounts on public.profiles
 for each row execute function acf_private.sync_leader_grants();
create or replace function public.save_report_template(target_role text,selected text[]) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not public.is_system_owner() or target_role not in ('employee','leader') or selected is null or
 array_position(selected,null) is not null or not(selected <@ case when target_role='employee'
 then array['can_write'] else array['can_write','can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports','can_create_employees','can_set_employee_status','can_clean_test_data','can_retire_accounts'] end)
 then raise exception '权限模板无效或无权保存'; end if;
 update acf_private.report_templates set permissions=selected where role_name=target_role;
end $$;



-- Business rows keep their original employee UUID. Only live profiles require an Auth identity.
alter table public.profiles add column retired_at timestamptz,
 add column login_user_id uuid generated always as (case when retired_at is null then id end) stored,
 add constraint retired_staff_inactive check(retired_at is null or (not active and not is_admin)),
 add constraint profiles_login_user_fk foreign key(login_user_id) references auth.users(id) on delete restrict;
alter table public.profiles drop constraint profiles_id_fkey;

create function acf_private.preserve_retired_profile() returns trigger
language plpgsql set search_path='' as $$
begin
 if old.retired_at is not null then raise exception '已删除账号的历史档案受保护';end if;
 if tg_op='DELETE' then return old;end if;
 return new;
end $$;
create trigger preserve_retired_profile before update or delete on public.profiles
 for each row execute function acf_private.preserve_retired_profile();
revoke all on function acf_private.preserve_retired_profile() from public,anon,authenticated;

create or replace function public.employee_status_targets() returns table(employee_id uuid,display_name text,active boolean)
language sql stable security definer set search_path='' as $$
 select p.id,p.display_name,p.active from public.profiles p where not p.is_admin and not p.is_leader
 and p.retired_at is null and p.id<>auth.uid() and acf_private.report_access('can_set_employee_status',p.id)
$$;

create function public.retirable_accounts() returns table(employee_id uuid,display_name text)
language sql stable security definer set search_path='' as $$
 select p.id,p.display_name from public.profiles p where p.id<>auth.uid() and p.retired_at is null and not p.is_admin
 and (not p.is_leader or public.is_system_owner()) and acf_private.report_access('can_retire_accounts',p.id)
$$;
create function public.retire_employee_account(employee uuid,confirmation text) returns void
language plpgsql security definer set search_path='' as $$
declare target public.profiles;
begin
 if confirmation is distinct from '删除账号' then raise exception '请输入删除账号';end if;
 select * into target from public.profiles where id=employee for update;
 if not exists(select from public.retirable_accounts() where employee_id=employee) then raise exception '无权删除该账号或账号已删除';end if;
 update public.profiles set active=false,retired_at=now() where id=employee;
 update acf_private.report_grants set revoked_at=clock_timestamp() where holder=retire_employee_account.employee and revoked_at is null;
 delete from auth.users where id=employee;
 if not found then raise exception '登录账号状态已变化';end if;
 insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
 values(employee,auth.uid(),'account_retired',target.display_name,null);
end $$;
revoke all on function public.retirable_accounts(),public.retire_employee_account(uuid,text) from public,anon;
grant execute on function public.retirable_accounts(),public.retire_employee_account(uuid,text) to authenticated;

-- Existing access tokens must not read personal records through permissive owner policies.
do $$
declare tbl text;
begin
 foreach tbl in array array['profiles','team_members','system_settings','user_preferences','work_drafts','report_versions','report_requests','report_tasks','report_recycle_bin','report_management_logs'] loop
  execute format('create policy active_account_only on public.%I as restrictive to authenticated using(acf_private.allowed(''active'')) with check(acf_private.allowed(''active''))',tbl);
 end loop;
end $$;

-- Staff lifecycle changes are made by the audited RPC. Keep normal admin edits independently grantable.
do $$
declare editable text;
begin
 select string_agg(quote_ident(attname),',' order by attnum) into editable
 from pg_attribute where attrelid='public.profiles'::regclass and attnum>0 and not attisdropped
 and attname not in ('retired_at','login_user_id','id');
 revoke insert,update,delete on public.profiles from authenticated;
 execute format('grant update(%s),insert(id,%s) on public.profiles to authenticated',editable,editable);
end $$;
