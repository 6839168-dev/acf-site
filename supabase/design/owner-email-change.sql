-- Candidate only. Install after sole-owner.sql.
-- Use the Auth admin API for credential changes. A database trigger records
-- the change and revokes existing sessions within the Auth update transaction.
create table acf_private.owner_email_audit (
 id bigint generated always as identity primary key,
 owner_id uuid not null,
 previous_email text not null,
 new_email text not null,
 changed_at timestamptz not null default clock_timestamp()
);
alter table acf_private.owner_email_audit enable row level security;
revoke all on acf_private.owner_email_audit from public,anon,authenticated;
create function acf_private.owner_email_changed() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from acf_private.system_owner o where o.user_id=new.id)
 or lower(old.email) is not distinct from lower(new.email) then return new;end if;
 insert into acf_private.owner_email_audit(owner_id,previous_email,new_email)
 values(new.id,old.email,new.email);
 delete from auth.sessions where user_id=new.id;
 return new;
end $$;
revoke all on function acf_private.owner_email_changed() from public,anon,authenticated;
create trigger owner_email_changed after update of email on auth.users
for each row execute function acf_private.owner_email_changed();

-- Only server-side callers can check the actual session; JWT signature and
-- user identity must already have been verified by Auth before calling.
create function public.acf_owner_session_valid(owner_id uuid,session_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from acf_private.system_owner o
 join public.profiles p on p.id=o.user_id
 join auth.sessions s on s.user_id=o.user_id
 where o.user_id=owner_id and s.id=session_id and p.active and p.is_admin)
$$;
revoke all on function public.acf_owner_session_valid(uuid,uuid) from public,anon,authenticated;
grant execute on function public.acf_owner_session_valid(uuid,uuid) to service_role;

-- Restrictive policies apply in addition to the existing permissive policies.
-- A revoked owner JWT must not retain ordinary table read/write access.
create function acf_private.owner_session_current()
returns boolean language sql stable security definer set search_path='' as $$
 select case when not exists(select 1 from acf_private.system_owner o where o.user_id=auth.uid()) then true
 else exists(select 1 from auth.sessions s where s.user_id=auth.uid()
 and s.id::text=auth.jwt()->>'session_id') end
$$;
revoke all on function acf_private.owner_session_current() from public,anon,authenticated;
grant execute on function acf_private.owner_session_current() to authenticated;
do $$
declare t record;
begin
 for t in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind in ('r','p') and c.relrowsecurity
 loop
 execute format('create policy owner_session_current on public.%I as restrictive for all to authenticated using (acf_private.owner_session_current()) with check (acf_private.owner_session_current())',t.relname);
 end loop;
end $$;
-- Security-definer business operations must also reject revoked owner sessions.
create or replace function acf_private.allowed(flag text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select p.active and acf_private.owner_session_current() and case flag
 when 'active' then true when 'write' then true
 when 'admin' then exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 when 'leader' then p.is_leader or exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 else false end from public.profiles p where p.id=auth.uid()),false)
$$;
create or replace function acf_private.operation_allowed(capability text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select p.active and acf_private.owner_session_current() and (
 acf_private.fixed_operation(case when exists(select 1 from acf_private.system_owner o where o.user_id=p.id) then 'admin' when p.is_leader then 'leader' else 'employee' end,capability)
 or exists(select 1 from acf_private.operation_grants g where g.holder=p.id and g.permission=capability))
 from public.profiles p where p.id=auth.uid()),false)
$$;
create or replace function public.is_system_owner()
returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.allowed('admin')
$$;

-- Serialize application email changes across Edge Function instances. No
-- automatic lease expiry: a timed-out Auth request may still commit remotely.
-- A maintenance operator must reconcile any abandoned request before clearing it.
create table acf_private.owner_email_change_lock (
 owner_id uuid primary key,
 request_id uuid not null unique,
 acquired_at timestamptz not null default clock_timestamp()
);
alter table acf_private.owner_email_change_lock enable row level security;
revoke all on acf_private.owner_email_change_lock from public,anon,authenticated;
create function public.acf_claim_owner_email_change(p_owner uuid,p_session uuid,p_request uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not public.acf_owner_session_valid(p_owner,p_session) or p_request is null then return false;end if;
 insert into acf_private.owner_email_change_lock(owner_id,request_id) values(p_owner,p_request)
 on conflict(owner_id) do nothing;
 return found;
end $$;
create function public.acf_release_owner_email_change(p_owner uuid,p_request uuid)
returns void language sql security definer set search_path='' as $$
 delete from acf_private.owner_email_change_lock where owner_id=p_owner and request_id=p_request
$$;
revoke all on function public.acf_claim_owner_email_change(uuid,uuid,uuid),public.acf_release_owner_email_change(uuid,uuid) from public,anon,authenticated;
grant execute on function public.acf_claim_owner_email_change(uuid,uuid,uuid),public.acf_release_owner_email_change(uuid,uuid) to service_role;

-- Keep the uniqueness registry in our own schema, rather than creating an
-- index on Supabase-managed auth.users. Its primary key serializes competing
-- logical account assignments, including metadata-only updates.
create table acf_private.logical_login_registry (
 login_name text primary key,
 user_id uuid not null unique
);
alter table acf_private.logical_login_registry enable row level security;
revoke all on acf_private.logical_login_registry from public,anon,authenticated;
-- Fail closed on pre-existing duplicates; never silently rename accounts.
insert into acf_private.logical_login_registry(login_name,user_id)
select lower(coalesce(raw_app_meta_data->>'acf_account',email)),id
from auth.users where coalesce(raw_app_meta_data->>'acf_account',email) is not null;
create function acf_private.sync_logical_login_registry()
returns trigger language plpgsql security definer set search_path='' as $$
declare new_login text;
begin
 if tg_op='DELETE' then
  delete from acf_private.logical_login_registry where user_id=old.id;
  return old;
 end if;
 new_login:=lower(coalesce(new.raw_app_meta_data->>'acf_account',new.email));
 if new_login is null then
  delete from acf_private.logical_login_registry where user_id=new.id;
 else
  insert into acf_private.logical_login_registry(login_name,user_id)
  values(new_login,new.id)
  on conflict(user_id) do update set login_name=excluded.login_name;
 end if;
 return new;
end $$;
revoke all on function acf_private.sync_logical_login_registry() from public,anon,authenticated;
create trigger sync_logical_login_registry
after insert or update of email,raw_app_meta_data or delete on auth.users
for each row execute function acf_private.sync_logical_login_registry();
-- Preflight both physical and logical login before dispatching the Auth write.
create function public.acf_owner_email_available(p_owner uuid,p_session uuid,p_email text)
returns boolean language sql stable security definer set search_path='' as $$
 select public.acf_owner_session_valid(p_owner,p_session)
 and p_email is not null
 and not exists(
  select 1 from auth.users u where u.id<>p_owner and
   (lower(u.email)=lower(p_email) or lower(coalesce(u.raw_app_meta_data->>'acf_account',u.email))=lower(p_email))
 )
$$;
revoke all on function public.acf_owner_email_available(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.acf_owner_email_available(uuid,uuid,text) to service_role;
