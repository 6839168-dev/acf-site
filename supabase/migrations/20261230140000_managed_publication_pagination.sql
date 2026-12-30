-- Paginate managed published arrangements and notices by publication date.
-- Use the factory timezone so month/year boundaries match the UI.
begin;
create or replace function public.managed_publications_page(
 kind text, from_date date, to_date date, timezone_name text,
 page_size integer default 21, page_offset integer default 0
)
returns table(
 id uuid,status text,version integer,period_start date,period_end date,title text,
 items jsonb,original_publisher uuid,publisher_name text,published_at timestamptz,
 updated_at timestamptz,change_token uuid,recipients jsonb
)
language sql stable security invoker set search_path='' as $$
 select m.id,m.status,m.version,m.period_start,m.period_end,m.title,m.items,
  m.original_publisher,m.publisher_name,m.published_at,m.updated_at,m.change_token,m.recipients
 from public.managed_publications(managed_publications_page.kind) m
 where m.published_at is not null
   and (m.published_at at time zone managed_publications_page.timezone_name)::date >= managed_publications_page.from_date
   and (m.published_at at time zone managed_publications_page.timezone_name)::date <= managed_publications_page.to_date
 order by m.published_at desc,m.id
 limit least(greatest(managed_publications_page.page_size,1),101)
 offset greatest(managed_publications_page.page_offset,0)
$$;
revoke all on function public.managed_publications_page(text,date,date,text,integer,integer) from public;
grant execute on function public.managed_publications_page(text,date,date,text,integer,integer) to authenticated;
commit;
