-- Forward-only publication document layout. Existing versions and content are untouched.
-- Legacy arrangement title NULL and old multi-item rows remain valid/readable.
begin;
alter table public.publication_drafts drop constraint publication_drafts_check;
alter table public.publication_drafts add constraint publication_drafts_check
 check(
  (kind='arrangement' and period_start is not null and period_end is not null
   and period_end>=period_start and (title is null or length(btrim(title))>0))
  or
  (kind='notice' and period_start is null and period_end is null)
 );
create or replace function acf_private.publication_content(kind text, payload jsonb)
returns table(period_start date,period_end date,title text,items jsonb)
language plpgsql immutable set search_path='' as $$
declare raw jsonb; cleaned jsonb;
begin
 if kind is null or kind not in ('arrangement','notice') or payload is null or jsonb_typeof(payload)<>'object' then
  raise exception '发布内容无效';
 end if;
 raw:=payload->'items';
 if raw is null or jsonb_typeof(raw)<>'array' then raise exception '发布内容无效'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('content',btrim(e.value->>'content')) order by e.ord),'[]'::jsonb) into cleaned
 from jsonb_array_elements(raw) with ordinality e(value,ord)
 where jsonb_typeof(e.value)='object' and jsonb_typeof(e.value->'content')='string' and length(btrim(e.value->>'content'))>0;
 if jsonb_array_length(cleaned)<>jsonb_array_length(raw) or jsonb_array_length(cleaned)=0 then
  raise exception '发布内容无效';
 end if;
 if kind='arrangement' then
  period_start:=(payload->>'period_start')::date;
  period_end:=(payload->>'period_end')::date;
  if period_start is null or period_end is null or period_end<period_start then raise exception '发布内容无效'; end if;
  title:=nullif(btrim(coalesce(payload->>'title','')),'');
  -- Old cached PWA clients and historic drafts still send title NULL and
  -- sometimes multiple items; accept those unchanged while the new editor
  -- requires a title and writes exactly one body item.
  if title is not null and jsonb_array_length(cleaned)<>1 then
   raise exception '发布内容无效';
  end if;
 else
  period_start:=null; period_end:=null;
  title:=nullif(btrim(coalesce(payload->>'title','')),'');
  if title is null or jsonb_array_length(cleaned)<>1 then raise exception '发布内容无效'; end if;
 end if;
 items:=cleaned;
 return next;
end $$;
-- Each explicit save now creates its own arrangement draft, even with identical dates,
-- title and audience. The existing four-argument receipt wrapper still deduplicates
-- retry of the SAME request_id, not separate saves.
create or replace function public.save_publication_draft(kind text,payload jsonb,recipients uuid[])
returns uuid language plpgsql security definer set search_path='' as $save$
declare c record; wanted uuid[]; result uuid;
begin
 perform acf_private.check_generation();
 if auth.uid() is null or not acf_private.can_publish(save_publication_draft.kind)
 then raise exception '没有发布权限'; end if;
 select * into strict c from acf_private.publication_content(save_publication_draft.kind,payload);
 select coalesce(array_agg(distinct r order by r),'{}') into wanted
 from unnest(coalesce(recipients,'{}')) r where r is not null;
 insert into public.publication_drafts(author_id,kind,period_start,period_end,title,items,recipients)
 values(auth.uid(),save_publication_draft.kind,c.period_start,c.period_end,c.title,c.items,wanted)
 returning id into result;
 return result;
end $save$;
revoke all on function public.save_publication_draft(text,jsonb,uuid[]) from public,anon;
grant execute on function public.save_publication_draft(text,jsonb,uuid[]) to authenticated;
-- Full/business backup preflight must accept titled arrangements as well as historical
-- NULL-title arrangements; otherwise valid new backups could never be restored.
create or replace function acf_private.validate_backup_publications(business jsonb)
returns void language plpgsql stable set search_path='' as $publications$
declare item jsonb;
 d public.publication_drafts%rowtype; pub public.publications%rowtype;
 v public.publication_versions%rowtype; r public.publication_recipients%rowtype;
 rd public.publication_reads%rowtype; h public.publication_hides%rowtype;
 a acf_private.publication_audit%rowtype;
