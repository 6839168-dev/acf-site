create function acf_private.same_report_item(a jsonb,b jsonb) returns boolean
language sql immutable strict set search_path='' as $$
  select case when a ? 'item_id' and b ? 'item_id' then a->>'item_id'=b->>'item_id'
              else (a-'item_id')=(b-'item_id') end
$$;
revoke all on function acf_private.same_report_item(jsonb,jsonb) from public,anon,authenticated;

-- A purge operates only on explicitly selected or expired recycle entries.
-- Existing records are not rewritten when this migration is installed.
create function acf_private.without_purged_items(snapshot jsonb, removed jsonb)
returns jsonb language sql immutable strict set search_path='' as $$
  select coalesce(jsonb_agg(e.item order by e.pos),'[]'::jsonb)
  from jsonb_array_elements(snapshot) with ordinality e(item,pos)
  where not exists(select from jsonb_array_elements(removed) r(item) where acf_private.same_report_item(r.item,e.item))
$$;
revoke all on function acf_private.without_purged_items(jsonb,jsonb) from public,anon,authenticated;

create or replace function acf_private.purge_entries(ids uuid[],operation text)
returns integer language plpgsql set search_path='' as $$
declare candidate record; entry public.report_recycle_bin; head public.report_versions;
        removed jsonb; batch uuid:=gen_random_uuid(); n integer:=0;
begin
  for candidate in select id,user_id from public.report_recycle_bin where id=any(ids)
                   order by user_id,work_date,deletion_revision loop
    perform 1 from public.profiles where id=candidate.user_id for update;
    delete from public.report_recycle_bin where id=candidate.id returning * into entry;
    if not found then continue; end if;
    select * into strict head from public.report_versions
    where user_id=entry.user_id and work_date=entry.work_date order by revision desc limit 1;
    -- Identical items still present in the live report or another recoverable entry
    -- remain valid. The last purge of those entries can remove their history.
    select coalesce(jsonb_agg(item),'[]') into removed from jsonb_array_elements(entry.items) item
    where not exists(select from jsonb_array_elements(head.items) live where acf_private.same_report_item(live,item))
      and not exists(select from public.report_recycle_bin b cross join lateral jsonb_array_elements(b.items) other
                     where b.user_id=entry.user_id and b.work_date=entry.work_date and acf_private.same_report_item(other,item));
    if removed<>'[]'::jsonb then
      update public.report_versions v set items=acf_private.without_purged_items(v.items,removed)
      where v.user_id=entry.user_id and v.work_date=entry.work_date and v.revision<head.revision
        and exists(select from jsonb_array_elements(v.items) x join jsonb_array_elements(removed) y on acf_private.same_report_item(x,y));
      update public.report_requests r set items=acf_private.without_purged_items(r.items,removed),
        status=case when r.status='pending' then 'cancelled' else r.status end,
        cancellation_reason=case when r.status='pending' then '关联项目已永久删除，请重新核对报表' else r.cancellation_reason end,
        reviewed_at=case when r.status='pending' then now() else r.reviewed_at end,
        reviewed_by=case when r.status='pending' then auth.uid() else r.reviewed_by end
      where r.user_id=entry.user_id and r.work_date=entry.work_date
        and exists(select from jsonb_array_elements(r.items) x join jsonb_array_elements(removed) y on acf_private.same_report_item(x,y));
    end if;
    -- When the date has no live or recoverable report, no earlier version
    -- is needed for reconstruction. Include rewritten items and old requests,
    -- even if their text never matched the final recycle entry. Keep newer
    -- independent submissions, including a pending first revision.
    if head.items='[]'::jsonb and not exists (
      select from public.report_recycle_bin b
      where b.user_id=entry.user_id and b.work_date=entry.work_date
    ) then
      update public.report_versions v set items='[]'::jsonb
      where v.user_id=entry.user_id and v.work_date=entry.work_date
        and v.revision<head.revision and v.items<>'[]'::jsonb;
      update public.report_requests r set items='[]'::jsonb
      where r.user_id=entry.user_id and r.work_date=entry.work_date
        and r.status<>'pending' and r.requested_at<=head.submitted_at
        and r.items<>'[]'::jsonb;
    end if;
    perform acf_private.log_management(batch,operation,entry.user_id,entry.work_date,entry.items,null);
    n=n+1;
  end loop;
  return n;
end $$;
