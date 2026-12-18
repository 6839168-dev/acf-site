-- Fix arrangement/notice list leakage: in these SQL functions the
-- unqualified parameter name `kind` resolved to the table's kind column,
-- so pub.kind=kind / d.kind=kind matched every row. Both lists showed
-- both kinds; editing a notice from the arrangements list (or an
-- arrangement from the notices list) sent the wrong payload shape and
-- failed with 发布内容无效. Qualify the parameter with the function name.
create or replace function public.my_publication_drafts(kind text)
returns setof public.publication_drafts
language sql stable security definer set search_path='' as $$
 select d.* from public.publication_drafts d
 where d.author_id=auth.uid() and d.kind=my_publication_drafts.kind
   and acf_private.can_publish(my_publication_drafts.kind)
 order by d.updated_at desc,d.id
$$;

create or replace function public.my_publications(kind text)
returns table(id uuid,version integer,period_start date,period_end date,title text,items jsonb,
 publisher_name text,published_at timestamptz,updated_at timestamptz,is_updated boolean,
 read_at timestamptz,hidden boolean)
language sql stable security definer set search_path='' as $$
 select pub.id,pub.current_version,v.period_start,v.period_end,v.title,v.items,
  coalesce(pp.display_name,''),pub.published_at,v.recorded_at,pub.current_version>1,
  rd.read_at,hd.publication_id is not null
 from public.publications pub
 join public.publication_versions v
   on v.publication_id=pub.id and v.version=pub.current_version
 join public.publication_recipients r
   on r.publication_id=pub.id and r.recipient_id=auth.uid() and r.removed_at is null
 left join public.profiles pp on pp.id=pub.original_publisher
 left join public.publication_reads rd
   on rd.publication_id=pub.id and rd.recipient_id=auth.uid() and rd.version=pub.current_version
 left join public.publication_hides hd
   on hd.publication_id=pub.id and hd.recipient_id=auth.uid() and hd.version=pub.current_version
 where pub.kind=my_publications.kind and pub.status='published' and acf_private.allowed('active')
 order by (rd.read_at is null) desc,v.recorded_at desc,pub.id
$$;

create or replace function public.managed_publications(kind text)
returns table(id uuid,status text,version integer,period_start date,period_end date,title text,
 items jsonb,original_publisher uuid,publisher_name text,published_at timestamptz,
 updated_at timestamptz,change_token uuid,recipients jsonb)
language sql stable security definer set search_path='' as $$
 select pub.id,pub.status,pub.current_version,v.period_start,v.period_end,v.title,v.items,
  pub.original_publisher,coalesce(pp.display_name,''),pub.published_at,v.recorded_at,pub.change_token,
  coalesce((select jsonb_agg(jsonb_build_object(
     'employee_id',r.recipient_id,'display_name',coalesce(rp.display_name,''),
     'role',case when rp.id is null then 'employee' else acf_private.publication_role(rp) end,
     'active',coalesce(rp.active and rp.retired_at is null,false),
     'read_at',rd.read_at) order by coalesce(rp.display_name,''),r.recipient_id)
   from public.publication_recipients r
   left join public.profiles rp on rp.id=r.recipient_id
   left join public.publication_reads rd
     on rd.publication_id=pub.id and rd.recipient_id=r.recipient_id and rd.version=pub.current_version
   where r.publication_id=pub.id and r.removed_at is null),'[]'::jsonb)
 from public.publications pub
 join public.publication_versions v
   on v.publication_id=pub.id and v.version=pub.current_version
 left join public.profiles pp on pp.id=pub.original_publisher
 where pub.kind=managed_publications.kind
   and acf_private.can_publish(managed_publications.kind)
 order by (pub.status='published') desc,v.recorded_at desc,pub.id
$$;
