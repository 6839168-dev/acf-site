-- 会话撤销 + 审计补齐（2026-12-18）。
--
-- 会话撤销：重置密码 / 改登录账号后由 manage-employees Edge Function
-- 调用 finalize_employee_account_action 删除该用户全部 auth.sessions
-- （refresh_tokens 经外键级联删除，旧 JWT 刷新即失效；已签发 access
-- token 在过期前仍可通过签名校验，但 owner 会话另有
-- owner_session_current 限制策略，非 owner 的残余窗口为 access token
-- 有效期）；停用员工在 set_managed_employee_status /
-- save_employee_permissions 事务内直接删除会话。改姓名不撤销（不影响
-- 登录凭据）。管理员被操作口径不变：沿用 operation_identity_access
-- 与 employee_admin_targets 的既有范围（总管理员不可被操作、领导只能
-- 操作普通员工、不能操作本人），finalize 额外要求目标非管理员，与
-- Edge Function 的目标查询一致。
--
-- 审计命名与领导可见性（management_log_visible 按 operation 名称
-- 过滤，敏感动词只管理员可见）：
--   reset_password  含 reset，领导不可见（敏感）。
--   config_update   系统配置仅管理员可改；user_id 为空本就只有
--                   管理员可见，再把 config 加入敏感词表双保险。
--   employee_create 日常管理操作，领导可见（与启停同级）。
--   employee_enable / employee_disable 日常操作，领导可见。
--   rename_account  日常账号维护，领导可见（不记录新旧账号名，
--                   账号变更细节仍在 employee_identity_log）。
begin;

-- Explicit-actor variant of log_management for callers whose actor is not
-- auth.uid() (the provisioning trigger runs inside the Auth transaction,
-- where no request JWT exists; the actor comes from acf_provision).
create function acf_private.log_management_actor(actor uuid,operation text,employee uuid,reason text)
returns void language sql set search_path='' as $$
 insert into public.report_management_logs(batch_id,actor_id,actor_name,operation,user_id,employee_name,work_date,report_count,item_count,total_hours,reason)
 select gen_random_uuid(),actor,coalesce((select display_name from public.profiles where id=actor),'系统'),
  operation,employee,(select display_name from public.profiles where id=employee),null,0,0,0,nullif(trim(reason),'')
$$;
revoke all on function acf_private.log_management_actor(uuid,text,uuid,text) from public,anon,authenticated;

-- System configuration is administrator-only; hide config operations from
-- non-administrators by name as well as by the null user_id scope rule.
create or replace function acf_private.management_log_visible(operation text)
returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.allowed('admin')
 or coalesce(operation,'') !~ '(delete|purge|restore|clear|expire|cleanup|reset|grant|revoke|config)'
$$;
revoke all on function acf_private.management_log_visible(text) from public,anon;
grant execute on function acf_private.management_log_visible(text) to authenticated;

-- Creating an employee now leaves an audit row in the same Auth
-- transaction that provisions the profile.
create or replace function acf_private.operation_provision_employee()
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
 perform acf_private.log_management_actor(actor,'employee_create',new.id,null);
 return new;
end $$;
revoke all on function acf_private.operation_provision_employee() from public,anon,authenticated;

-- Called by manage-employees immediately after the Auth admin update for
-- a password reset or login-account rename succeeds: revoke every
-- session of the target and write the audit row, atomically. The caller
-- must hold the same identity capability the Edge Function checked, so
-- a direct RPC call gains nothing beyond the reset/rename power itself.
create function public.finalize_employee_account_action(employee uuid,action text)
returns void language plpgsql security definer set search_path='' as $$
declare capability text;
begin
 capability:=case action
  when 'reset_password' then 'can_reset_passwords'
  when 'rename_account' then 'can_rename_accounts' end;
 if capability is null or employee is null or employee=auth.uid()
 or not acf_private.report_access(capability,employee)
 or not exists(select 1 from public.profiles p where p.id=employee and not p.is_admin)
 then raise exception '无权修改该账号'; end if;
 delete from auth.sessions where user_id=employee;
 perform acf_private.log_management(gen_random_uuid(),action,employee,null,'[]',null,0);
end $$;
revoke all on function public.finalize_employee_account_action(uuid,text) from public,anon,authenticated;
grant execute on function public.finalize_employee_account_action(uuid,text) to authenticated;

