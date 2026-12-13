alter table public.profiles add column can_export_reports boolean not null default false,
 add column can_assign_tasks boolean not null default false;
update public.profiles set can_export_reports=can_view_team_reports,can_assign_tasks=can_approve_reports where is_leader;

create table acf_private.report_grants(
 id uuid primary key default gen_random_uuid(),
 parent_id uuid references acf_private.report_grants,
 giver uuid references public.profiles,
 holder uuid not null references public.profiles,
 permission text not null check(permission in ('can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports')),
 employee uuid references public.profiles,
 granted_at timestamptz not null default clock_timestamp(), revoked_at timestamptz,
 check((parent_id is null)=(employee is null))
);
create unique index active_leader_source on acf_private.report_grants(holder,permission)
 where revoked_at is null and parent_id is null;
create unique index active_employee_source on acf_private.report_grants(parent_id,holder,employee)
 where revoked_at is null and parent_id is not null;
revoke all on acf_private.report_grants from public,anon,authenticated;

create function acf_private.sync_leader_grants() returns trigger language plpgsql security definer set search_path='' as $$
declare k text; root uuid;
begin
 select user_id into root from acf_private.system_owner;
 foreach k in array array['can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports'] loop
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
create trigger sync_leader_grants after insert or update of active,is_leader,can_view_team_reports,
 can_export_reports,can_approve_reports,can_assign_tasks,can_manage_reports on public.profiles
 for each row execute function acf_private.sync_leader_grants();
insert into acf_private.report_grants(holder,permission,giver)
 select p.id,k,(select user_id from acf_private.system_owner) from public.profiles p
 cross join unnest(array['can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports']) k
 where p.active and p.is_leader and (to_jsonb(p)->>k)::boolean;

create function acf_private.end_team_grants() returns trigger language plpgsql security definer set search_path='' as $$
begin
 update acf_private.report_grants set revoked_at=clock_timestamp() where giver=old.leader_id and
 (holder=old.employee_id or employee=old.employee_id) and parent_id is not null and revoked_at is null;
 return null;
end $$;
create trigger end_team_grants after delete or update on public.team_members
 for each row execute function acf_private.end_team_grants();

