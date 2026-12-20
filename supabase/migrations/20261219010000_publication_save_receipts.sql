create table acf_private.publication_save_receipts (
 author_id uuid not null references auth.users(id) on delete cascade,
 request_id uuid not null, draft_id uuid not null,
 primary key(author_id,request_id)
);
revoke all on acf_private.publication_save_receipts from public,anon,authenticated;
create function public.save_publication_draft(kind text,payload jsonb,recipients uuid[],request_id uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare result uuid; content record; wanted uuid[];
begin
 perform acf_private.check_generation();
 if auth.uid() is null or not acf_private.can_publish(kind) then raise exception '没有发布权限'; end if;
 if request_id is null then raise exception '发布内容无效'; end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||request_id::text,0));
 select r.draft_id into result from acf_private.publication_save_receipts r
 where r.author_id=auth.uid() and r.request_id=save_publication_draft.request_id;
 if found then return result; end if;
 if kind='notice' then
  select * into strict content from acf_private.publication_content(kind,payload);
  select coalesce(array_agg(distinct id order by id),'{}') into wanted from unnest(recipients) id where id is not null;
  insert into public.publication_drafts(author_id,kind,title,items,recipients)
  values(auth.uid(),kind,content.title,content.items,wanted) returning id into result;
 elsif kind='arrangement' then
  result:=public.save_publication_draft(kind,payload,recipients);
 else raise exception '发布内容无效'; end if;
 insert into acf_private.publication_save_receipts values(auth.uid(),request_id,result);
 return result;
end $$;
revoke all on function public.save_publication_draft(text,jsonb,uuid[],uuid) from public,anon;
grant execute on function public.save_publication_draft(text,jsonb,uuid[],uuid) to authenticated;
