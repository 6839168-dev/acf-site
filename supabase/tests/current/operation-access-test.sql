begin;
do $$ begin
 if acf_private.operation_allowed('can_write') then raise exception 'anonymous write allowed'; end if;
 if acf_private.operation_can_review(null) then raise exception 'anonymous approval allowed'; end if;
 if acf_private.operation_identity_access('can_reset_passwords',null) then raise exception 'anonymous identity access allowed'; end if;
 if has_function_privilege('anon','acf_private.operation_allowed(text)','EXECUTE') then raise exception 'anonymous helper exposed'; end if;
 if has_function_privilege('authenticated','acf_private.operation_identity_access(text,uuid)','EXECUTE') then raise exception 'internal identity helper exposed'; end if;
end $$;
rollback;
