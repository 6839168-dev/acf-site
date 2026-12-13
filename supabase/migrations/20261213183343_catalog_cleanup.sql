alter table public.profiles add column can_clean_test_data boolean not null default false;
alter table acf_private.report_grants drop constraint report_grants_permission_check;
alter table acf_private.report_grants add check(permission in ('can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports','can_create_employees','can_set_employee_status','can_clean_test_data'));
create or replace function acf_private.sync_leader_grants() returns trigger language plpgsql security definer set search_path='' as $$
declare k text; root uuid;
begin
 select user_id into root from acf_private.system_owner;
 foreach k in array array['can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports','can_create_employees','can_set_employee_status','can_clean_test_data'] loop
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
 can_export_reports,can_approve_reports,can_assign_tasks,can_manage_reports,can_rename_accounts,can_rename_employees,can_reset_passwords,can_restore_reports,can_set_deadline,can_edit_catalog,can_read_logs,can_purge_reports,can_create_employees,can_set_employee_status,can_clean_test_data on public.profiles
 for each row execute function acf_private.sync_leader_grants();
create or replace function public.save_report_template(target_role text,selected text[]) returns void
language plpgsql security definer set search_path='' as $$
begin
 if not public.is_system_owner() or target_role not in ('employee','leader') or selected is null or
 array_position(selected,null) is not null or not(selected <@ case when target_role='employee'
 then array['can_write'] else array['can_write','can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_rename_accounts','can_rename_employees','can_reset_passwords','can_restore_reports','can_set_deadline','can_edit_catalog','can_read_logs','can_purge_reports','can_create_employees','can_set_employee_status','can_clean_test_data'] end)
 then raise exception '权限模板无效或无权保存'; end if;
 update acf_private.report_templates set permissions=selected where role_name=target_role;
end $$;



create function public.cleanup_employees() returns table(employee_id uuid,display_name text)
language sql stable security definer set search_path='' as $$
 select p.id,p.display_name from public.profiles p where acf_private.report_access('can_clean_test_data',p.id)
$$;

-- Private rows contain only matching changes for one employee and factory day.
create function acf_private.cleanup_changes(employee uuid,day date,field text,label text)
returns table(source text,key text,kept jsonb,removed jsonb,stamp text)
language sql stable security definer set search_path='' as $$
 with snapshots(source,key,items,stamp) as (
 select 'versions',revision::text,items,revision::text from public.report_versions where user_id=employee and work_date=day
 union all select 'requests',id::text,items,status from public.report_requests where user_id=employee and work_date=day
 union all select 'recycled',id::text,items,deletion_revision::text from public.report_recycle_bin where user_id=employee and work_date=day
 ), identities as (
 select distinct i->>'item_id' id from snapshots cross join lateral jsonb_array_elements(items)i
 where i->>field=label and i?'item_id'
 ), classified as (
 select s.source,s.key,s.stamp,i,pos,coalesce(i->>field=label,false) or exists(select from identities where id=i->>'item_id') matched
 from snapshots s cross join lateral jsonb_array_elements(s.items) with ordinality x(i,pos)
 )
 select c.source,c.key,coalesce(jsonb_agg(i order by pos) filter(where not matched),'[]'),
 jsonb_agg(i order by pos) filter(where matched),c.stamp from classified c group by c.source,c.key,c.stamp having bool_or(matched)
 union all select 'drafts',d.id::text,'[]'::jsonb,jsonb_build_array(jsonb_build_object('hours',d.hours)),d.change_token::text from public.work_drafts d
 where d.user_id=employee and d.work_date=day and (case field when 'area' then d.area when 'line' then d.line end)=label
