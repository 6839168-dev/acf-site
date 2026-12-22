-- Candidate only. Apply after all legacy regression fixtures have rolled back.
-- Refuse ambiguous installations rather than silently reassigning the owner.
do $$
begin
 if exists(select 1 from public.profiles p where p.is_admin and not exists(select 1 from acf_private.system_owner o where o.user_id=p.id)) then
  raise exception '存在非总管理员的管理员标记，请先核对身份';
 end if;
 if exists(select 1 from acf_private.system_owner o left join public.profiles p on p.id=o.user_id where p.id is null or not p.active or not p.is_admin) then
  raise exception '总管理员身份异常，请先核对';
 end if;
 if exists(select 1 from public.profiles) and not exists(select 1 from acf_private.system_owner) then
  raise exception '请先登记唯一总管理员';
 end if;
end $$;

-- The singleton remains the authoritative identity. Initial registration in
-- an empty database is a trusted provisioning operation, not an app feature.
create function acf_private.guard_sole_admin_profile() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then
  if new.is_admin then raise exception '不能新增管理员';end if;
  return new;
 end if;
 if new.is_admin and not exists(select 1 from acf_private.system_owner o where o.user_id=new.id) then
  raise exception '不能新增管理员';
 end if;
 return new;
end $$;
revoke all on function acf_private.guard_sole_admin_profile() from public,anon,authenticated;
create trigger guard_sole_admin_profile before insert or update on public.profiles
for each row execute function acf_private.guard_sole_admin_profile();

create function acf_private.guard_sole_owner_binding() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 raise exception '总管理员身份不可更换或删除';
end $$;
revoke all on function acf_private.guard_sole_owner_binding() from public,anon,authenticated;
create trigger guard_sole_owner_binding before update or delete on acf_private.system_owner
for each row execute function acf_private.guard_sole_owner_binding();

create function acf_private.guard_owner_auth_delete() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from acf_private.system_owner o where o.user_id=old.id) then raise exception '总管理员账号不可删除';end if;
 return old;
end $$;
revoke all on function acf_private.guard_owner_auth_delete() from public,anon,authenticated;
create trigger guard_owner_auth_delete before delete on auth.users
for each row execute function acf_private.guard_owner_auth_delete();

-- Replace legacy administrator flags as an authority, not the protected flag
-- retained for existing UI and compatibility.
create or replace function acf_private.allowed(flag text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select p.active and case flag
 when 'active' then true when 'write' then true
 when 'admin' then exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 when 'leader' then p.is_leader or exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 else false end from public.profiles p where p.id=auth.uid()),false)
$$;
create or replace function acf_private.operation_allowed(capability text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select p.active and (
 acf_private.fixed_operation(case when exists(select 1 from acf_private.system_owner o where o.user_id=p.id) then 'admin' when p.is_leader then 'leader' else 'employee' end,capability)
 or exists(select 1 from acf_private.operation_grants g where g.holder=p.id and g.permission=capability))
 from public.profiles p where p.id=auth.uid()),false)
$$;
