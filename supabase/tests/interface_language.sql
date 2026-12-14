begin;
-- Supply a distinct internal mailbox for each synthetic Auth user in this transaction.
alter table auth.users alter column email set default (encode(sha256(gen_random_uuid()::text::bytea),'hex') || '@login.acf.invalid');
create temporary table language_test(id uuid);
insert into language_test values(gen_random_uuid());
insert into auth.users(id) select id from language_test;
insert into public.profiles(id,display_name) select id,'三语测试' from language_test;
select set_config('request.jwt.claim.sub',id::text,true) from language_test;
set local role authenticated;
insert into public.user_preferences(user_id,default_shift,quick_words) values(auth.uid(),'夜班',array['Guardado / 保存']);
select public.set_interface_language('es');
do $$
begin
 if not exists(select from public.user_preferences where user_id=auth.uid() and interface_language='es' and default_shift='夜班' and quick_words=array['Guardado / 保存'])
 then raise exception 'preference mismatch'; end if;
 begin perform public.set_interface_language('xx');raise exception 'invalid language accepted';exception when check_violation then null;end;
end $$;
rollback;
