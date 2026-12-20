-- Isolated arrangement/notice publishing lifecycle, rolled back after verification.
begin;
create temporary table pub_actors(admin uuid,leader_a uuid,leader_b uuid,emp_a uuid,emp_b uuid,emp_off uuid,granted uuid,admin_session uuid,d date);
insert into pub_actors values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),acf_private.factory_today()+1);
insert into auth.users(id,email)
 select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid'
 from (select admin id from pub_actors union all select leader_a from pub_actors union all select leader_b from pub_actors
       union all select emp_a from pub_actors union all select emp_b from pub_actors union all select emp_off from pub_actors
       union all select granted from pub_actors) q;
insert into public.profiles(id,display_name,is_admin,is_leader,active)
 select admin,'pub admin',false,false,true from pub_actors
 union all select leader_a,'pub leader A',false,true,true from pub_actors
 union all select leader_b,'pub leader B',false,true,true from pub_actors
 union all select emp_a,'pub employee A',false,false,true from pub_actors
 union all select emp_b,'pub employee B',false,false,true from pub_actors
 union all select emp_off,'pub employee off',false,false,false from pub_actors
 union all select granted,'pub granted employee',false,false,true from pub_actors;
-- Sole administrator fixture, mirroring owner-email-change-test.sql.
alter table public.profiles disable trigger guard_sole_admin_profile;
update public.profiles set is_admin=true where id=(select admin from pub_actors);
alter table public.profiles enable trigger guard_sole_admin_profile;
insert into acf_private.system_owner(user_id) select admin from pub_actors;
insert into auth.sessions(id,user_id,created_at,updated_at)
 select admin_session,admin,now(),now() from pub_actors;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true)
from acf_private.report_system_state;
grant select on pub_actors to authenticated;
set local role authenticated;
do $test$
declare f pub_actors; a uuid; b uuid; req uuid:=gen_random_uuid(); payload jsonb;
begin
 select * into strict f from pub_actors;
 perform set_config('request.jwt.claim.sub',f.leader_a::text,true);
 payload:=jsonb_build_object('period_start',f.d,'period_end',f.d,'items','[{"content":"one"}]'::jsonb);
 a:=public.save_publication_draft('arrangement',payload,array[f.emp_a],req);
 b:=public.save_publication_draft('arrangement',payload,array[f.emp_a],req);
 if a<>b or (select jsonb_array_length(items) from public.my_publication_drafts('arrangement') where id=a)<>1 then raise exception 'retry duplicated'; end if;
 payload:='{"title":"same","items":[{"content":"first"}]}';
 a:=public.save_publication_draft('notice',payload,array[f.emp_a],gen_random_uuid());
 b:=public.save_publication_draft('notice',payload,array[f.emp_a],gen_random_uuid());
 if a=b then raise exception 'same title overwritten'; end if;
end $test$;
rollback;
