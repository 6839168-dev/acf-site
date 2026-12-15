-- Auth updates the email and server-controlled app metadata in one transaction,
-- potentially in separate statements. Validate the completed identity at commit.
create function acf_private.check_final_employee_mailbox()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from auth.users u join public.profiles p on p.id = u.id
    where u.id = new.id
      and lower(u.email) is distinct from lower(u.raw_app_meta_data->>'acf_auth_address')
  ) then
    raise exception '登录账号须由管理后台修改';
  end if;
  return null;
end;
$$;
revoke all on function acf_private.check_final_employee_mailbox() from public, anon, authenticated;

create constraint trigger validate_employee_mailbox_at_commit
after update on auth.users deferrable initially deferred
for each row when (
  old.email is distinct from new.email or
  coalesce(old.raw_app_meta_data->>'acf_account',old.email) is distinct from
    coalesce(new.raw_app_meta_data->>'acf_account',new.email)
) execute function acf_private.check_final_employee_mailbox();

-- Keep the audit in the same transaction; a failed final check rolls it back.
create or replace function acf_private.log_employee_account()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  old_account text := coalesce(old.raw_app_meta_data->>'acf_account',old.email);
  new_account text := coalesce(new.raw_app_meta_data->>'acf_account',new.email);
begin
  if new_account is distinct from old_account then
    insert into acf_private.employee_identity_log(employee_id,actor_id,field,old_value,new_value)
    values(new.id,(new.raw_app_meta_data->>'acf_account_actor')::uuid,'login_account',old_account,new_account);
  end if;
  return new;
end;
$$;
