begin;
do $$
declare
 boss uuid=gen_random_uuid(); worker uuid=gen_random_uuid(); other uuid=gen_random_uuid(); new_id uuid=gen_random_uuid();
 payload jsonb;
begin
 insert into auth.users(id,email) select id,encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid' from (values(boss),(worker),(other)) as fixture_users(id);
 insert into public.profiles(id,display_name,is_leader,can_create_employees)
 values (boss,'授权领导',true,true),(worker,'被授权人',false,false),(other,'其他领导',true,true);
 insert into public.team_members values(boss,worker);
 perform set_config('request.jwt.claim.sub',boss::text,true);
 perform public.set_report_delegation(worker,worker,'can_create_employees',true);
 payload=jsonb_build_object('acf_provision',jsonb_build_object('actor',worker,'team',boss,'name','新员工'));
 insert into auth.users(email,id,raw_app_meta_data) values(encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid',new_id,payload);
 if not exists(select from public.team_members where leader_id=boss and employee_id=new_id) then raise exception 'missing membership';end if;
 begin insert into auth.users(email,id,raw_app_meta_data) values(encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid',gen_random_uuid(),jsonb_set(payload,'{acf_provision,team}',to_jsonb(other)));
 raise exception 'cross team creation accepted'; exception when raise_exception then if sqlerrm<>'没有在该团队创建员工的权限' then raise;end if;end;
 perform public.set_report_delegation(worker,worker,'can_create_employees',false);
 begin insert into auth.users(email,id,raw_app_meta_data) values(encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid',gen_random_uuid(),payload);
 raise exception 'revoked creation accepted'; exception when raise_exception then if sqlerrm<>'没有在该团队创建员工的权限' then raise;end if;end;
end $$;
rollback;
