create table acf_private.employee_identity_log (
 id bigint generated always as identity primary key,
 employee_id uuid not null, actor_id uuid, field text not null,
 old_value text, new_value text, changed_at timestamptz not null default now()
);
revoke all on acf_private.employee_identity_log from public,anon,authenticated;
create function acf_private.log_employee_name() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.display_name is distinct from old.display_name then
    if auth.uid()=old.id then raise exception '不能修改本人姓名'; end if;
    insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
    values(old.id,auth.uid(),'display_name',old.display_name,new.display_name);
  end if;
  return new;
end $$;
create trigger log_employee_name before update of display_name on public.profiles
for each row execute function acf_private.log_employee_name();
create function acf_private.log_employee_account() returns trigger
language plpgsql security definer set search_path='' as $$
declare
 old_account text:=coalesce(old.raw_app_meta_data->>'acf_account',old.email);
 new_account text:=coalesce(new.raw_app_meta_data->>'acf_account',new.email);
begin
 if (new.email is distinct from old.email or new_account is distinct from old_account)
    and exists(select from public.profiles where id=new.id)
    and lower(new.email) is distinct from lower(new.raw_app_meta_data->>'acf_auth_address') then
   raise exception '登录账号须由管理后台修改';
 end if;
 if new_account is distinct from old_account then
   insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
   values(new.id,(new.raw_app_meta_data->>'acf_account_actor')::uuid,'login_account',old_account,new_account);
 end if;
 return new;
end $$;
create trigger log_employee_account after update of raw_app_meta_data,email on auth.users
for each row execute function acf_private.log_employee_account();
create function public.employee_login_accounts() returns table(employee_id uuid,login_account text)
language sql stable security definer set search_path='' as $$
 select u.id,coalesce(u.raw_app_meta_data->>'acf_account',u.email)::text
 from auth.users u join public.profiles p on p.id=u.id
 where acf_private.allowed('admin') order by u.id
$$;
revoke all on function acf_private.log_employee_name(),acf_private.log_employee_account(),
 public.employee_login_accounts() from public,anon,authenticated;
grant execute on function public.employee_login_accounts() to authenticated;
