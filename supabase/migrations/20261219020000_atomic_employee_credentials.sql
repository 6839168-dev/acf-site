-- Short-lived, single-use authorization for a trusted Auth admin update.
create table acf_private.employee_auth_changes (
 id uuid primary key default gen_random_uuid(),
 actor uuid not null, employee uuid not null, operation text not null,
 expires_at timestamptz not null default (now()+interval '2 minutes')
);
revoke all on acf_private.employee_auth_changes from public,anon,authenticated;

create function public.prepare_employee_auth_change(employee uuid,operation text)
returns uuid language plpgsql security definer set search_path='' as $$
declare capability text; ticket uuid;
begin
 capability:=case operation when 'reset_password' then 'can_reset_passwords' when 'rename_account' then 'can_rename_accounts' end;
 if capability is null or not acf_private.operation_identity_access(capability,employee)
 or not exists(select 1 from public.profiles p where p.id=employee and not p.is_admin and p.retired_at is null)
 then raise exception '无权修改该账号'; end if;
 delete from acf_private.employee_auth_changes where expires_at<=now();
 insert into acf_private.employee_auth_changes(actor,employee,operation)
 values(auth.uid(),employee,operation) returning id into ticket;
 return ticket;
end $$;
revoke all on function public.prepare_employee_auth_change(uuid,text) from public,anon;
grant execute on function public.prepare_employee_auth_change(uuid,text) to authenticated;

create function acf_private.finish_employee_auth_change()
returns trigger language plpgsql security definer set search_path='' as $$
declare change acf_private.employee_auth_changes;
begin
 delete from acf_private.employee_auth_changes where id=(new.raw_app_meta_data->>'acf_change_id')::uuid
 and employee=new.id and expires_at>now() returning * into change;
 if not found then raise exception '无权修改该账号'; end if;
 delete from auth.sessions where user_id=new.id;
 perform acf_private.log_management_actor(change.actor,change.operation,new.id,null);
 return new;
end $$;
revoke all on function acf_private.finish_employee_auth_change() from public,anon,authenticated;
create trigger acf_finish_employee_auth_change after update on auth.users
for each row when (new.raw_app_meta_data->>'acf_change_id' is not null and
 new.raw_app_meta_data->>'acf_change_id' is distinct from old.raw_app_meta_data->>'acf_change_id')
execute function acf_private.finish_employee_auth_change();