$$;
create function public.preview_catalog_cleanup(employee uuid,day date,field text,label text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if not acf_private.report_access('can_clean_test_data',employee) or day is null or field is null or field not in ('area','line') or nullif(trim(label),'') is null then raise exception '请选择有权管理的员工、日期及资料';end if;
 with changes as (select * from acf_private.cleanup_changes(employee,day,field,label)),
 head as (select revision from public.work_reports where user_id=employee and work_date=day)
 select jsonb_build_object('drafts',count(*) filter(where source='drafts'),'versions',count(*) filter(where source='versions'),
 'pending_cancellations',(select count(*) from public.report_requests r where r.user_id=employee and r.work_date=day and r.status='pending' and (exists(select from changes x where x.source='requests' and x.key=r.id::text) or exists(select from changes x where x.source='versions' and x.key=(select revision::text from head)))),
 'requests',count(*) filter(where source='requests'),'recycled',count(*) filter(where source='recycled'),
 'live_items',coalesce(sum(jsonb_array_length(removed)) filter(where source='versions' and key=(select revision::text from head)),0),
 'empty_report',coalesce(bool_or(source='versions' and key=(select revision::text from head) and kept='[]'),false),
 'fingerprint',md5(jsonb_build_array(employee,day,field,label,(select revision from head),(select id from public.report_requests where user_id=employee and work_date=day and status='pending'),
 jsonb_agg(to_jsonb(c) order by source,key))::text)) into result from changes c;
 return result;
end $$;

create function public.execute_catalog_cleanup(employee uuid,day date,field text,label text,fingerprint text,confirmation text)
returns void language plpgsql security definer set search_path='' as $$
declare preview jsonb; change record; batch uuid=gen_random_uuid(); live_revision integer; live_changed boolean=false;
begin
 if confirmation is distinct from '确认清理' then raise exception '需输入确认清理'; end if;
 -- Serialize with workflow RPCs, draft writes and expiry before checking the preview.
 perform 1 from acf_private.report_system_state for update;
 perform acf_private.check_generation();
 preview=public.preview_catalog_cleanup(employee,day,field,label);
 if fingerprint is distinct from preview->>'fingerprint' or (preview->>'drafts')::int+(preview->>'versions')::int+(preview->>'requests')::int+(preview->>'recycled')::int=0 then raise exception '清理范围已变化或为空，请重新预览';end if;
 select revision into live_revision from public.work_reports where user_id=employee and work_date=day;
 for change in select * from acf_private.cleanup_changes(employee,day,field,label) loop
  case change.source
  when 'drafts' then delete from public.work_drafts where id=change.key::uuid;
  when 'versions' then
   update public.report_versions set items=change.kept where user_id=employee and work_date=day and revision=change.key::integer;
   live_changed=live_changed or coalesce(change.key::integer=live_revision,false);
  when 'requests' then
   update public.report_requests set items=change.kept,status=case when status='pending' then 'cancelled' else status end,
    cancellation_reason=case when status='pending' then '关联测试资料已清理' else cancellation_reason end,
    reviewed_at=case when status='pending' then now() else reviewed_at end,reviewed_by=case when status='pending' then auth.uid() else reviewed_by end where id=change.key::uuid;
  when 'recycled' then
   if change.kept='[]' then delete from public.report_recycle_bin where id=change.key::uuid;
   else update public.report_recycle_bin set items=change.kept where id=change.key::uuid;end if;
  end case;
 end loop;
 if live_changed then
  insert into public.report_versions select user_id,work_date,revision+1,items,now(),auth.uid() from public.report_versions where user_id=employee and work_date=day and revision=live_revision;
  perform acf_private.cancel_conflicts(employee,day,'关联测试资料已清理，请核对最新报表');
 end if;
 perform acf_private.log_management(batch,'catalog_cleanup',employee,day,'[]',concat(label,' ',(preview-'fingerprint')::text),0);
 update acf_private.report_system_state set generation=gen_random_uuid();
end $$;
revoke all on function acf_private.cleanup_changes(uuid,date,text,text),public.cleanup_employees(),public.preview_catalog_cleanup(uuid,date,text,text),public.execute_catalog_cleanup(uuid,date,text,text,text,text) from public,anon,authenticated;
grant execute on function public.cleanup_employees(),public.preview_catalog_cleanup(uuid,date,text,text),public.execute_catalog_cleanup(uuid,date,text,text,text,text) to authenticated;
