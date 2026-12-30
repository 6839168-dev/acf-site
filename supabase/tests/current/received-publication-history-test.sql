begin;
create temporary table recipients_test(leader uuid,employee uuid,other uuid);
insert into recipients_test values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid());
insert into auth.users(id,email) select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid'
from (select leader id from recipients_test union all select employee from recipients_test union all select other from recipients_test) q;
insert into public.profiles(id,display_name,is_admin,is_leader,active)
select leader,'history leader',false,true,true from recipients_test union all
select employee,'history employee',false,false,true from recipients_test union all
select other,'history other',false,false,true from recipients_test;
-- Revocation requires the existing explicit business-management permission.
insert into acf_private.operation_grants(holder,permission,granted_by)
 select leader,'can_manage_reports',leader from recipients_test;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true) from acf_private.report_system_state;
grant select on recipients_test to authenticated;
set local role authenticated;
do $test$
declare a recipients_test; draft uuid; token uuid; first_id uuid; second_id uuid; seen uuid; seen2 uuid; d date:=current_date; payload jsonb;
begin
 select * into strict a from recipients_test;
 if has_function_privilege('authenticated','public.hide_publication(uuid,integer)','execute') then raise exception 'recipient still has hide privilege'; end if;
 perform set_config('request.jwt.claim.sub',a.leader::text,true);
 payload:='{"title":"History test","items":[{"content":"body"}]}'::jsonb;
 draft:=public.save_publication_draft('notice',payload,array[a.employee],gen_random_uuid());
 select change_token into strict token from public.my_publication_drafts('notice') where id=draft;
 first_id:=public.publish_publication_draft(draft,token);
 draft:=public.save_publication_draft('notice',payload,array[a.employee],gen_random_uuid());
 select change_token into strict token from public.my_publication_drafts('notice') where id=draft;
 second_id:=public.publish_publication_draft(draft,token);
 perform set_config('request.jwt.claim.sub',a.employee::text,true);
 select id into strict seen from public.my_publications_page('notice',d-2,d+2,'UTC',1,0);
 select id into strict seen2 from public.my_publications_page('notice',d-2,d+2,'UTC',1,1);
 if seen=seen2 or seen not in(first_id,second_id) or seen2 not in(first_id,second_id) then raise exception 'page ordering incorrect';end if;
 if exists(select 1 from public.my_publications_page('notice',d-4,d-3,'UTC',20,0)) then raise exception 'date filter ignored';end if;
 perform public.read_publication(first_id,1);
 if not exists(select 1 from public.my_publication_detail('notice',first_id) where read_at is not null and not hidden) then raise exception 'read item disappeared';end if;
 if exists(select 1 from public.my_unread_publications() where id=first_id) then raise exception 'read reminder not cleared';end if;
 perform set_config('request.jwt.claim.sub',a.other::text,true);
 if exists(select 1 from public.my_publications_page('notice',d-2,d+2,'UTC',20,0)) or exists(select 1 from public.my_publication_detail('notice',first_id)) then raise exception 'recipient scope leaked';end if;
 perform set_config('request.jwt.claim.sub',a.leader::text,true);
 select change_token into strict token from public.managed_publications('notice') where id=first_id;
 perform public.update_publication(first_id,token,payload,array[a.other]);
 select change_token into strict token from public.managed_publications('notice') where id=second_id;
 perform public.revoke_publication(second_id,token);
 perform set_config('request.jwt.claim.sub',a.employee::text,true);
 if exists(select 1 from public.my_publications_page('notice',d-2,d+2,'UTC',20,0)) then raise exception 'removed or revoked item remains visible';end if;
end $test$;
reset role;
rollback;
