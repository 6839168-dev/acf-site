-- Isolated arrangement/notice publishing lifecycle, rolled back after verification.
begin;
create temporary table pub_actors(admin uuid,leader_a uuid,leader_b uuid,emp_a uuid,emp_b uuid,emp_off uuid,granted uuid,admin_session uuid,d date);
insert into pub_actors values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),acf_private.factory_today()+1);
insert into auth.users(id,email)
 select id,encode(sha256(id::text::bytea),'hex')||'@login.acf.invalid'
 from (select admin id from pub_actors union all select leader_a from pub_actors union all select leader_b from pub_actors
       union all select emp_a from pub_actors union all select emp_b from pub_actors union all select emp_off from pub_actors
       union all select granted from pub_actors) q;
insert into public.profiles(id,display_name,is_admin,is_leader,active)
 select admin,'pub admin',false,false,true from pub_actors
 union all select leader_a,'pub leader A',false,true,true from pub_actors
 union all select leader_b,'pub leader B',false,true,true from pub_actors
 union all select emp_a,'pub employee A',false,false,true from pub_actors
 union all select emp_b,'pub employee B',false,false,true from pub_actors
 union all select emp_off,'pub employee off',false,false,false from pub_actors
 union all select granted,'pub granted employee',false,false,true from pub_actors;
-- Sole administrator fixture, mirroring owner-email-change-test.sql.
alter table public.profiles disable trigger guard_sole_admin_profile;
update public.profiles set is_admin=true where id=(select admin from pub_actors);
alter table public.profiles enable trigger guard_sole_admin_profile;
insert into acf_private.system_owner(user_id) select admin from pub_actors;
insert into auth.sessions(id,user_id,created_at,updated_at)
 select admin_session,admin,now(),now() from pub_actors;
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true)
from acf_private.report_system_state;
grant select on pub_actors to authenticated;
set local role authenticated;
do $test$
declare f pub_actors; draft uuid; draft2 uuid; token uuid; token2 uuid; pub uuid; notice uuid;
 ver integer; read_time timestamptz; again timestamptz; payload jsonb;
