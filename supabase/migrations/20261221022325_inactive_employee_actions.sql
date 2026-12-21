-- Disabled accounts permit only status transition and authorized retirement; read-only backup is unaffected.
begin;

create or replace function acf_private.operation_identity_access(capability text, subject uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(subject<>auth.uid() and capability in ('can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status','can_retire_accounts')
 and acf_private.operation_allowed(capability)
 and (acf_private.allowed('admin') or acf_private.allowed('leader'))
 and exists(select 1 from public.profiles p where p.id=subject
 and p.retired_at is null
 and (p.active or capability in ('can_set_employee_status','can_retire_accounts'))
 and not exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 and (acf_private.allowed('admin') or (not p.is_admin and not p.is_leader))),false)
$$;

create or replace function public.employee_admin_targets() returns table(employee_id uuid,display_name text,login_account text,
 rename_account boolean,rename_name boolean,reset_password boolean)
language sql stable security definer set search_path='' as $$
 select p.id,p.display_name,case when a.account or a.inactive_read then coalesce(u.raw_app_meta_data->>'acf_account',u.email)::text end,
 a.account,a.name,a.password from public.profiles p join auth.users u on u.id=p.id
 cross join lateral(select acf_private.report_access('can_rename_accounts',p.id) account,
 acf_private.report_access('can_rename_employees',p.id) name,acf_private.report_access('can_reset_passwords',p.id) password,
 (not p.active and acf_private.report_access('can_set_employee_status',p.id)) inactive_read) a
 where not p.is_admin and p.id<>auth.uid() and p.retired_at is null and (a.account or a.name or a.password or a.inactive_read)
 order by p.display_name,p.id
$$;

create or replace function public.rename_managed_employee(employee uuid,new_name text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not acf_private.report_access('can_rename_employees',employee) or employee=auth.uid()
 or new_name is null or length(trim(new_name)) not between 1 and 100 then raise exception '无权修改或姓名无效'; end if;
 if exists(select 1 from public.profiles p where p.id<>employee
  and lower(btrim(p.display_name))=lower(trim(new_name))) then
  raise exception '姓名已被使用，请添加数字或其他文字区分'; end if;
 update public.profiles set display_name=trim(new_name) where id=employee and not is_admin and active and retired_at is null;
 if not found then raise exception '无法修改该员工';end if;
end $$;

create or replace function public.prepare_employee_profile_edit(employee uuid,expected_name text,expected_account text,new_name text,new_account text)
returns uuid language plpgsql security definer set search_path='' as $$
declare target public.profiles; current_account text; ticket uuid;
begin
 if employee is null or (new_name is null and new_account is null) then raise exception '无权修改该账号'; end if;
 if (new_name is not null and not acf_private.operation_identity_access('can_rename_employees',employee))
 or (new_account is not null and not acf_private.operation_identity_access('can_rename_accounts',employee))
 then raise exception '无权修改该账号'; end if;
 select * into target from public.profiles where id=employee for update;
 if not found or target.is_admin or not target.active or target.retired_at is not null then raise exception '无权修改该账号'; end if;
 if new_name is not null then
  if target.display_name is distinct from expected_name then raise exception '内容已变化，请刷新后重试'; end if;
  if length(btrim(new_name)) not between 1 and 100 then raise exception '请检查员工姓名'; end if;
  if exists(select 1 from public.profiles p where p.id<>employee and lower(btrim(p.display_name))=lower(btrim(new_name)))
  then raise exception '姓名已被使用，请添加数字或其他文字区分'; end if;
 end if;
 if new_account is null then
  perform public.rename_managed_employee(employee,new_name);
  return null;
 end if;
 if length(btrim(new_account)) not between 1 and 254 or new_account<>btrim(new_account)
 or new_account ~ '[[:cntrl:]]' or lower(new_account) like '%@login.acf.invalid'
 then raise exception '请输入有效登录账号'; end if;
 select coalesce(u.raw_app_meta_data->>'acf_account',u.email) into current_account from auth.users u where u.id=employee;
 if not found or current_account is distinct from expected_account then raise exception '内容已变化，请刷新后重试'; end if;
 if exists(select 1 from acf_private.logical_login_registry r where r.user_id<>employee and r.login_name=lower(new_account))
 then raise exception '登录账号已被使用'; end if;
 delete from acf_private.employee_auth_changes where expires_at<=now();
 insert into acf_private.employee_auth_changes(actor,employee,operation,expected_name,expected_account,new_name,new_account,actor_session)
 values(auth.uid(),employee,'rename_account',expected_name,expected_account,btrim(new_name),new_account,auth.jwt()->>'session_id')
 returning id into ticket;
 return ticket;
end $$;

create or replace function public.prepare_employee_auth_change(employee uuid,operation text)
returns uuid language plpgsql security definer set search_path='' as $$
declare capability text; ticket uuid;
begin
 capability:=case operation when 'reset_password' then 'can_reset_passwords' when 'rename_account' then 'can_rename_accounts' end;
 if capability is null or not acf_private.operation_identity_access(capability,employee)

 then raise exception '无权修改该账号'; end if;
 perform 1 from public.profiles p where p.id=employee and p.active and not p.is_admin and p.retired_at is null for update;
 if not found then raise exception '无权修改该账号'; end if;
 delete from acf_private.employee_auth_changes where expires_at<=now();
 insert into acf_private.employee_auth_changes(actor,employee,operation)
 values(auth.uid(),employee,operation) returning id into ticket;
 return ticket;
end $$;

create or replace function acf_private.finish_employee_auth_change()
returns trigger language plpgsql security definer set search_path='' as $$
declare change acf_private.employee_auth_changes; target public.profiles; actor public.profiles; actor_is_owner boolean; prior_sub text;
begin
 -- Lock profile before consuming the ticket, matching the status RPC.
 select * into target from public.profiles where id=new.id for update;
 if not found or target.is_admin or not target.active or target.retired_at is not null then raise exception '无权修改该账号'; end if;
 delete from acf_private.employee_auth_changes where id=(new.raw_app_meta_data->>'acf_change_id')::uuid
 and employee=new.id and expires_at>now() returning * into change;
 if not found or target.id=change.actor then raise exception '无权修改该账号'; end if;
 if change.new_account is not null then
  -- Recheck identity, current scope and the exact old/new values after the
  -- Auth row is locked by GoTrue; any failure rolls back the Auth update.
  select * into actor from public.profiles where id=change.actor;
  if not found or not actor.active or actor.retired_at is not null then raise exception '无权修改该账号'; end if;
  select exists(select 1 from acf_private.system_owner o where o.user_id=change.actor) into actor_is_owner;
  if (actor_is_owner and not exists(select 1 from auth.sessions s where s.user_id=change.actor and s.id::text=change.actor_session))
   or (not actor_is_owner and (not actor.is_leader or target.is_leader))
   or not exists(select 1 from auth.sessions s where s.user_id=change.actor and s.id::text=change.actor_session)
  then raise exception '无权修改该账号'; end if;
  if coalesce(old.raw_app_meta_data->>'acf_account',old.email) is distinct from change.expected_account
   or new.raw_app_meta_data->>'acf_account' is distinct from change.new_account
   or new.raw_app_meta_data->>'acf_account_actor' is distinct from change.actor::text
   or (change.new_name is not null and target.display_name is distinct from change.expected_name)
  then raise exception '内容已变化，请刷新后重试'; end if;
  if change.new_name is not null and target.display_name is distinct from change.new_name then
   if exists(select 1 from public.profiles p where p.id<>new.id and lower(btrim(p.display_name))=lower(change.new_name))
   then raise exception '姓名已被使用，请添加数字或其他文字区分'; end if;
   -- Existing profile audit trigger records the manager, not the Auth
   -- service role. Restore the prior transaction-local claim immediately.
   prior_sub:=current_setting('request.jwt.claim.sub',true);
   perform set_config('request.jwt.claim.sub',change.actor::text,true);
   update public.profiles set display_name=change.new_name where id=new.id;
   perform set_config('request.jwt.claim.sub',coalesce(prior_sub,''),true);
  end if;
 end if;
 delete from auth.sessions where user_id=new.id;
 perform acf_private.log_management_actor(change.actor,change.operation,new.id,null);
 return new;
end $$;

create or replace function public.set_managed_employee_status(employee uuid,expected boolean,enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
 if employee=auth.uid() or enabled is null or not acf_private.report_access('can_set_employee_status',employee)
 then raise exception '无权修改该员工的状态'; end if;
 update public.profiles set active=enabled where id=employee and not is_admin and (not is_leader or acf_private.allowed('admin')) and retired_at is null and active=expected;
 if not found then raise exception '员工状态或职务已变化，请刷新'; end if;
 if not enabled then
  delete from acf_private.employee_auth_changes c where c.employee=set_managed_employee_status.employee;
  delete from auth.sessions where user_id=employee;
 end if;
 perform acf_private.log_management(gen_random_uuid(),
  case when enabled then 'employee_enable' else 'employee_disable' end,employee,null,'[]',null,0);
end $$;

create or replace function public.save_employee_permissions(
 employee_id uuid, employee_active boolean, employee_leader boolean, grant_groups text[])
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles;
 desired text[];
begin
 if not acf_private.allowed('admin') or employee_id is null or employee_id=auth.uid()
 or employee_active is null or employee_leader is null or grant_groups is null
 or exists(select 1 from unnest(grant_groups) g
   where acf_private.operation_grant_group_capabilities(g) is null) then
 raise exception '无权修改授权'; end if;
 select * into target from public.profiles where id=employee_id for update;
 if not found or target.is_admin or not target.active or target.retired_at is not null
 or exists(select 1 from acf_private.system_owner where user_id=employee_id) then
 raise exception '不能修改该账号授权'; end if;
 if not employee_active then
  perform public.set_managed_employee_status(employee_id,true,false);
  return;
 end if;
 if not employee_leader and exists(select 1 from unnest(grant_groups) g
   where acf_private.operation_grant_group_is_identity(g)) then
 raise exception '不能修改该账号授权'; end if;
 -- Sent groups, plus pre-existing grants in locked groups (leader-fixed
 -- while leader, identity while ordinary employee): the UI cannot edit
 -- those, so saving must never silently revoke them.
 select coalesce(array_agg(distinct capability),'{}'::text[]) into desired
 from (
  select capability
  from unnest(grant_groups) g
  cross join lateral unnest(acf_private.operation_grant_group_capabilities(g)) capability
  where not (employee_leader and acf_private.operation_grant_group_is_leader_fixed(g))
  union
  select grant_row.permission
  from acf_private.operation_grants grant_row
  where grant_row.holder=employee_id
   and exists(
    select 1
    from unnest(array['team_view_export','report_review','publish',
      'employee_account','employee_status','create_employee','catalog',
      'deadline','report_delete_restore','purge_recycle']) g
    where grant_row.permission=any(acf_private.operation_grant_group_capabilities(g))
     and ((employee_leader and acf_private.operation_grant_group_is_leader_fixed(g))
       or (not employee_leader and acf_private.operation_grant_group_is_identity(g))))
 ) kept(capability);
 if target.active is distinct from employee_active then
  insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
  values(employee_id,auth.uid(),'active',target.active::text,employee_active::text);
 end if;
 if target.is_leader is distinct from employee_leader then
  insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
  values(employee_id,auth.uid(),'is_leader',target.is_leader::text,employee_leader::text);
 end if;
 update public.profiles set active=employee_active,is_leader=employee_leader
 where id=employee_id;
 if target.active is distinct from employee_active then
  if not employee_active then delete from auth.sessions where user_id=employee_id; end if;
  perform acf_private.log_management(gen_random_uuid(),
   case when employee_active then 'employee_enable' else 'employee_disable' end,
   employee_id,null,'[]',null,0);
 end if;
 with removed as (
  delete from acf_private.operation_grants
  where holder=employee_id and not (permission=any(desired)) returning permission)
 insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 select auth.uid(),employee_id,permission,false from removed;
 with added as (
  insert into acf_private.operation_grants(holder,permission,granted_by)
  select employee_id,capability,auth.uid() from unnest(desired) capability
  on conflict(holder,permission) do nothing returning permission)
 insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 select auth.uid(),employee_id,permission,true from added;
end $$;

create or replace function public.set_operation_grant(recipient uuid, capability text, enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles;
 changed integer;
begin
 if not acf_private.allowed('admin') or recipient is null or recipient=auth.uid() or enabled is null then
 raise exception '无权修改授权'; end if;
 select * into target from public.profiles where id=recipient for update;
 if not found or target.is_admin or not target.active or target.retired_at is not null or exists(select 1 from acf_private.system_owner where user_id=recipient) then
 raise exception '不能修改该账号授权'; end if;
 if enabled and capability not in (
  'can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks',
  'can_manage_reports','can_read_logs','can_retire_accounts',
  'can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status',
  'can_create_employees','can_set_deadline','can_edit_catalog',
  'can_publish_arrangements','can_publish_notices') then
 raise exception '不能修改该账号授权'; end if;
 -- Identity management is fixed to leaders and the administrator; an extra
 -- grant must not give an ordinary employee account/identity powers.
 if enabled and not target.is_leader and capability in
  ('can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status','can_retire_accounts') then
 raise exception '不能修改该账号授权'; end if;
 if enabled then
 insert into acf_private.operation_grants(holder,permission,granted_by)
 values(recipient,capability,auth.uid()) on conflict(holder,permission) do nothing;
 else
 delete from acf_private.operation_grants where holder=recipient and permission=capability;
 end if;
 get diagnostics changed = row_count;
 if changed > 0 then
 insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
 values(auth.uid(),recipient,capability,enabled);
 end if;
end $$;

create or replace function public.set_operation_grant_group(recipient uuid, grant_group text, enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles;
 capabilities text[]:=acf_private.operation_grant_group_capabilities(grant_group);
begin
 if not acf_private.allowed('admin') or recipient is null or recipient=auth.uid()
 or enabled is null or capabilities is null then
 raise exception '无权修改授权'; end if;
 select * into target from public.profiles where id=recipient for update;
 if not found or target.is_admin
 or not target.active or target.retired_at is not null
 or exists(select 1 from acf_private.system_owner where user_id=recipient) then
 raise exception '不能修改该账号授权'; end if;
 -- Leader-fixed groups are already held by role; identity groups can
 -- never be extra-granted to an ordinary employee.
 if enabled and ((target.is_leader and acf_private.operation_grant_group_is_leader_fixed(grant_group))
 or (not target.is_leader and acf_private.operation_grant_group_is_identity(grant_group))) then
 raise exception '不能修改该账号授权'; end if;
 if enabled then
  with added as (
   insert into acf_private.operation_grants(holder,permission,granted_by)
   select recipient,capability,auth.uid() from unnest(capabilities) capability
   on conflict(holder,permission) do nothing returning permission)
  insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
  select auth.uid(),recipient,permission,true from added;
 else
  with removed as (
   delete from acf_private.operation_grants
   where holder=recipient and permission=any(capabilities) returning permission)
  insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
  select auth.uid(),recipient,permission,false from removed;
 end if;
end $$;

-- All current profile writes use audited security-definer RPCs or trusted Auth triggers.
do $$
declare editable text;
begin
 select string_agg(quote_ident(attname),',' order by attnum) into editable
 from pg_attribute where attrelid='public.profiles'::regclass and attnum>0 and not attisdropped;
 execute format('revoke update(%s) on public.profiles from authenticated',editable);
 revoke update on public.profiles from authenticated;
end $$;
commit;
