-- Transactional end-to-end checks for titled, single-body arrangements.
begin;
create temporary table pub_doc_actor(leader uuid,employee uuid,d date);
insert into pub_doc_actor values(gen_random_uuid(),gen_random_uuid(),acf_private.factory_today()+1);
insert into auth.users(id,email) select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid'
 from (select leader id from pub_doc_actor union all select employee from pub_doc_actor) q;
insert into public.profiles(id,display_name,is_admin,is_leader,active)
 select leader,'doc leader',false,true,true from pub_doc_actor union all
 select employee,'doc employee',false,false,true from pub_doc_actor;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true)
 from acf_private.report_system_state;
-- Legacy NULL-title, multiple-section drafts remain storable and readable.
insert into public.publication_drafts(author_id,kind,period_start,period_end,title,items)
 select leader,'arrangement',d,d,null,'[{"content":"legacy one"},{"content":"legacy two"}]'::jsonb
 from pub_doc_actor;
grant select on pub_doc_actor to authenticated;
set local role authenticated;
do $test$
declare a pub_doc_actor; payload jsonb; first uuid; second uuid; retried uuid; nonce uuid:=gen_random_uuid();
  notice uuid; token uuid; published uuid; legacy uuid;
begin
 select * into strict a from pub_doc_actor;
 perform set_config('request.jwt.claim.sub',a.leader::text,true);
 payload:=jsonb_build_object('title','设备安排','period_start',a.d,'period_end',a.d+2,
   'items',jsonb_build_array(jsonb_build_object('content','第一段'||E'\n\n'||'第二段')));
 first:=public.save_publication_draft('arrangement',payload,array[a.employee],nonce);
 retried:=public.save_publication_draft('arrangement',payload,array[a.employee],nonce);
 if first<>retried then raise exception 'request retry duplicated arrangement';end if;
 second:=public.save_publication_draft('arrangement',payload,array[a.employee],gen_random_uuid());
 if second=first then raise exception 'independent arrangement merged into previous draft';end if;
 if (select title from public.my_publication_drafts('arrangement') where id=first)<>'设备安排'
   or (select jsonb_array_length(items) from public.my_publication_drafts('arrangement') where id=first)<>1
 then raise exception 'title or single body not saved';end if;
 -- Cached old clients may still save untitled multi-item arrangements during rollout.
 legacy:=public.save_publication_draft('arrangement',payload-'title',array[a.employee],gen_random_uuid());
 if not exists(select 1 from public.my_publication_drafts('arrangement')
  where id=legacy and title is null) then raise exception 'legacy untitled arrangement not accepted';end if;
 legacy:=public.save_publication_draft('arrangement',
  jsonb_set(payload-'title','{items}','[{"content":"a"},{"content":"b"}]'::jsonb),
  array[a.employee],gen_random_uuid());
 if not exists(select 1 from public.my_publication_drafts('arrangement')
  where id=legacy and jsonb_array_length(items)=2)
 then raise exception 'legacy multi-item arrangement lost';end if;
 begin
  perform public.save_publication_draft('arrangement',
   jsonb_set(payload,'{items}','[{"content":"a"},{"content":"b"}]'::jsonb),
   array[a.employee],gen_random_uuid());
  raise exception 'new titled multi-item payload wrongly accepted';
 exception when raise_exception then if sqlerrm<>'发布内容无效' then raise;end if;end;
 -- Legacy draft is still visible with its original title and items.
 if not exists(select 1 from public.my_publication_drafts('arrangement') where title is null
  and jsonb_array_length(items)=2) then raise exception 'legacy arrangement was lost'; end if;
 select change_token into strict token from public.my_publication_drafts('arrangement') where id=first;
 published:=public.publish_publication_draft(first,token);
 if (select title from public.managed_publications('arrangement') where id=published)<>'设备安排'
 then raise exception 'titled publication version missing';end if;
 notice:=public.save_publication_draft('notice','{"title":"公告","items":[{"content":"通知正文"}]}'::jsonb,
    array[a.employee],gen_random_uuid());
 if (select title from public.my_publication_drafts('notice') where id=notice)<>'公告'
 then raise exception 'notice compatibility failed';end if;
end $test$;
rollback;
