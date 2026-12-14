alter table public.user_preferences add column interface_language text
 check (interface_language in ('zh-CN','en','es'));

create function public.set_interface_language(selected text) returns void
language sql security invoker set search_path='' as $$
 insert into public.user_preferences(user_id,interface_language) values(auth.uid(),selected)
 on conflict(user_id) do update set interface_language=excluded.interface_language
$$;
revoke all on function public.set_interface_language(text) from public,anon;
grant execute on function public.set_interface_language(text) to authenticated;
