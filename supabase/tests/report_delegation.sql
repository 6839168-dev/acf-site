begin;
-- Supply a distinct internal mailbox for each synthetic Auth user in this transaction.
alter table auth.users alter column email set default (encode(sha256(gen_random_uuid()::text::bytea),'hex') || '@login.acf.invalid');
create temporary table team(l1 uuid,l2 uuid,staff uuid,subject uuid);
insert into team select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid();
insert into auth.users(id) select unnest(array[l1,l2,staff,subject]) from team;
insert into public.profiles(id,display_name,is_leader,can_view_team_reports)
 select id,'QA',id in(l1,l2),id in(l1,l2) from team cross join lateral unnest(array[l1,l2,staff,subject]) id;
insert into public.team_members select l,e from team cross join lateral unnest(array[l1,l2]) l
 cross join lateral unnest(array[staff,subject]) e;
do $$
declare t team;
begin
 select * into t from team;
 perform set_config('request.jwt.claim.sub',t.l1::text,true);
 perform public.set_report_delegation(t.staff,t.subject,'can_view_team_reports',true);
 perform set_config('request.jwt.claim.sub',t.l2::text,true);
 perform public.set_report_delegation(t.staff,t.subject,'can_view_team_reports',true);
 perform set_config('request.jwt.claim.sub',t.staff::text,true);
 if not acf_private.report_access('can_view_team_reports',t.subject) or acf_private.report_access('can_export_reports',t.subject)
 then raise exception 'incorrect employee permissions'; end if;
 update public.profiles set can_view_team_reports=false where id=t.l1;
 if not acf_private.report_access('can_view_team_reports',t.subject) then raise exception 'independent grant lost'; end if;
 update public.profiles set can_view_team_reports=false where id=t.l2;
 update public.profiles set can_view_team_reports=true where id in(t.l1,t.l2);
 if acf_private.report_access('can_view_team_reports',t.subject) then raise exception 'revoked grant revived'; end if;
 perform set_config('request.jwt.claim.sub',t.l1::text,true);
 perform public.set_report_delegation(t.staff,t.subject,'can_view_team_reports',true);
 delete from public.team_members where leader_id=t.l1 and employee_id=t.subject;
 insert into public.team_members values(t.l1,t.subject);
 perform set_config('request.jwt.claim.sub',t.staff::text,true);
 if acf_private.report_access('can_view_team_reports',t.subject) then raise exception 'expired team scope revived'; end if;
end $$;
rollback;
