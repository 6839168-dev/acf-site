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
