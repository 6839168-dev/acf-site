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
-- Final migrated state: owner-email-change requires a live owner session
-- (owner_session_current). The email update above revokes sessions, so
-- register the fixture session after it and present it in the JWT claims.
do $$
declare t owner_fixture; owner_session uuid:=gen_random_uuid();
begin
 select * into t from owner_fixture;
 insert into auth.sessions(id,user_id,created_at,updated_at) values(owner_session,t.owner_id,now(),now());
 perform set_config('request.jwt.claim.sub',t.owner_id::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',t.owner_id,'session_id',owner_session,'role','authenticated')::text,true);
 if not public.is_system_owner() or not acf_private.allowed('admin') or not acf_private.operation_allowed('can_future_feature') then raise exception 'owner authority missing';end if;
 begin
  update public.profiles set is_admin=true where id=t.staff_id;
  raise exception 'second admin allowed';
 exception when others then if sqlerrm<>'不能新增管理员' then raise;end if;end;
 begin
  update public.profiles set active=false where id=t.owner_id;
  raise exception 'owner suspension allowed';
 exception when others then if sqlerrm<>'总管理员资料受保护' then raise;end if;end;
 begin
  update public.profiles set is_admin=false where id=t.owner_id;
  raise exception 'owner downgrade allowed';
 exception when others then if sqlerrm<>'总管理员资料受保护' then raise;end if;end;
 begin
  delete from auth.users where id=t.owner_id;
  raise exception 'owner auth deletion allowed';
 exception when others then if sqlerrm<>'总管理员账号不可删除' then raise;end if;end;
 begin
  delete from acf_private.system_owner;
  raise exception 'owner binding deletion allowed';
 exception when others then if sqlerrm<>'总管理员身份不可更换或删除' then raise;end if;end;
 begin
  update acf_private.system_owner set user_id=t.staff_id;
  raise exception 'owner reassignment allowed';
 exception when others then if sqlerrm<>'总管理员身份不可更换或删除' then raise;end if;end;
 begin
  perform public.set_operation_grant(t.owner_id,'can_approve_reports',false);
  raise exception 'owner grant restriction allowed';
 exception when others then if sqlerrm<>'无权修改授权' then raise;end if;end;
 perform set_config('request.jwt.claim.sub',t.staff_id::text,true);
 if acf_private.allowed('admin') or acf_private.operation_allowed('can_future_feature') then raise exception 'staff owner authority leaked';end if;
 begin
  perform public.set_operation_grant(t.owner_id,'can_approve_reports',false);
  raise exception 'staff modified owner';
 exception when others then if sqlerrm<>'无权修改授权' then raise;end if;end;
end $$;
rollback;
