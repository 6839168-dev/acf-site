alter function public.assign_report_tasks(uuid,date[],text) set schema acf_private;
revoke all on function acf_private.assign_report_tasks(uuid,date[],text) from public,anon,authenticated;
create function public.task_recipients() returns table(employee_id uuid,display_name text)
language sql stable security definer set search_path='' as $$
 select p.id,p.display_name from public.profiles p where p.active and not p.is_admin and p.id<>auth.uid()
 and acf_private.report_access('can_assign_tasks',p.id)
$$;
create function public.assign_team_tasks(employees uuid[],dates date[],reason text) returns void
language plpgsql security definer set search_path='' as $$
declare employee uuid;
begin
 if coalesce(cardinality(employees),0)=0 or array_position(employees,null) is not null then raise exception '请选择员工';end if;
 for employee in select distinct e from unnest(employees) e order by e loop
  perform 1 from public.profiles p where p.id=employee and p.active and not p.is_admin for share;
  if not found then raise exception '员工已停用或不可选择';end if;
  perform acf_private.assign_report_tasks(employee,dates,reason);
 end loop;
end $$;
revoke all on function public.task_recipients(),public.assign_team_tasks(uuid[],date[],text) from public,anon;
grant execute on function public.task_recipients(),public.assign_team_tasks(uuid[],date[],text) to authenticated;

create function public.assign_report_tasks(employee uuid,dates date[],reason text) returns void
language sql security definer set search_path='' as $$
 select public.assign_team_tasks(array[employee],dates,reason)
$$;
revoke all on function public.assign_report_tasks(uuid,date[],text) from public,anon;
grant execute on function public.assign_report_tasks(uuid,date[],text) to authenticated;