begin
 select * into strict f from pub_actors;

 -- Default recipient selection: only enabled employees; disabled excluded.
 perform set_config('request.jwt.claim.sub',f.leader_a::text,true);
 if exists(select 1 from public.publication_recipient_candidates() where employee_id=f.emp_off) then
  raise exception 'disabled account offered as recipient'; end if;
 if not exists(select 1 from public.publication_recipient_candidates()
               where employee_id=f.emp_a and default_selected) then
  raise exception 'enabled employee not default-selected'; end if;
 if exists(select 1 from public.publication_recipient_candidates()
           where employee_id in (f.leader_a,f.leader_b,f.admin) and default_selected) then
  raise exception 'leader/admin default-selected'; end if;
 if not exists(select 1 from public.publication_recipient_candidates() where employee_id=f.admin) then
  raise exception 'admin missing from candidates'; end if;

 -- An employee without a grant cannot publish or even keep a draft.
 perform set_config('request.jwt.claim.sub',f.emp_a::text,true);
 begin perform public.save_publication_draft('arrangement',
   jsonb_build_object('period_start',f.d,'period_end',f.d,'items','[{"content":"x"}]'::jsonb),array[f.emp_b]);
  raise exception 'unauthorized draft accepted';
 exception when raise_exception then if sqlerrm<>'没有发布权限' then raise; end if; end;
 if exists(select 1 from public.publication_recipient_candidates()) then
  raise exception 'candidates leaked to unauthorized employee'; end if;

 -- Leader A drafts an arrangement for employee A only; a second draft with
 -- a different recipient set must not merge into the first.
 perform set_config('request.jwt.claim.sub',f.leader_a::text,true);
 payload:=jsonb_build_object('period_start',f.d,'period_end',f.d+1,'items','[{"content":"第一项"}]'::jsonb);
 draft:=public.save_publication_draft('arrangement',payload,array[f.emp_a]);
 if public.save_publication_draft('arrangement',
      jsonb_build_object('period_start',f.d,'period_end',f.d+1,'items','[{"content":"第二项"}]'::jsonb),
      array[f.emp_a])<>draft then
  raise exception 'same-audience draft did not append'; end if;
 draft2:=public.save_publication_draft('arrangement',
   jsonb_build_object('period_start',f.d,'period_end',f.d+1,'items','[{"content":"给B的"}]'::jsonb),array[f.emp_b]);
 if draft2=draft then raise exception 'different-audience drafts merged'; end if;
 if (select jsonb_array_length(items) from public.my_publication_drafts('arrangement') where id=draft)<>2 then
  raise exception 'appended draft items missing'; end if;
 -- Private drafts are invisible to other leaders.
 perform set_config('request.jwt.claim.sub',f.leader_b::text,true);
 if exists(select 1 from public.my_publication_drafts('arrangement')) then
  raise exception 'private draft leaked to another leader'; end if;
 perform set_config('request.jwt.claim.sub',f.leader_a::text,true);

 -- Publishing with no recipients is refused; the draft survives.
 select change_token into strict token from public.my_publication_drafts('arrangement') where id=draft2;
 perform public.update_publication_draft(draft2,token,
   jsonb_build_object('period_start',f.d,'period_end',f.d+1,'items','[{"content":"给B的"}]'::jsonb),'{}');
 select change_token into strict token from public.my_publication_drafts('arrangement') where id=draft2;
 begin perform public.publish_publication_draft(draft2,token);
  raise exception 'publish without recipients accepted';
 exception when raise_exception then if sqlerrm<>'请选择接收人' then raise; end if; end;
 -- Publishing to a disabled account is refused too.
 perform public.update_publication_draft(draft2,token,
   jsonb_build_object('period_start',f.d,'period_end',f.d+1,'items','[{"content":"给B的"}]'::jsonb),array[f.emp_off]);
 select change_token into strict token from public.my_publication_drafts('arrangement') where id=draft2;
 begin perform public.publish_publication_draft(draft2,token);
  raise exception 'publish to disabled account accepted';
 exception when raise_exception then if sqlerrm<>'接收人包含停用或不存在的账号' then raise; end if; end;
 perform public.delete_publication_draft(draft2,token);

 -- Publish the arrangement to employee A.
 select change_token into strict token from public.my_publication_drafts('arrangement') where id=draft;
 pub:=public.publish_publication_draft(draft,token);
 if exists(select 1 from public.my_publication_drafts('arrangement') where id=draft) then
  raise exception 'published draft not consumed'; end if;

 -- Recipient sees it unread; non-recipients do not. Unread cannot be hidden.
 perform set_config('request.jwt.claim.sub',f.emp_a::text,true);
 if not exists(select 1 from public.my_publications('arrangement')
               where id=pub and version=1 and read_at is null and not hidden and not is_updated) then
  raise exception 'recipient cannot see unread arrangement'; end if;
 if not exists(select 1 from public.my_unread_publications() where id=pub) then
  raise exception 'unread reminder missing'; end if;
 begin perform public.hide_publication(pub,1);
  raise exception 'unread dismissal accepted';
 exception when raise_exception then if sqlerrm<>'未读内容不能清除' then raise; end if; end;
 perform set_config('request.jwt.claim.sub',f.emp_b::text,true);
 if exists(select 1 from public.my_publications('arrangement') where id=pub) then
  raise exception 'non-recipient can read arrangement'; end if;
 begin perform public.read_publication(pub,1);
  raise exception 'non-recipient read accepted';
 exception when raise_exception then if sqlerrm<>'无法确认阅读' then raise; end if; end;

 -- Leader B manages leader A's publication: recipient-only change adds
 -- employee B without a new version; employee A stays unread either way.
 perform set_config('request.jwt.claim.sub',f.leader_b::text,true);
 select change_token into strict token from public.managed_publications('arrangement') where id=pub;
 token2:=token;
 payload:=jsonb_build_object('period_start',f.d,'period_end',f.d+1,
   'items','[{"content":"第一项"},{"content":"第二项"}]'::jsonb);
 ver:=public.update_publication(pub,token,payload,array[f.emp_a,f.emp_b]);
 if ver<>1 then raise exception 'recipient-only change created a version'; end if;
 -- No-op update: same content and list returns current version, no audit.
 select change_token into strict token from public.managed_publications('arrangement') where id=pub;
 if public.update_publication(pub,token,payload,array[f.emp_b,f.emp_a])<>1 then
  raise exception 'no-op update changed version'; end if;
 if (select count(*) from public.publication_history(pub))<>2 then
  raise exception 'no-op update wrote audit'; end if;
 -- Stale token (from before the recipient change) is rejected.
 begin perform public.update_publication(pub,token2,payload,array[f.emp_a]);
  raise exception 'stale-token update accepted';
 exception when raise_exception then if sqlerrm<>'内容已变化，请刷新后重试' then raise; end if; end;

 -- Both recipients read version 1; reading is idempotent and keeps time.
 perform set_config('request.jwt.claim.sub',f.emp_a::text,true);
 read_time:=public.read_publication(pub,1);
 again:=public.read_publication(pub,1);
 if again<>read_time then raise exception 'read confirmation not stable'; end if;
 if exists(select 1 from public.my_unread_publications() where id=pub) then
  raise exception 'read item still reminded'; end if;
 perform set_config('request.jwt.claim.sub',f.emp_b::text,true);
 perform public.read_publication(pub,1);
 -- Hiding affects only the caller's current version.
 perform public.hide_publication(pub,1);
 if not exists(select 1 from public.my_publications('arrangement') where id=pub and hidden) then
  raise exception 'hide not recorded for caller'; end if;
 perform set_config('request.jwt.claim.sub',f.emp_a::text,true);
 if exists(select 1 from public.my_publications('arrangement') where id=pub and hidden) then
  raise exception 'hide leaked to another recipient'; end if;

 -- Content change by leader B: new version, everyone re-reads, the old
 -- hide no longer applies, and reading the old version is rejected.
 perform set_config('request.jwt.claim.sub',f.leader_b::text,true);
 select change_token into strict token from public.managed_publications('arrangement') where id=pub;
 ver:=public.update_publication(pub,token,
   jsonb_build_object('period_start',f.d,'period_end',f.d+2,
     'items','[{"content":"第一项"},{"content":"第二项"},{"content":"追加项"}]'::jsonb),
   array[f.emp_a,f.emp_b]);
 if ver<>2 then raise exception 'content change did not create version 2'; end if;
 perform set_config('request.jwt.claim.sub',f.emp_b::text,true);
 if not exists(select 1 from public.my_publications('arrangement')
               where id=pub and version=2 and read_at is null and not hidden and is_updated) then
  raise exception 'new version not unread/visible after content change'; end if;
 begin perform public.read_publication(pub,1);
  raise exception 'old-version read accepted';
 exception when raise_exception then if sqlerrm<>'内容已更新，请查看最新内容' then raise; end if; end;
 perform public.read_publication(pub,2);
 perform set_config('request.jwt.claim.sub',f.emp_a::text,true);
 if not exists(select 1 from public.my_unread_publications() where id=pub and version=2) then
  raise exception 'content change did not re-remind other recipient'; end if;
 perform public.read_publication(pub,2);

 -- Recipient-only removal: employee B loses access, history is retained,
 -- employee A's read state is preserved.
 perform set_config('request.jwt.claim.sub',f.leader_a::text,true);
 select change_token into strict token from public.managed_publications('arrangement') where id=pub;
 ver:=public.update_publication(pub,token,
   jsonb_build_object('period_start',f.d,'period_end',f.d+2,
     'items','[{"content":"第一项"},{"content":"第二项"},{"content":"追加项"}]'::jsonb),
   array[f.emp_a]);
 if ver<>2 then raise exception 'removal created a version'; end if;
 perform set_config('request.jwt.claim.sub',f.emp_b::text,true);
 if exists(select 1 from public.my_publications('arrangement') where id=pub) then
  raise exception 'removed recipient still has access'; end if;
 perform set_config('request.jwt.claim.sub',f.emp_a::text,true);
 if not exists(select 1 from public.my_publications('arrangement')
               where id=pub and version=2 and read_at is not null) then
  raise exception 'unaffected recipient lost read state'; end if;
 -- Re-adding employee B restores access with prior read state intact.
 perform set_config('request.jwt.claim.sub',f.leader_a::text,true);
 select change_token into strict token from public.managed_publications('arrangement') where id=pub;
 perform public.update_publication(pub,token,
   jsonb_build_object('period_start',f.d,'period_end',f.d+2,
     'items','[{"content":"第一项"},{"content":"第二项"},{"content":"追加项"}]'::jsonb),
   array[f.emp_a,f.emp_b]);
 perform set_config('request.jwt.claim.sub',f.emp_b::text,true);
 if not exists(select 1 from public.my_publications('arrangement')
               where id=pub and version=2 and read_at is not null) then
  raise exception 're-added recipient lost retained read history'; end if;

 -- Audit: original publisher stays leader A, actors recorded per action.
 perform set_config('request.jwt.claim.sub',f.leader_b::text,true);
 if exists(select 1 from public.publication_history(pub) where original_publisher<>f.leader_a) then
  raise exception 'audit original publisher wrong'; end if;
 if not exists(select 1 from public.publication_history(pub)
               where action='update_content' and actor=f.leader_b and version=2) then
  raise exception 'audit content update missing'; end if;
 if not exists(select 1 from public.publication_history(pub)
               where action='update_recipients' and actor=f.leader_b) then
  raise exception 'audit recipient update missing'; end if;

 -- Revocation by another leader removes recipient access and reminders,
 -- while management history remains.
 select change_token into strict token from public.managed_publications('arrangement') where id=pub;
 perform public.revoke_publication(pub,token);
 perform set_config('request.jwt.claim.sub',f.emp_a::text,true);
 if exists(select 1 from public.my_publications('arrangement') where id=pub)
    or exists(select 1 from public.my_unread_publications() where id=pub) then
  raise exception 'revoked publication still visible to recipient'; end if;
 perform set_config('request.jwt.claim.sub',f.leader_a::text,true);
 if not exists(select 1 from public.managed_publications('arrangement')
               where id=pub and status='revoked') then
  raise exception 'revoked history missing from management view'; end if;
 if not exists(select 1 from public.publication_history(pub) where action='revoke' and actor=f.leader_b) then
  raise exception 'audit revoke missing'; end if;

 -- Leaders can send to leaders and the admin can send to a leader; a
 -- leader recipient must still confirm personally (management view does
 -- not count as reading).
 perform set_config('request.jwt.claim.sub',f.admin::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin,'session_id',f.admin_session,'role','authenticated')::text,true);
 draft:=public.save_publication_draft('notice',
   jsonb_build_object('title','停电通知','items','[{"content":"明天下午停电两小时"}]'::jsonb),
   array[f.leader_a,f.emp_a]);
 select change_token into strict token from public.my_publication_drafts('notice') where id=draft;
 notice:=public.publish_publication_draft(draft,token);
 perform set_config('request.jwt.claim.sub',f.leader_a::text,true);
 if exists(select 1 from public.managed_publications('notice') where id=notice) is not true then
  raise exception 'leader cannot manage notice'; end if;
 if not exists(select 1 from public.my_unread_publications() where id=notice) then
  raise exception 'management view counted as personal read'; end if;
 perform public.read_publication(notice,1);
 if exists(select 1 from public.my_unread_publications() where id=notice) then
  raise exception 'leader personal read not recorded'; end if;
 -- Admin edits the notice content: version 2, recipients re-read.
 perform set_config('request.jwt.claim.sub',f.admin::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin,'session_id',f.admin_session,'role','authenticated')::text,true);
 select change_token into strict token from public.managed_publications('notice') where id=notice;
 ver:=public.update_publication(notice,token,
   jsonb_build_object('title','停电通知（更新）','items','[{"content":"明天下午停电三小时"}]'::jsonb),
   array[f.leader_a,f.emp_a]);
 if ver<>2 then raise exception 'admin notice edit did not create version 2'; end if;
 perform set_config('request.jwt.claim.sub',f.emp_a::text,true);
 if not exists(select 1 from public.my_publications('notice')
               where id=notice and version=2 and title='停电通知（更新）' and read_at is null) then
  raise exception 'updated notice not delivered'; end if;

 -- An employee holding an explicit grant may publish that kind only.
 reset role;
 insert into acf_private.operation_grants(holder,permission,granted_by)
 values(f.granted,'can_publish_notices',f.admin);
 set local role authenticated;
 perform set_config('request.jwt.claim.sub',f.granted::text,true);
 draft:=public.save_publication_draft('notice',
   jsonb_build_object('title','授权通知','items','[{"content":"正文"}]'::jsonb),array[f.emp_a]);
 select change_token into strict token from public.my_publication_drafts('notice') where id=draft;
 perform public.publish_publication_draft(draft,token);
 begin perform public.save_publication_draft('arrangement',
   jsonb_build_object('period_start',f.d,'period_end',f.d,'items','[{"content":"x"}]'::jsonb),array[f.emp_a]);
  raise exception 'notice grant leaked into arrangements';
 exception when raise_exception then if sqlerrm<>'没有发布权限' then raise; end if; end;
 -- A recipient disabled after publishing may be kept on a content update;
 -- they stop counting as pending but the update is not blocked.
 select id into strict notice from public.managed_publications('notice')
 where title='授权通知';
 reset role;
 update public.profiles set active=false where id=f.emp_a;
 set local role authenticated;
 perform set_config('request.jwt.claim.sub',f.granted::text,true);
 select change_token into strict token from public.managed_publications('notice') where id=notice;
 ver:=public.update_publication(notice,token,
   jsonb_build_object('title','授权通知','items','[{"content":"更新正文"}]'::jsonb),array[f.emp_a]);
 if ver<>2 then raise exception 'keeping disabled recipient blocked the update'; end if;
 if not exists(select 1 from public.managed_publications('notice') n,
   jsonb_array_elements(n.recipients) r
   where n.id=notice and (r->>'employee_id')::uuid=f.emp_a and not (r->>'active')::boolean) then
  raise exception 'disabled recipient not flagged inactive'; end if;
end $test$;
reset role;
rollback;
