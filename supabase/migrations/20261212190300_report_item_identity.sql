-- Give new snapshots stable identities without rewriting existing production history.
create function acf_private.tag_report_items() returns trigger
language plpgsql set search_path='' as $$
begin
  select coalesce(jsonb_agg(case when item ? 'item_id' then item
    else item || jsonb_build_object('item_id',gen_random_uuid()) end order by pos),'[]')
  into new.items from jsonb_array_elements(new.items) with ordinality t(item,pos);
  return new;
end $$;
create trigger tag_version_items before insert on public.report_versions
for each row execute function acf_private.tag_report_items();

-- A proposal may retain an identity only from its own verified base version.
-- Fresh items get their identity after validating the user's business fields.
alter function acf_private.validate_items(jsonb) rename to validate_item_fields;
create function acf_private.validate_items(items jsonb) returns void
language plpgsql set search_path='' as $$
begin
  if jsonb_typeof(items) is distinct from 'array' then raise exception '工作项目格式错误'; end if;
  perform acf_private.validate_item_fields((select coalesce(jsonb_agg(item-'item_id'),'[]')
                                           from jsonb_array_elements(items) item));
end $$;
create function acf_private.tag_requested_items() returns trigger
language plpgsql set search_path='' as $$
declare base_items jsonb;
begin
  select v.items into base_items from public.report_versions v where v.user_id=new.user_id
    and v.work_date=new.work_date and v.revision=new.base_revision;
  if exists(select from jsonb_array_elements(new.items) n where n ? 'item_id'
            and not exists(select from jsonb_array_elements(base_items) b where b->>'item_id'=n->>'item_id'))
    or exists(select from jsonb_array_elements(new.items) n where n ? 'item_id'
              group by n->>'item_id' having count(*)>1)
  then raise exception '工作项目已变化，请重新打开报表'; end if;
  select jsonb_agg(case when item ? 'item_id' then item
         else item || jsonb_build_object('item_id',gen_random_uuid()) end order by pos)
  into new.items from jsonb_array_elements(new.items) with ordinality t(item,pos);
  return new;
end $$;
create trigger tag_requested_items before insert on public.report_requests
for each row execute function acf_private.tag_requested_items();

revoke all on function acf_private.tag_report_items(),acf_private.validate_items(jsonb),
  acf_private.tag_requested_items(),acf_private.same_report_item(jsonb,jsonb) from public,anon,authenticated;
