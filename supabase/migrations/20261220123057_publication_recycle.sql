create or replace function public.publication_recycle(kind text)
returns table(id uuid,title text,period_start date,period_end date,items jsonb,publisher_name text,revoked_at timestamptz,change_token uuid)
language sql stable security definer set search_path='' as $$
 select p.id,v.title,v.period_start,v.period_end,v.items,coalesce(pr.display_name,''),p.revoked_at,p.change_token
 from public.publications p join public.publication_versions v on v.publication_id=p.id and v.version=p.current_version
 left join public.profiles pr on pr.id=p.original_publisher
 where auth.uid() is not null and p.kind=publication_recycle.kind and p.status='revoked'
 and acf_private.can_publish(publication_recycle.kind)
 order by p.revoked_at desc,p.id
$$;
create or replace function public.purge_publications(kind text, publication_ids uuid[], expected_tokens uuid[])
returns integer language plpgsql security definer set search_path='' as $$
declare ids uuid[]; n integer;
begin
 if auth.uid() is null or not coalesce(public.is_system_owner(),false) or kind is null or kind not in ('arrangement','notice')
 or publication_ids is null or expected_tokens is null or cardinality(publication_ids)<>cardinality(expected_tokens)
 or cardinality(publication_ids)=0 then raise exception '无权永久删除'; end if;
 perform acf_private.check_generation();
 select array_agg(p.id) into ids from (
 select p.id from public.publications p
 join unnest(publication_ids,expected_tokens) t(id,token) on t.id=p.id and t.token=p.change_token
 where p.kind=purge_publications.kind and p.status='revoked' order by p.id for update of p
 ) p;
 if coalesce(cardinality(ids),0)<>cardinality(publication_ids) or cardinality(array(select distinct unnest(ids)))<>cardinality(ids) then
 raise exception '内容已变化，请刷新后重试'; end if;
 delete from public.publication_reads where publication_id=any(ids);
 delete from public.publication_hides where publication_id=any(ids);
 delete from public.publication_recipients where publication_id=any(ids);
 delete from public.publication_versions where publication_id=any(ids);
 delete from public.publications where id=any(ids) and status='revoked';
 get diagnostics n=row_count;
 perform acf_private.log_daily_operation(case when kind='arrangement' then 'arrangement_purge' else 'notice_purge' end,null,null,null,0,n);
 return n;
end $$;
revoke all on function public.publication_recycle(text),public.purge_publications(text,uuid[],uuid[]) from public,anon,authenticated;
grant execute on function public.publication_recycle(text),public.purge_publications(text,uuid[],uuid[]) to authenticated;