-- Enable/disable via the status button: disabling revokes sessions in
-- the same transaction; both directions are audited.
create or replace function public.set_managed_employee_status(employee uuid,expected boolean,enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
 if employee=auth.uid() or enabled is null or not acf_private.report_access('can_set_employee_status',employee)
 then raise exception '无权修改该员工的状态'; end if;
 update public.profiles set active=enabled where id=employee and not is_admin and not is_leader and active=expected;
 if not found then raise exception '员工状态或职务已变化，请刷新'; end if;
 if not enabled then delete from auth.sessions where user_id=employee; end if;
 perform acf_private.log_management(gen_random_uuid(),
  case when enabled then 'employee_enable' else 'employee_disable' end,employee,null,'[]',null,0);
end $$;
revoke all on function public.set_managed_employee_status(uuid,boolean,boolean) from public,anon;
grant execute on function public.set_managed_employee_status(uuid,boolean,boolean) to authenticated;

-- Administrator employee-card save (20261218010000 body unchanged except
-- the active-change audit + session revocation below).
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
revoke all on function public.save_employee_permissions(uuid,boolean,boolean,text[]) from public,anon,authenticated;
grant execute on function public.save_employee_permissions(uuid,boolean,boolean,text[]) to authenticated;

-- System configuration save (20261217050000 body unchanged except the
-- changed-keys audit row; values are not logged, only key names, and a
-- no-op save writes nothing).
create or replace function public.save_system_configuration(config jsonb)
returns public.system_settings language plpgsql security definer set search_path='' as $save$
declare result public.system_settings; k text;
 previous public.system_settings; normalized jsonb; changed text[];
begin
 if auth.uid() is null or not coalesce(acf_private.allowed('admin'),false) then
  raise exception '无权修改系统配置' using errcode='42501';
 end if;
 if jsonb_typeof(config) is distinct from 'object'
 or not (config ?& array['factory_timezone','report_page_days','default_language',
   'system_name_zh','system_name_en','system_name_es','unit_name_zh','unit_name_en','unit_name_es',
   'print_title_zh','print_title_en','print_title_es',
   'plan_print_title_zh','plan_print_title_en','plan_print_title_es'])
 or config - array['factory_timezone','report_page_days','default_language',
   'system_name_zh','system_name_en','system_name_es','unit_name_zh','unit_name_en','unit_name_es',
   'print_title_zh','print_title_en','print_title_es',
   'plan_print_title_zh','plan_print_title_en','plan_print_title_es'] <> '{}'::jsonb
 then raise exception '系统配置无效'; end if;
 if jsonb_typeof(config->'factory_timezone') is distinct from 'string'
 or not exists (select 1 from pg_catalog.pg_timezone_names where name=config->>'factory_timezone')
 then raise exception '时区无效'; end if;
 if (config->>'report_page_days')::integer not in (3,7,15,31)
 or jsonb_typeof(config->'report_page_days') is distinct from 'number'
 then raise exception '系统配置无效'; end if;
 if config->>'default_language' not in ('zh-CN','en','es') then
  raise exception '系统配置无效';
 end if;
 foreach k in array array['system_name_zh','system_name_en','system_name_es',
   'unit_name_zh','unit_name_en','unit_name_es'] loop
  if jsonb_typeof(config->k) is distinct from 'string'
  or length(btrim(config->>k)) not between 1 and 80 then
   raise exception '系统配置无效';
  end if;
 end loop;
 foreach k in array array['print_title_zh','print_title_en','print_title_es',
   'plan_print_title_zh','plan_print_title_en','plan_print_title_es'] loop
  if jsonb_typeof(config->k) is distinct from 'string'
  or length(btrim(config->>k)) not between 1 and 120 then
   raise exception '系统配置无效';
  end if;
 end loop;
 select * into strict previous from public.system_settings where id=1 for update;
 update public.system_settings set
  factory_timezone=config->>'factory_timezone',
  report_page_days=(config->>'report_page_days')::integer,
  default_language=config->>'default_language',
  system_name_zh=btrim(config->>'system_name_zh'),
  system_name_en=btrim(config->>'system_name_en'),
  system_name_es=btrim(config->>'system_name_es'),
  unit_name_zh=btrim(config->>'unit_name_zh'),
  unit_name_en=btrim(config->>'unit_name_en'),
  unit_name_es=btrim(config->>'unit_name_es'),
  print_title_zh=btrim(config->>'print_title_zh'),
  print_title_en=btrim(config->>'print_title_en'),
  print_title_es=btrim(config->>'print_title_es'),
  plan_print_title_zh=btrim(config->>'plan_print_title_zh'),
  plan_print_title_en=btrim(config->>'plan_print_title_en'),
  plan_print_title_es=btrim(config->>'plan_print_title_es')
 where id=1 returning * into strict result;
 normalized:=jsonb_build_object(
  'factory_timezone',result.factory_timezone,'report_page_days',result.report_page_days,
  'default_language',result.default_language,
  'system_name_zh',result.system_name_zh,'system_name_en',result.system_name_en,
  'system_name_es',result.system_name_es,'unit_name_zh',result.unit_name_zh,
  'unit_name_en',result.unit_name_en,'unit_name_es',result.unit_name_es,
  'print_title_zh',result.print_title_zh,'print_title_en',result.print_title_en,
  'print_title_es',result.print_title_es,'plan_print_title_zh',result.plan_print_title_zh,
  'plan_print_title_en',result.plan_print_title_en,'plan_print_title_es',result.plan_print_title_es);
 select coalesce(array_agg(key order by ord),'{}'::text[]) into changed
 from unnest(array['factory_timezone','report_page_days','default_language',
   'system_name_zh','system_name_en','system_name_es','unit_name_zh','unit_name_en','unit_name_es',
   'print_title_zh','print_title_en','print_title_es',
   'plan_print_title_zh','plan_print_title_en','plan_print_title_es']) with ordinality as keys(key,ord)
 where to_jsonb(previous)->key is distinct from normalized->key;
 if cardinality(changed)>0 then
  perform acf_private.log_management(gen_random_uuid(),'config_update',null,null,'[]',
   array_to_string(changed,','),0);
 end if;
 return result;
exception when data_exception then raise exception '系统配置无效';
end $save$;
revoke all on function public.save_system_configuration(jsonb) from public,anon,authenticated;
grant execute on function public.save_system_configuration(jsonb) to authenticated;

commit;
