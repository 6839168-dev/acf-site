create or replace function acf_private.allowed(flag text) returns boolean language sql stable security definer set search_path to '' as $function$
 select coalesce((select active and case when exists(select 1 from acf_private.system_owner o where o.user_id=auth.uid()) then flag in ('admin','leader','write','active') else case flag when 'admin' then is_admin when 'leader' then is_leader when 'write' then can_write when 'active' then true else false end end from public.profiles where id=auth.uid()),false)
$function$;
create or replace function acf_private.protect_system_owner() returns trigger language plpgsql security definer set search_path to '' as $function$
begin
 if exists(select 1 from acf_private.system_owner where user_id=old.id) then
  if tg_op='DELETE' then raise exception '总管理员资料受保护'; end if;
  if (to_jsonb(new)-'display_name') is distinct from (to_jsonb(old)-'display_name') or (auth.uid() is distinct from old.id and new is distinct from old) then raise exception '总管理员资料受保护'; end if;
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $function$;
drop trigger protect_system_owner on public.profiles;
create trigger protect_system_owner before update or delete on public.profiles for each row execute function acf_private.protect_system_owner();