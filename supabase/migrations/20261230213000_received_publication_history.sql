-- Recipient history is read-only. Retain the legacy hides table solely for
-- existing backup/restore contracts; no hide can affect visibility.
begin;
create or replace function public.my_publications(kind text)
returns table(id uuid,version integer,period_start date,period_end date,title text,items jsonb,
 publisher_name text,published_at timestamptz,updated_at timestamptz,is_updated boolean,
 read_at timestamptz,hidden boolean)
language sql stable security definer set search_path='' as $$
 select pub.id,pub.current_version,v.period_start,v.period_end,v.title,v.items,
  coalesce(pp.display_name,''),pub.published_at,v.recorded_at,pub.current_version>1,
  rd.read_at,false
 from public.publications pub
 join public.publication_versions v
   on v.publication_id=pub.id and v.version=pub.current_version
 join public.publication_recipients r
   on r.publication_id=pub.id and r.recipient_id=auth.uid() and r.removed_at is null
 left join public.profiles pp on pp.id=pub.original_publisher
 left join public.publication_reads rd
   on rd.publication_id=pub.id and rd.recipient_id=auth.uid() and rd.version=pub.current_version
 where pub.kind=my_publications.kind and pub.status='published' and acf_private.allowed('active')
 order by (rd.read_at is null) desc,v.recorded_at desc,pub.id
$$;

revoke all on function public.hide_publication(uuid,integer) from public,anon,authenticated;
create function public.my_publications_page(kind text,from_date date,to_date date,timezone_name text,page_size integer default 21,page_offset integer default 0)
returns table(id uuid,version integer,period_start date,period_end date,title text,items jsonb,
 publisher_name text,published_at timestamptz,updated_at timestamptz,is_updated boolean,
 read_at timestamptz,hidden boolean)
language sql stable security invoker set search_path='' as $$
 select m.* from public.my_publications(my_publications_page.kind) m
 where (m.published_at at time zone my_publications_page.timezone_name)::date between my_publications_page.from_date and my_publications_page.to_date
 order by m.published_at desc,m.id
 limit least(greatest(my_publications_page.page_size,1),101)
 offset greatest(my_publications_page.page_offset,0)
$$;
create function public.my_publication_detail(kind text,publication_id uuid)
returns table(id uuid,version integer,period_start date,period_end date,title text,items jsonb,
 publisher_name text,published_at timestamptz,updated_at timestamptz,is_updated boolean,
 read_at timestamptz,hidden boolean)
language sql stable security invoker set search_path='' as $$
 select m.* from public.my_publications(my_publication_detail.kind) m
 where m.id=my_publication_detail.publication_id
$$;
revoke all on function public.my_publications_page(text,date,date,text,integer,integer),public.my_publication_detail(text,uuid) from public,anon;
grant execute on function public.my_publications_page(text,date,date,text,integer,integer),public.my_publication_detail(text,uuid) to authenticated;
commit;
