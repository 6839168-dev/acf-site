-- The owner's registered mailbox is the only deliverable Auth address.
-- Managed employees keep their chosen login name in acf_account.
do $$ begin
  if exists (select from auth.users u where u.email not like '%@login.acf.invalid'
    and not exists (select from acf_private.system_owner o where o.user_id=u.id))
  then raise exception 'Review existing employee mailboxes before enabling owner-only recovery'; end if;
end $$;

create function acf_private.guard_employee_mailbox() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if not exists (select from acf_private.system_owner where user_id=new.id)
     and (new.email is null or new.email !~ '^[0-9a-f]{64}@login[.]acf[.]invalid$') then
    raise exception '员工账号必须使用内部认证地址';
  end if;
  if exists (select from auth.users u where u.id<>new.id
    and lower(coalesce(u.raw_app_meta_data->>'acf_account',u.email)) =
        lower(coalesce(new.raw_app_meta_data->>'acf_account',new.email))) then
    raise exception '该账号已存在';
  end if;
  return new;
end $$;
revoke all on function acf_private.guard_employee_mailbox() from public, anon, authenticated;
create trigger guard_employee_mailbox before insert or update of email on auth.users
for each row execute function acf_private.guard_employee_mailbox();


create function public.acf_owner_auth_address(login_name text) returns text
language sql stable security definer set search_path='' as $$
  select u.email::text from acf_private.system_owner o join auth.users u on u.id=o.user_id
  where lower(u.email)=lower(login_name)
$$;
revoke all on function public.acf_owner_auth_address(text) from public, anon, authenticated;
grant execute on function public.acf_owner_auth_address(text) to service_role;
