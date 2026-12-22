-- Regression: arrangement/notice lists must not leak into each other.
-- The kind parameter of my_publication_drafts / my_publications /
-- managed_publications was shadowed by the table's kind column, so both
-- lists returned both kinds and editing from the wrong list failed with
-- 发布内容无效. Rolled back after verification.
begin;
create temporary table kind_actors(leader uuid,emp uuid,d date);
insert into kind_actors values(gen_random_uuid(),gen_random_uuid(),acf_private.factory_today()+1);
insert into auth.users(id,email)
 select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid'
 from (select leader id from kind_actors union all select emp from kind_actors) q;
insert into public.profiles(id,display_name,is_admin,is_leader,active)
 select leader,'kind leader',false,true,true from kind_actors
 union all select emp,'kind employee',false,false,true from kind_actors;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true)
from acf_private.report_system_state;
grant select on kind_actors to authenticated;
set local role authenticated;
do $test$
declare f kind_actors; draft uuid; token uuid; arr uuid; notice uuid; ver integer;
begin
 select * into strict f from kind_actors;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);

 -- One arrangement and one notice, both to the employee; plus one
 -- unpublished draft of each kind.
 draft:=public.save_publication_draft('arrangement',
   jsonb_build_object('period_start',f.d,'period_end',f.d+1,
     'items','[{"content":"安排一"},{"content":"安排二"}]'::jsonb),array[f.emp]);
 select change_token into strict token from public.my_publication_drafts('arrangement') where id=draft;
 arr:=public.publish_publication_draft(draft,token);
 draft:=public.save_publication_draft('notice',
   jsonb_build_object('title','通知标题','items','[{"content":"通知正文"}]'::jsonb),array[f.emp]);
 select change_token into strict token from public.my_publication_drafts('notice') where id=draft;
 notice:=public.publish_publication_draft(draft,token);
 perform public.save_publication_draft('arrangement',
   jsonb_build_object('period_start',f.d,'period_end',f.d,
     'items','[{"content":"安排草稿"}]'::jsonb),array[f.emp]);
 perform public.save_publication_draft('notice',
   jsonb_build_object('title','通知草稿','items','[{"content":"草稿正文"}]'::jsonb),array[f.emp]);

 -- Managed lists are kind-pure.
 if exists(select 1 from public.managed_publications('arrangement') where id=notice)
    or not exists(select 1 from public.managed_publications('arrangement') where id=arr) then
  raise exception 'notice leaked into managed arrangements';
 end if;
 if exists(select 1 from public.managed_publications('notice') where id=arr)
    or not exists(select 1 from public.managed_publications('notice') where id=notice) then
  raise exception 'arrangement leaked into managed notices';
 end if;
 -- Draft lists are kind-pure.
 if exists(select 1 from public.my_publication_drafts('arrangement') where title is not null)
    or exists(select 1 from public.my_publication_drafts('notice') where period_start is not null) then
  raise exception 'draft lists leaked across kinds';
 end if;
 -- Recipient lists are kind-pure.
 perform set_config('request.jwt.claim.sub',f.emp::text,true);
 if exists(select 1 from public.my_publications('arrangement') where id=notice)
    or not exists(select 1 from public.my_publications('arrangement') where id=arr) then
  raise exception 'notice leaked into received arrangements';
 end if;
 if exists(select 1 from public.my_publications('notice') where id=arr)
    or not exists(select 1 from public.my_publications('notice') where id=notice) then
  raise exception 'arrangement leaked into received notices';
 end if;

 -- The reported flow: editing the arrangement from the arrangements
 -- list saves as a new version instead of 发布内容无效.
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 select change_token into strict token from public.managed_publications('arrangement') where id=arr;
 ver:=public.update_publication(arr,token,
   jsonb_build_object('period_start',f.d,'period_end',f.d+1,
     'items','[{"content":"安排一（改）"},{"content":"安排二"}]'::jsonb),array[f.emp]);
 if ver<>2 then raise exception 'arrangement edit did not create version 2'; end if;
end $test$;
reset role;
rollback;
