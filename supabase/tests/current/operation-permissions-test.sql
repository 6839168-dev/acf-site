begin;
do $$ begin
 if not acf_private.fixed_operation('employee','can_write') then raise exception 'employee basic right missing'; end if;
 if acf_private.fixed_operation('employee','can_approve_reports') then raise exception 'employee approval leaked'; end if;
 if not acf_private.fixed_operation('leader','can_approve_reports') then raise exception 'leader approval missing'; end if;
 if acf_private.fixed_operation('leader','can_purge_reports') then raise exception 'leader purge leaked'; end if;
 if not acf_private.fixed_operation('admin','can_purge_reports') then raise exception 'admin right missing'; end if;
 if acf_private.fixed_operation('unknown','can_write') then raise exception 'unknown role allowed'; end if;
end $$;
rollback;
