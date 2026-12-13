alter table public.profiles add column can_set_deadline boolean not null default false,add column can_edit_catalog boolean not null default false;
alter table acf_private.report_grants drop constraint report_grants_permission_check;
alter table acf_private.report_grants add check(permission in ('can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog'));
create or replace function acf_private.sync_leader_grants() returns trigger language plpgsql security definer set search_path='' as $$
declare k text; root uuid;
begin
 select user_id into root from acf_private.system_owner;
 foreach k in array array['can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog'] loop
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
 can_export_reports,can_approve_reports,can_assign_tasks,can_manage_reports,can_rename_accounts,can_rename_employees,can_reset_passwords,can_restore_reports,can_set_deadline,can_edit_catalog on public.profiles
 for each row execute function acf_private.sync_leader_grants();
create or replace function public.save_report_template(target_role text,selected text[]) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not public.is_system_owner() or target_role not in ('employee','leader') or selected is null or
 array_position(selected,null) is not null or not(selected <@ case when target_role='employee'
 then array['can_write'] else array['can_write','can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog'] end)
 then raise exception '权限模板无效或无权保存'; end if;
 update acf_private.report_templates set permissions=selected where role_name=target_role;
end $$;


create or replace function public.set_report_delegation(recipient uuid,subject uuid,capability text,enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
declare source uuid;
begin
 if not acf_private.allowed('leader') or recipient=auth.uid() or (case when capability in ('can_set_deadline','can_edit_catalog') then recipient is distinct from subject else recipient=subject end) or enabled is null then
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

create function acf_private.settings_access(capability text) returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.allowed('admin') or (acf_private.allowed('active') and exists(
 select from acf_private.report_grants g where g.holder=auth.uid() and g.permission=capability and g.revoked_at is null
 and (g.parent_id is null or (g.employee=auth.uid() and exists(select from acf_private.report_grants p where p.id=g.parent_id and p.revoked_at is null)))))
$$;
create function public.set_factory_deadline(days integer) returns public.system_settings language plpgsql security definer set search_path='' as $$
declare result public.system_settings;
begin
 if not acf_private.settings_access('can_set_deadline') then raise exception '无权设置提交期限';end if;
 update public.system_settings set submission_deadline_days=days where id=1 returning * into strict result;
 return result;
end $$;
create function public.save_catalog_choices(kind text,previous text[],previous_inactive text[],choices text[],inactive text[])
returns public.system_settings language plpgsql security definer set search_path='' as $$
declare result public.system_settings; all_values text[]=choices||inactive;
begin
 if not acf_private.settings_access('can_edit_catalog') or kind not in ('areas','lines','quick_words') or kind is null
 or choices is null or inactive is null or exists(select from unnest(all_values) v where v is null or length(trim(v)) not between 1 and 100)
 or previous is null or previous_inactive is null or not ((previous||previous_inactive) <@ all_values)
 or cardinality(choices)>(case when kind='quick_words' then 60 else 100 end)
 or (select count(distinct v) from unnest(all_values) v)<>cardinality(all_values)
 then raise exception '无权保存或选项无效';end if;
 execute format('update public.system_settings set %I=$1,%I=$2 where id=1 and %I=$3 and %I=$4 returning *',
 kind,'inactive_'||kind,kind,'inactive_'||kind) into result using choices,inactive,previous,previous_inactive;
 if result.id is null then raise exception '资料已变化，请刷新后重新核对';end if;
 return result;
end $$;
revoke all on function acf_private.settings_access(text),public.set_factory_deadline(integer),public.save_catalog_choices(text,text[],text[],text[],text[]) from public,anon,authenticated;
grant execute on function public.set_factory_deadline(integer),public.save_catalog_choices(text,text[],text[],text[],text[]) to authenticated;
create or replace function public.catalog_references(kind text, label text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare field text; pattern jsonb;
begin
 if not acf_private.settings_access('can_edit_catalog') or kind not in ('areas','lines','quick_words') or nullif(trim(label),'') is null
 then raise exception '无法检查该资料'; end if;
 if kind='quick_words' then return jsonb_build_object('text_only',true); end if;
 field=case when kind='areas' then 'area' else 'line' end;
 pattern=jsonb_build_array(jsonb_build_object(field,label));
 return jsonb_build_object(
  'drafts',(select count(*) from public.work_drafts d where case when kind='areas' then d.area else d.line end=label),
  'reports',(select count(*) from public.work_reports where items @> pattern),
  'versions',(select count(*) from public.report_versions where items @> pattern),
  'requests',(select count(*) from public.report_requests where items @> pattern),
  'recycled',(select count(*) from public.report_recycle_bin where items @> pattern));
end $$;
create or replace function public.remove_inactive_catalog_value(kind text,label text) returns void
language plpgsql security definer set search_path='' as $$
declare impact jsonb; matched integer;
begin
 if not acf_private.settings_access('can_edit_catalog') then raise exception '需要基础资料管理权限'; end if;
 perform 1 from public.system_settings where id=1 for update;
 impact=public.catalog_references(kind,label);
 if exists(select from jsonb_each(impact) e where e.key<>'text_only' and (e.value::text)::int>0)
 then raise exception '仍有业务记录引用，请保留停用状态'; end if;
 update public.system_settings set
 inactive_areas=case when kind='areas' then array_remove(inactive_areas,label) else inactive_areas end,
 inactive_lines=case when kind='lines' then array_remove(inactive_lines,label) else inactive_lines end,
 inactive_quick_words=case when kind='quick_words' then array_remove(inactive_quick_words,label) else inactive_quick_words end
 where id=1 and label=any(case kind when 'areas' then inactive_areas when 'lines' then inactive_lines else inactive_quick_words end);
 get diagnostics matched=row_count;
 if matched<>1 then raise exception '资料已变动，请刷新'; end if;
end $$;
revoke all on function public.catalog_references(text,text),public.remove_inactive_catalog_value(text,text) from public,anon;
grant execute on function public.catalog_references(text,text),public.remove_inactive_catalog_value(text,text) to authenticated;