begin
 for item in select value from jsonb_array_elements(business->'publication_drafts') loop
  d:=jsonb_populate_record(null::public.publication_drafts,item);
  if d.id is null or d.author_id is null or d.kind is null or d.kind not in ('arrangement','notice')
   or d.change_token is null or d.created_at is null or d.updated_at is null
   or d.recipients is null or array_position(d.recipients,null) is not null
   or jsonb_typeof(item->'recipients') is distinct from 'array'
   or ((d.kind='arrangement' and (d.period_start is null or d.period_end is null or d.period_end<d.period_start or (d.title is not null and length(btrim(d.title))=0)))
    or (d.kind='notice' and (d.period_start is not null or d.period_end is not null
        or d.title is null or length(btrim(d.title))=0)))
  then raise exception '备份数据结构无效';end if;
  perform acf_private.validate_backup_plan_items(d.items);
  if jsonb_array_length(d.items)=0 or (d.kind='notice' and jsonb_array_length(d.items)<>1)
  then raise exception '备份数据结构无效';end if;
 end loop;
 for item in select value from jsonb_array_elements(business->'publications') loop
  pub:=jsonb_populate_record(null::public.publications,item);
  if pub.id is null or pub.kind is null or pub.kind not in ('arrangement','notice')
   or pub.status is null or pub.status not in ('published','revoked')
   or pub.current_version is null or pub.current_version<1
   or jsonb_typeof(item->'current_version') is distinct from 'number'
   or pub.original_publisher is null or pub.published_at is null or pub.change_token is null
   or ((pub.status='published' and (pub.revoked_at is not null or pub.revoked_by is not null))
    or (pub.status='revoked' and (pub.revoked_at is null or pub.revoked_by is null)))
  then raise exception '备份数据结构无效';end if;
 end loop;
 for item in select value from jsonb_array_elements(business->'publication_versions') loop
  v:=jsonb_populate_record(null::public.publication_versions,item);
  if v.publication_id is null or v.version is null or v.version<1
   or jsonb_typeof(item->'version') is distinct from 'number'
   or v.recorded_by is null or v.recorded_at is null
   or ((v.period_start is null) <> (v.period_end is null))
   or (v.period_start is not null and v.period_end<v.period_start)
   or (v.title is not null and length(btrim(v.title))=0)
  then raise exception '备份数据结构无效';end if;
  perform acf_private.validate_backup_plan_items(v.items);
  if jsonb_array_length(v.items)=0 then raise exception '备份数据结构无效';end if;
 end loop;
 for item in select value from jsonb_array_elements(business->'publication_recipients') loop
  r:=jsonb_populate_record(null::public.publication_recipients,item);
  if r.publication_id is null or r.recipient_id is null or r.added_by is null or r.added_at is null
   or ((r.removed_at is null) <> (r.removed_by is null))
  then raise exception '备份数据结构无效';end if;
 end loop;
 for item in select value from jsonb_array_elements(business->'publication_reads') loop
  rd:=jsonb_populate_record(null::public.publication_reads,item);
  if rd.publication_id is null or rd.recipient_id is null or rd.version is null or rd.version<1
   or jsonb_typeof(item->'version') is distinct from 'number' or rd.read_at is null
  then raise exception '备份数据结构无效';end if;
 end loop;
 for item in select value from jsonb_array_elements(business->'publication_hides') loop
  h:=jsonb_populate_record(null::public.publication_hides,item);
  if h.publication_id is null or h.recipient_id is null or h.version is null or h.version<1
   or jsonb_typeof(item->'version') is distinct from 'number' or h.hidden_at is null
  then raise exception '备份数据结构无效';end if;
 end loop;
 for item in select value from jsonb_array_elements(business->'publication_audit') loop
  a:=jsonb_populate_record(null::acf_private.publication_audit,item);
  if a.id is null or a.id<1 or jsonb_typeof(item->'id') is distinct from 'number'
   or a.publication_id is null or a.kind is null or a.kind not in ('arrangement','notice')
   or a.action is null or a.action not in ('publish','update_content','update_recipients','revoke')
   or a.version is null or a.version<1 or jsonb_typeof(item->'version') is distinct from 'number'
   or a.original_publisher is null or a.actor is null or a.created_at is null
   or a.recipients is null or array_position(a.recipients,null) is not null
   or jsonb_typeof(item->'recipients') is distinct from 'array'
  then raise exception '备份数据结构无效';end if;
 end loop;
exception when data_exception then raise exception '备份数据结构无效';
end $publications$;
commit;