create function public.set_report_delegation(recipient uuid,subject uuid,capability text,enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
declare source uuid;
begin
 if not acf_private.allowed('leader') or recipient=auth.uid() or recipient=subject or enabled is null then
   raise exception '请选择管理范围内的授权人员及报表所属员工'; end if;
 perform 1 from public.team_members where leader_id=auth.uid() and employee_id in(recipient,subject)
   order by employee_id for share;
 if (select count(*) from public.team_members where leader_id=auth.uid() and employee_id in(recipient,subject))<>2 then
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
create function acf_private.report_access(capability text,subject uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select acf_private.allowed('admin') or (acf_private.allowed('active') and exists(
 select from acf_private.report_grants g where g.holder=auth.uid() and g.permission=capability
 and g.revoked_at is null and ((g.parent_id is null and exists(select from public.team_members t
 where t.leader_id=auth.uid() and t.employee_id=subject)) or
 (g.parent_id is not null and g.employee=subject and exists(select from acf_private.report_grants p
 where p.id=g.parent_id and p.revoked_at is null)))))
$$;
create or replace function acf_private.can_review(employee uuid) returns boolean language sql stable security definer set search_path='' as $$
 select employee<>auth.uid() and acf_private.report_access('can_approve_reports',employee)
$$;
create or replace function acf_private.can_manage_reports(employee uuid) returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.report_access('can_manage_reports',employee)
$$;
alter policy version_read on public.report_versions using(acf_private.allowed('active') and
 (user_id=auth.uid() or acf_private.report_access('can_view_team_reports',user_id)));
create policy delegated_profile_names on public.profiles for select to authenticated using (
 exists(select from unnest(array['can_view_team_reports','can_approve_reports','can_assign_tasks','can_manage_reports']) k
 where acf_private.report_access(k,id)));
create function public.my_report_capabilities() returns setof text language sql stable security definer set search_path='' as $$
 select distinct permission from acf_private.report_grants where holder=auth.uid() and revoked_at is null and acf_private.allowed('active')
$$;
create function public.exportable_work_reports() returns setof public.work_reports language sql stable security definer set search_path='' as $$
 select r.* from public.work_reports r where acf_private.report_access('can_view_team_reports',r.user_id)
 and acf_private.report_access('can_export_reports',r.user_id)
$$;
create function public.sent_report_grants() returns table(recipient uuid,subject uuid,capability text)
language sql stable security definer set search_path='' as $$
 select holder,employee,permission from acf_private.report_grants where giver=auth.uid()
 and parent_id is not null and revoked_at is null and acf_private.allowed('leader')
$$;
revoke all on function acf_private.sync_leader_grants(),acf_private.end_team_grants(),acf_private.report_access(text,uuid),
 public.set_report_delegation(uuid,uuid,text,boolean),public.my_report_capabilities(),
 public.exportable_work_reports(),public.sent_report_grants() from public,anon,authenticated;
grant execute on function acf_private.report_access(text,uuid),public.set_report_delegation(uuid,uuid,text,boolean),
 public.my_report_capabilities(),public.exportable_work_reports(),public.sent_report_grants() to authenticated;
create or replace function public.assign_report_tasks(employee uuid, dates date[], reason text)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform acf_private.check_generation();
  if employee=auth.uid() or not acf_private.report_access('can_assign_tasks',employee) or coalesce(cardinality(dates),0)=0
     or exists(select from unnest(dates) d where d is null or d>acf_private.factory_today())
  then raise exception '无法发送该任务'; end if;
  insert into public.report_tasks(user_id,work_date,requested_by,reason,task_type)
  select distinct employee,d,auth.uid(),nullif(trim(reason),''),
    case when exists(select from public.work_reports where user_id=employee and work_date=d)
         then 'revision' else 'late_submission' end
    from unnest(dates) d
  on conflict(user_id,work_date) where completed_at is null do nothing;
end $$;

create or replace function public.cancel_report_task(task_id uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform acf_private.check_generation();
  update public.report_tasks set cancelled_at=now(),completed_at=now()
  where id=task_id and completed_at is null and acf_private.report_access('can_assign_tasks',user_id)
    and (requested_by=auth.uid() or acf_private.allowed('admin'));
  if not found then raise exception '任务已结束或无权取消'; end if;
end $$;

alter policy task_read on public.report_tasks using(acf_private.allowed('active') and
 (user_id=auth.uid() or acf_private.can_review(user_id) or acf_private.report_access('can_assign_tasks',user_id)));

create table acf_private.report_templates(
 role_name text primary key check(role_name in ('employee','leader')),
 permissions text[] not null
);
insert into acf_private.report_templates values ('employee',array['can_write']),
 ('leader',array['can_write','can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks']);
revoke all on acf_private.report_templates from public,anon,authenticated;
create function public.report_permission_template(target_role text) returns text[]
language sql stable security definer set search_path='' as $$
 select permissions from acf_private.report_templates where role_name=target_role and acf_private.allowed('admin')
$$;
create function public.save_report_template(target_role text,selected text[]) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not public.is_system_owner() or target_role not in ('employee','leader') or selected is null or
 array_position(selected,null) is not null or not(selected <@ case when target_role='employee'
 then array['can_write'] else array['can_write','can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports'] end)
 then raise exception '权限模板无效或无权保存'; end if;
 update acf_private.report_templates set permissions=selected where role_name=target_role;
end $$;
create function acf_private.employee_write_default() returns boolean language sql stable security definer set search_path='' as $$
 select 'can_write'=any(permissions) from acf_private.report_templates where role_name='employee'
$$;
alter table public.profiles alter column can_write set default acf_private.employee_write_default();
revoke all on function public.report_permission_template(text),public.save_report_template(text,text[]),
 acf_private.employee_write_default() from public,anon,authenticated;
grant execute on function public.report_permission_template(text),public.save_report_template(text,text[]),
 acf_private.employee_write_default() to authenticated;
grant execute on function acf_private.employee_write_default() to service_role;

-- Keep disabled values available to historical reports, and publish only active
-- choices through the existing arrays consumed by the entry form.
alter table public.system_settings add column inactive_quick_words text[] not null default '{}',
 add column inactive_areas text[] not null default '{}',add column inactive_lines text[] not null default '{}';
create or replace function public.submit_work_reports(tokens uuid[]) returns void language plpgsql security definer set search_path='' as $$
declare batch record; current_report public.report_versions; deadline integer; factory_date date;
begin
 perform acf_private.check_generation();
 if not acf_private.allowed('write') or coalesce(cardinality(tokens),0)=0 then raise exception '没有可提交的草稿'; end if;
 perform 1 from public.profiles where id=auth.uid() for update;
 select submission_deadline_days,acf_private.factory_today() into deadline,factory_date from public.system_settings where id=1 for share;
 for batch in select (entry->>'work_date')::date work_date,jsonb_agg(entry->'item' order by pos) items
  from jsonb_array_elements(acf_private.take_drafts(tokens,null)) with ordinality as entries(entry,pos) group by 1 loop
  if batch.work_date>factory_date or batch.work_date<=factory_date-deadline then raise exception '日期已超出提交期限'; end if;
  select * into current_report from public.report_versions where user_id=auth.uid() and work_date=batch.work_date order by revision desc limit 1;
  insert into public.report_versions values(auth.uid(),batch.work_date,coalesce(current_report.revision,0)+1,coalesce(current_report.items,'[]')||batch.items,now(),auth.uid());
   perform acf_private.cancel_conflicts(auth.uid(),batch.work_date,'正式报表已有新项目，请打开最新报表并重新核对申请');
 end loop;
end $$;

