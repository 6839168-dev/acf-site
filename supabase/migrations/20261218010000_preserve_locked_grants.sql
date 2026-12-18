-- 员工卡片保存权限时，锁定组（领导自带组 / 普通员工的身份组）的既有
-- 额外授权必须保留：前端不发送锁定组，旧实现按 payload 全量覆盖会把
-- 这些授权静默清掉，取消领导后也不恢复。本迁移只改
-- save_employee_permissions 的 desired 计算，其余语义不变。
begin;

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
 if not found or target.is_admin or target.retired_at is not null
 or exists(select 1 from acf_private.system_owner where user_id=employee_id) then
 raise exception '不能修改该账号授权'; end if;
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
revoke all on function public.save_employee_permissions(uuid,boolean,boolean,text[]) from public,anon,authenticated;
grant execute on function public.save_employee_permissions(uuid,boolean,boolean,text[]) to authenticated;

commit;
