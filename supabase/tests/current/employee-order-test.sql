-- Persistent management ordering must be owned by the system administrator.
begin;
do $test$
declare absent int; admins int;
begin
 if not exists(select 1 from information_schema.columns where table_schema='public'
    and table_name='profiles' and column_name='display_order')
 then raise exception 'Employee order column missing'; end if;
 select count(*) into absent from public.profiles
   where retired_at is null and not is_admin and display_order is null;
 if absent<>0 then raise exception 'Active employee order missing'; end if;
 if pg_catalog.has_function_privilege('anon',
      'public.move_employee_order(uuid,uuid,bigint,bigint)','EXECUTE')
    or not pg_catalog.has_function_privilege('authenticated',
      'public.move_employee_order(uuid,uuid,bigint,bigint)','EXECUTE')
 then raise exception 'Employee reorder function grants incorrect';end if;
 if to_regclass('public.employee_display_order_seq') is null
 then raise exception 'New employee order sequence missing';end if;
end $test$;
rollback;
