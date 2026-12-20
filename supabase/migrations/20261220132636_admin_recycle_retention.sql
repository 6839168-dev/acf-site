CREATE OR REPLACE FUNCTION acf_private.operation_allowed(capability text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select coalesce((select p.active and acf_private.owner_session_current() and (
 acf_private.fixed_operation(case when exists(select 1 from acf_private.system_owner o where o.user_id=p.id) then 'admin' when p.is_leader then 'leader' else 'employee' end,capability)
 or (capability not in ('can_purge_reports','can_restore_reports','can_clean_test_data','can_retire_accounts',
      'can_rename_accounts','can_rename_employees','can_reset_passwords','can_set_employee_status')
     and exists(select 1 from acf_private.operation_grants g where g.holder=p.id and g.permission=capability)))
 from public.profiles p where p.id=auth.uid()),false)
$function$;

CREATE OR REPLACE FUNCTION public.publication_recycle(kind text)
 RETURNS TABLE(id uuid, title text, period_start date, period_end date, items jsonb, publisher_name text, revoked_at timestamp with time zone, change_token uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select p.id,v.title,v.period_start,v.period_end,v.items,coalesce(pr.display_name,''),p.revoked_at,p.change_token
 from public.publications p join public.publication_versions v on v.publication_id=p.id and v.version=p.current_version
 left join public.profiles pr on pr.id=p.original_publisher
 where auth.uid() is not null and p.kind=publication_recycle.kind and p.status='revoked'
 and acf_private.allowed('admin')
 order by p.revoked_at desc,p.id
$function$;

CREATE OR REPLACE FUNCTION acf_private.purge_expired_plans()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin return 0; end
$function$;

CREATE OR REPLACE FUNCTION acf_private.purge_expired_reports()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin return 0; end
$function$;

CREATE OR REPLACE FUNCTION public.purgeable_plan_recycle_entries()
 RETURNS TABLE(id uuid, user_id uuid, employee_name text, period_start date, period_end date, items jsonb, deleted_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select b.id,b.user_id,p.display_name,b.period_start,b.period_end,b.items,b.deleted_at
 from public.plan_recycle_bin b join public.profiles p on p.id=b.user_id
 where acf_private.report_access('can_purge_reports',b.user_id)

$function$;

CREATE OR REPLACE FUNCTION public.purgeable_recycle_entries()
 RETURNS TABLE(id uuid, user_id uuid, employee_name text, work_date date, items jsonb, deleted_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select b.id,b.user_id,p.display_name,b.work_date,b.items,b.deleted_at from public.report_recycle_bin b join public.profiles p on p.id=b.user_id where acf_private.report_access('can_purge_reports',b.user_id)

$function$;

CREATE OR REPLACE FUNCTION public.restore_current_plan(entry_id uuid)
 RETURNS SETOF plan_versions
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select latest.* from public.plan_recycle_bin b
 join lateral (
  select distinct on (v.period_start,v.period_end) v.* from public.plan_versions v
  where v.user_id=b.user_id and v.period_start=b.period_start and v.period_end=b.period_end
  order by v.period_start,v.period_end,v.revision desc
 ) latest on latest.items<>'[]'::jsonb
 where b.id=entry_id
 and acf_private.report_access('can_restore_reports',b.user_id)
$function$;

CREATE OR REPLACE FUNCTION public.restore_current_report(entry_id uuid)
 RETURNS SETOF work_reports
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select r.* from public.report_recycle_bin b join public.work_reports r using(user_id,work_date)
 where b.id=entry_id and acf_private.report_access('can_restore_reports',b.user_id)
$function$;

CREATE OR REPLACE FUNCTION public.restore_plan_reports(targets jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare target record; entry public.plan_recycle_bin; head public.plan_versions; restored jsonb; combined jsonb; batch uuid:=gen_random_uuid();
begin
 perform acf_private.check_generation();
 if jsonb_typeof(targets) is distinct from 'array' or jsonb_array_length(targets)=0 then raise exception '请选择回收记录';end if;
 for target in select t.* from jsonb_to_recordset(targets)t(id uuid,expected_revision integer,positions integer[])
  left join public.plan_recycle_bin b on b.id=t.id
  order by b.user_id,b.period_start,b.period_end,b.deletion_revision desc loop
  select * into entry from public.plan_recycle_bin where id=target.id;
  if not found or not acf_private.report_access('can_restore_reports',entry.user_id) then raise exception '无权恢复或记录已失效';end if;
  perform pg_advisory_xact_lock(hashtextextended('plan:'||entry.user_id::text,0));
  perform 1 from public.profiles where id=entry.user_id for update;
  select * into entry from public.plan_recycle_bin where id=target.id for update;
  if not found then raise exception '回收记录已处理';end if;
  select * into strict head from public.plan_versions
   where user_id=entry.user_id and period_start=entry.period_start and period_end=entry.period_end
   order by revision desc limit 1;
  if head.revision=entry.deletion_revision and target.positions is null then
   select items into strict combined from public.plan_versions
    where user_id=entry.user_id and period_start=entry.period_start and period_end=entry.period_end
    and revision=entry.deletion_revision-1;
   restored=entry.items;
  else
   if target.expected_revision is distinct from (case when head.items='[]'::jsonb then 0 else head.revision end)
    or coalesce(cardinality(target.positions),0)=0
   then raise exception '恢复冲突：该计划已有变动，请核对当前计划及回收内容';end if;
   select jsonb_agg(item order by pos) into restored
    from jsonb_array_elements(entry.items) with ordinality e(item,pos)
    where (pos-1)::integer=any(target.positions);
   if coalesce(jsonb_array_length(restored),0)<>cardinality(target.positions)
    or exists(select from jsonb_array_elements(restored) r where head.items @> jsonb_build_array(r))
   then raise exception '所选项目已存在或已变化，请重新核对';end if;
   combined=head.items||restored;
  end if;
  insert into public.plan_versions(user_id,period_start,period_end,revision,items,recorded_by)
  values(entry.user_id,entry.period_start,entry.period_end,head.revision+1,combined,auth.uid());
  if target.positions is not null and cardinality(target.positions)<jsonb_array_length(entry.items) then
   update public.plan_recycle_bin
    set items=(select jsonb_agg(item order by pos) from jsonb_array_elements(entry.items) with ordinality e(item,pos)
               where not ((pos-1)::integer=any(target.positions)))
    where id=entry.id;
  else delete from public.plan_recycle_bin where id=entry.id;end if;
  perform acf_private.cancel_plan_conflicts(entry.user_id,entry.period_start,entry.period_end);
  perform acf_private.log_management(batch,'plan_restore',entry.user_id,entry.period_start,restored,null);
 end loop;
end $function$;

CREATE OR REPLACE FUNCTION public.restore_work_reports(targets jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare target record;entry public.report_recycle_bin;head public.report_versions;restored jsonb;combined jsonb;batch uuid:=gen_random_uuid();
begin
 perform acf_private.check_generation();
 if jsonb_typeof(targets) is distinct from 'array' or jsonb_array_length(targets)=0 then raise exception '请选择回收记录';end if;
 for target in select t.* from jsonb_to_recordset(targets)t(id uuid,expected_revision integer,positions integer[]) left join public.report_recycle_bin b on b.id=t.id order by b.user_id,b.work_date,b.deletion_revision desc loop
  select * into entry from public.report_recycle_bin where id=target.id;
  if not found or not acf_private.report_access('can_restore_reports',entry.user_id) then raise exception '无权恢复或记录已失效';end if;
  perform 1 from public.profiles where id=entry.user_id for update;
  select * into entry from public.report_recycle_bin where id=target.id for update;
  if not found then raise exception '回收记录已处理';end if;
  select * into strict head from public.report_versions where user_id=entry.user_id and work_date=entry.work_date order by revision desc limit 1;
  if head.revision=entry.deletion_revision and target.positions is null then
   select items into strict combined from public.report_versions where user_id=entry.user_id and work_date=entry.work_date and revision=entry.deletion_revision-1;
   restored=entry.items;
  else
   if target.expected_revision is distinct from (case when head.items='[]' then 0 else head.revision end) or coalesce(cardinality(target.positions),0)=0 then raise exception '恢复冲突：该日期已有变动，请核对当前报表及回收内容';end if;
   select jsonb_agg(item order by pos) into restored from jsonb_array_elements(entry.items) with ordinality e(item,pos) where (pos-1)::integer=any(target.positions);
   if coalesce(jsonb_array_length(restored),0)<>cardinality(target.positions) or exists(select from jsonb_array_elements(restored)r where head.items @> jsonb_build_array(r)) then raise exception '所选项目已存在或已变化，请重新核对';end if;
   combined=head.items||restored;
  end if;
  insert into public.report_versions values(entry.user_id,entry.work_date,head.revision+1,combined,now(),auth.uid(),head.effective_submitted_at);
  if target.positions is not null and cardinality(target.positions)<jsonb_array_length(entry.items) then
   update public.report_recycle_bin set items=(select jsonb_agg(item order by pos) from jsonb_array_elements(entry.items) with ordinality e(item,pos) where not ((pos-1)::integer=any(target.positions))) where id=entry.id;
  else delete from public.report_recycle_bin where id=entry.id;end if;
  perform acf_private.cancel_conflicts(entry.user_id,entry.work_date,'管理人员已恢复报表，原申请已取消');
  perform acf_private.log_management(batch,'restore',entry.user_id,entry.work_date,restored,null);
 end loop;
end $function$;
ALTER POLICY recycle_scope ON public.report_recycle_bin USING (acf_private.allowed('admin'));
ALTER POLICY plan_recycle_scope ON public.plan_recycle_bin USING (acf_private.allowed('admin'));
select cron.unschedule(jobid) from cron.job where jobname in ('acf-expire-report-recycle-bin','acf-expire-plan-recycle-bin');
