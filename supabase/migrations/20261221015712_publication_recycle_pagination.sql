-- Paginate recycled publications independently of the REST row cap.
-- Clear one category atomically against the exact preview, not the loaded page.
begin;
create index if not exists publication_recycle_page_idx on public.publications(kind,revoked_at desc,id)
 where status='revoked';

create function public.publication_recycle_page(kind text,before_at timestamptz,before_id uuid)
returns table(id uuid,title text,period_start date,period_end date,items jsonb,publisher_name text,revoked_at timestamptz,change_token uuid)
language sql stable security definer set search_path='' as $$
 select p.id,v.title,v.period_start,v.period_end,v.items,coalesce(pr.display_name,''),p.revoked_at,p.change_token
 from public.publications p join public.publication_versions v on v.publication_id=p.id and v.version=p.current_version
 left join public.profiles pr on pr.id=p.original_publisher
 where auth.uid() is not null and acf_private.allowed('admin')
 and p.kind=publication_recycle_page.kind and p.status='revoked'
 and ((before_at is null and before_id is null) or
      (before_at is not null and before_id is not null and
       (p.revoked_at<before_at or (p.revoked_at=before_at and p.id>before_id))))
 order by p.revoked_at desc,p.id limit 51
$$;

-- Fixed-width UUID pairs, sorted by ID, uniquely identify the confirmed set.
create function public.publication_recycle_preview(kind text)
returns jsonb language sql stable security definer set search_path='' as $$
 select case when auth.uid() is not null and acf_private.allowed('admin')
 and publication_recycle_preview.kind in ('notice','arrangement') then
 (select jsonb_build_object('count',count(*),'token',
  encode(sha256(convert_to(coalesce(string_agg(p.id::text||p.change_token::text,'' order by p.id),''),'UTF8')),'hex'))
  from public.publications p where p.kind=publication_recycle_preview.kind and p.status='revoked') else null end
$$;

create function public.clear_publication_recycle(kind text,expected jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare ids uuid[]; tokens uuid[]; actual jsonb; n integer;
begin
 if auth.uid() is null or not acf_private.allowed('admin') or kind is null or kind not in ('notice','arrangement') then
  raise exception '无权永久删除';
 end if;
 perform acf_private.check_generation();
 -- Lock only the rows in the snapshot; a later newly revoked record is
 -- never silently included in an already confirmed deletion.
 select array_agg(p.id order by p.id),array_agg(p.change_token order by p.id),
 jsonb_build_object('count',count(*),'token',encode(sha256(convert_to(
 coalesce(string_agg(p.id::text||p.change_token::text,'' order by p.id),''),'UTF8')),'hex'))
 into ids,tokens,actual
 from (select x.id,x.change_token from public.publications x
       where x.kind=clear_publication_recycle.kind and x.status='revoked' order by x.id for update) p;
 if actual is distinct from expected then raise exception '内容已变化，请刷新后重试'; end if;
 if coalesce(cardinality(ids),0)=0 then return 0; end if;
 n:=public.purge_publications(kind,ids,tokens);
 if n<>cardinality(ids) then raise exception '内容已变化，请刷新后重试'; end if;
 return n;
end $$;
revoke all on function public.publication_recycle_page(text,timestamptz,uuid),
 public.publication_recycle_preview(text),public.clear_publication_recycle(text,jsonb) from public,anon,authenticated;
grant execute on function public.publication_recycle_page(text,timestamptz,uuid),
 public.publication_recycle_preview(text),public.clear_publication_recycle(text,jsonb) to authenticated;
commit;
