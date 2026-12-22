begin;
create temporary table audit_fixture(admin uuid,leader uuid,staff uuid,subject uuid,created uuid,admin_session uuid);
insert into audit_fixture
select coalesce((select user_id from acf_private.system_owner),gen_random_uuid()),
 gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid();
insert into auth.users(id,email)
 select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid'
 from audit_fixture cross join lateral unnest(array[leader,staff,subject]) id;
do $$ declare t audit_fixture; begin
 select * into t from audit_fixture;
 if not exists(select 1 from auth.users where id=t.admin) then
  insert into auth.users(id,email)
  values(t.admin,encode(sha256(t.admin::text::bytea),'hex')||'@login.acf.invalid');
  insert into public.profiles(id,display_name) values(t.admin,'QA-admin-'||t.admin::text);
  alter table public.profiles disable trigger guard_sole_admin_profile;
  update public.profiles set is_admin=true where id=t.admin;
  alter table public.profiles enable trigger guard_sole_admin_profile;
  insert into acf_private.system_owner(user_id) values(t.admin);
 end if;
end $$;
insert into public.profiles(id,display_name,is_leader,active)
 select id,'QA-'||id::text,id=leader,true
 from audit_fixture cross join lateral unnest(array[leader,staff,subject]) id;
insert into auth.sessions(id,user_id,created_at,updated_at)
 select admin_session,admin,now(),now() from audit_fixture;

do $$
declare f audit_fixture; req uuid; session uuid:=gen_random_uuid();
begin
 select * into f from audit_fixture;
 perform set_config('request.jwt.claim.sub',f.leader::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.leader,'role','authenticated')::text,true);
 req:=public.prepare_employee_auth_change(f.subject,'reset_password');
 insert into auth.sessions(id,user_id,created_at,updated_at) values(session,f.subject,now(),now());
 begin
  update auth.users set encrypted_password='bad',raw_app_meta_data=jsonb_build_object('acf_change_id',gen_random_uuid()) where id=f.subject;
  raise exception 'unprepared write accepted';
 exception when raise_exception then if sqlerrm<>'无权修改该账号' then raise; end if; end;
 if not exists(select 1 from auth.sessions where id=session) or exists(select 1 from auth.users where id=f.subject and encrypted_password='bad') then raise exception 'partial write'; end if;
 update auth.users set raw_app_meta_data=jsonb_build_object('acf_change_id',req) where id=f.subject;
 update auth.users set raw_app_meta_data=raw_app_meta_data where id=f.subject;
 if exists(select 1 from auth.sessions where id=session) or (select count(*) from public.report_management_logs where operation='reset_password' and user_id=f.subject and actor_id=f.leader)<>1 then raise exception 'revocation/audit mismatch'; end if;
end $$;
rollback;
