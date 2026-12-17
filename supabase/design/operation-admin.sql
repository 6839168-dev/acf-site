create table acf_private.operation_grant_audit (
 id bigint generated always as identity primary key,
 actor uuid not null,
 recipient uuid not null,
 permission text not null,
 enabled boolean not null,
 changed_at timestamptz not null default clock_timestamp()
);
alter table acf_private.operation_grant_audit enable row level security;
revoke all on acf_private.operation_grant_audit from public,anon,authenticated;
-- Candidate administrative RPCs; isolated branch only.
create function public.operation_can_create_employee()
returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.operation_allowed('can_create_employees')
$$;
create function public.set_operation_grant(recipient uuid, capability text, enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles;
 changed integer;
begin
 if not acf_private.allowed('admin') or recipient is null or recipient=auth.uid() or enabled is null then
 raise exception '无权修改授权'; end if;
 select * into target from public.profiles where id=recipient for update;
 if not found or target.is_admin or (enabled and not target.active) or exists(select 1 from acf_private.system_owner where user_id=recipient) then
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
create function acf_private.operation_provision_employee()
returns trigger language plpgsql security definer set search_path='' as $$
declare provision jsonb=new.raw_app_meta_data->'acf_provision';
 actor uuid=(provision->>'actor')::uuid;
begin
 if provision is null then return new; end if;
 if not exists(select 1 from public.profiles p where p.id=actor and p.active and
 (p.is_admin or exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 or exists(select 1 from acf_private.operation_grants g where g.holder=p.id and g.permission='can_create_employees')))
 then raise exception '没有创建员工的权限'; end if;
 if exists(select 1 from public.profiles p
  where lower(btrim(p.display_name))=lower(btrim(provision->>'name'))) then
  raise exception '姓名已被使用，请添加数字或其他文字区分'; end if;
 insert into public.profiles(id,display_name) values(new.id,trim(provision->>'name'));
 return new;
end $$;
-- Display names are unique across the whole system (trimmed, case-insensitive
-- for Latin letters), including disabled and retired accounts. Creation and
-- rename check first for a clear error; this index is the database backstop.
-- NOTE: applying it to a database that already has duplicate names fails;
-- check for duplicates before the production migration.
create unique index profiles_display_name_unique
 on public.profiles (lower(btrim(display_name)));
-- Rename keeps the scoped identity-access rule and adds the same immediate
-- duplicate-name rejection as creation.
create or replace function public.rename_managed_employee(employee uuid,new_name text) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not acf_private.report_access('can_rename_employees',employee) or employee=auth.uid()
 or new_name is null or length(trim(new_name)) not between 1 and 100 then raise exception '无权修改或姓名无效'; end if;
 if exists(select 1 from public.profiles p where p.id<>employee
  and lower(btrim(p.display_name))=lower(trim(new_name))) then
  raise exception '姓名已被使用，请添加数字或其他文字区分'; end if;
 update public.profiles set display_name=trim(new_name) where id=employee and not is_admin;
 if not found then raise exception '无法修改该员工';end if;
end $$;
revoke all on function public.rename_managed_employee(uuid,text) from public,anon;
grant execute on function public.rename_managed_employee(uuid,text) to authenticated;
revoke all on function public.operation_can_create_employee(),public.set_operation_grant(uuid,text,boolean),acf_private.operation_provision_employee() from public,anon,authenticated;
grant execute on function public.operation_can_create_employee(),public.set_operation_grant(uuid,text,boolean) to authenticated;

create function public.list_operation_grants()
returns table(recipient uuid,capability text,display_name text)
language sql stable security definer set search_path='' as $$
 select g.holder,g.permission,p.display_name from acf_private.operation_grants g
 join public.profiles p on p.id=g.holder where acf_private.allowed('admin')
 order by p.display_name,g.permission
$$;
revoke all on function public.list_operation_grants() from public,anon,authenticated;
grant execute on function public.list_operation_grants() to authenticated;

-- Role changes invalidate extra grants; status changes alone retain grants,
-- but inactive accounts cannot exercise them.
create function acf_private.review_operation_grants_on_role_change()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.is_leader is distinct from new.is_leader or old.is_admin is distinct from new.is_admin then
   with removed as (
     delete from acf_private.operation_grants where holder=new.id returning permission
   )
   insert into acf_private.operation_grant_audit(actor,recipient,permission,enabled)
   select coalesce(auth.uid(),new.id),new.id,permission,false from removed;
 end if;
 return new;
end $$;
revoke all on function acf_private.review_operation_grants_on_role_change() from public,anon,authenticated;
create trigger review_operation_grants_on_role_change after update of is_leader,is_admin on public.profiles
 for each row execute function acf_private.review_operation_grants_on_role_change();
