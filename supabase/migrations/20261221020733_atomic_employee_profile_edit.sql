-- One profile editor; name-only changes do not invalidate credentials.
-- A combined change is completed by the existing Auth transaction trigger.
begin;
alter table acf_private.employee_auth_changes
 add column expected_name text, add column expected_account text,
 add column new_name text, add column new_account text, add column actor_session text;

create function public.prepare_employee_profile_edit(employee uuid,expected_name text,expected_account text,new_name text,new_account text)
returns uuid language plpgsql security definer set search_path='' as $$
declare target public.profiles; current_account text; ticket uuid;
begin
 if employee is null or (new_name is null and new_account is null) then raise exception '无权修改该账号'; end if;
 if (new_name is not null and not acf_private.operation_identity_access('can_rename_employees',employee))
 or (new_account is not null and not acf_private.operation_identity_access('can_rename_accounts',employee))
 then raise exception '无权修改该账号'; end if;
 select * into target from public.profiles where id=employee for update;
 if not found or target.is_admin or target.retired_at is not null then raise exception '无权修改该账号'; end if;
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
revoke all on function public.prepare_employee_profile_edit(uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.prepare_employee_profile_edit(uuid,text,text,text,text) to authenticated;

create or replace function acf_private.finish_employee_auth_change()
returns trigger language plpgsql security definer set search_path='' as $$
declare change acf_private.employee_auth_changes; target public.profiles; actor public.profiles; actor_is_owner boolean; prior_sub text;
begin
 delete from acf_private.employee_auth_changes where id=(new.raw_app_meta_data->>'acf_change_id')::uuid
 and employee=new.id and expires_at>now() returning * into change;
 if not found then raise exception '无权修改该账号'; end if;
 if change.new_account is not null then
  -- Recheck identity, current scope and the exact old/new values after the
  -- Auth row is locked by GoTrue; any failure rolls back the Auth update.
  select * into target from public.profiles where id=new.id for update;
  if not found or target.is_admin or target.retired_at is not null or target.id=change.actor then raise exception '无权修改该账号'; end if;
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
commit;
