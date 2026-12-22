-- This test uses a disposable isolated database and rolls back every fixture.
begin;
create temporary table owner_fixture(owner_id uuid,staff_id uuid);
insert into owner_fixture values(gen_random_uuid(),gen_random_uuid());
-- The installation is empty in CI. Bootstrap a temporary owner through the
-- maintenance-only singleton registration, then set its compatibility flag.
insert into auth.users(id,email)
 select owner_id,encode(sha256(owner_id::text::bytea),'hex')||'@login.acf.invalid' from owner_fixture
 union all select staff_id,encode(sha256(staff_id::text::bytea),'hex')||'@login.acf.invalid' from owner_fixture;
insert into public.profiles(id,display_name) select owner_id,'Owner test' from owner_fixture
 union all select staff_id,'Staff test' from owner_fixture;
-- The historical protection also blocks initial promotion once registered.
-- Seed the compatibility flag before binding, without exposing a bootstrap RPC.
alter table public.profiles disable trigger guard_sole_admin_profile;
update public.profiles set is_admin=true where id=(select owner_id from owner_fixture);
alter table public.profiles enable trigger guard_sole_admin_profile;
insert into acf_private.system_owner(user_id) select owner_id from owner_fixture;
update auth.users set email='owner-test@example.invalid' where id=(select owner_id from owner_fixture);
-- The fixture's first email update is an audited maintenance update.
do $$
declare t owner_fixture; old_session uuid:=gen_random_uuid(); other_session uuid:=gen_random_uuid(); fresh_session uuid:=gen_random_uuid(); saved_profile jsonb; baseline bigint; first_request uuid:=gen_random_uuid(); second_request uuid:=gen_random_uuid();
begin
 select * into t from owner_fixture;
 select to_jsonb(p) into saved_profile from public.profiles p where id=t.owner_id;
 select count(*) into baseline from acf_private.owner_email_audit where owner_id=t.owner_id;
 insert into auth.sessions(id,user_id,created_at,updated_at)
 values(old_session,t.owner_id,now(),now()),(other_session,t.staff_id,now(),now());
 if not public.acf_owner_session_valid(t.owner_id,old_session) then raise exception 'owner session missing';end if;
 perform set_config('request.jwt.claim.sub',t.owner_id::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',t.owner_id,'session_id',old_session,'role','authenticated')::text,true);
 if not acf_private.owner_session_current() or not public.is_system_owner() or not acf_private.operation_allowed('can_approve_reports') then raise exception 'valid owner JWT rejected';end if;
 if public.acf_owner_session_valid(t.staff_id,other_session) then raise exception 'staff accepted as owner';end if;
 if public.acf_claim_owner_email_change(t.staff_id,other_session,second_request) then raise exception 'staff obtained owner change lock';end if;
 if not public.acf_claim_owner_email_change(t.owner_id,old_session,first_request) then raise exception 'owner change lock rejected';end if;
 if public.acf_claim_owner_email_change(t.owner_id,old_session,second_request) then raise exception 'parallel change accepted';end if;
 perform public.acf_release_owner_email_change(t.owner_id,second_request);
 if public.acf_claim_owner_email_change(t.owner_id,old_session,second_request) then raise exception 'wrong request released lock';end if;
 perform public.acf_release_owner_email_change(t.owner_id,first_request);
 if not public.acf_claim_owner_email_change(t.owner_id,old_session,second_request) then raise exception 'released lock still held';end if;
 update auth.users set email='new-owner-test@example.invalid' where id=t.owner_id;
 if public.acf_owner_session_valid(t.owner_id,old_session) then raise exception 'old session retained';end if;
 perform public.acf_release_owner_email_change(t.owner_id,second_request);
 if public.acf_claim_owner_email_change(t.owner_id,old_session,first_request) then raise exception 'revoked session obtained change lock';end if;
 if acf_private.owner_session_current() or public.is_system_owner() or acf_private.operation_allowed('can_approve_reports') then raise exception 'revoked owner JWT accepted';end if;
 execute 'set local role authenticated';
 if exists(select 1 from public.profiles where id=t.owner_id) then raise exception 'revoked owner can read own profile';end if;
 if exists(select 1 from public.my_report_capabilities()) then raise exception 'revoked owner retains capabilities';end if;
 execute 'reset role';
 if not exists(select 1 from auth.sessions where id=other_session) then raise exception 'other user session lost';end if;
 if public.acf_owner_auth_address('owner-test@example.invalid') is not null then raise exception 'old email still resolves';end if;
 if public.acf_owner_auth_address('new-owner-test@example.invalid') is distinct from 'new-owner-test@example.invalid' then raise exception 'new email missing';end if;
 if (select to_jsonb(p) from public.profiles p where id=t.owner_id) is distinct from saved_profile then raise exception 'profile changed';end if;
 if (select count(*) from acf_private.owner_email_audit where owner_id=t.owner_id)<>baseline+1 then raise exception 'audit missing';end if;
 if not exists(select 1 from acf_private.owner_email_audit where owner_id=t.owner_id and previous_email='owner-test@example.invalid' and new_email='new-owner-test@example.invalid') then raise exception 'audit addresses incorrect';end if;
 insert into auth.sessions(id,user_id,created_at,updated_at) values(fresh_session,t.owner_id,now(),now());
 if not public.acf_owner_session_valid(t.owner_id,fresh_session) then raise exception 'fresh session blocked';end if;
 if not public.acf_claim_owner_email_change(t.owner_id,fresh_session,first_request) then raise exception 'fresh session cannot claim lock';end if;
 perform public.acf_release_owner_email_change(t.owner_id,first_request);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',t.owner_id,'session_id',fresh_session,'role','authenticated')::text,true);
 if not public.is_system_owner() or not acf_private.operation_allowed('can_approve_reports') then raise exception 'fresh owner JWT rejected';end if;
end $$;
rollback;
