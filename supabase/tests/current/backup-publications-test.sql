-- Disposable isolated regression: publication_* sections and the plan
-- recycle bin round-trip through business and full backup export, preflight
-- and restore. Rolls back.
begin;
do $$begin
 if exists(select from public.profiles) or exists(select from auth.users) then
   raise exception '备份扩列测试仅允许在无账号的隔离数据库运行';
 end if;
end $$;
create temporary table actors(employee uuid,leader uuid,admin_id uuid,session_id uuid,d date,pub uuid,audit_id bigint);
insert into actors select gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),acf_private.factory_today(),gen_random_uuid(),null;
insert into auth.users(id,email) select fixture_users.id,encode(sha256(gen_random_uuid()::text::bytea),'hex')||'@login.acf.invalid' from (select unnest(array[employee,leader,admin_id]) from actors) as fixture_users(id);
insert into auth.sessions(id,user_id) select session_id,admin_id from actors;
insert into public.profiles(id,display_name,is_leader,is_admin) select employee,'backup employee',false,false from actors union all select leader,'backup supervisor',true,false from actors union all select admin_id,'backup administrator',false,false from actors;
do $$begin
 if exists(select 1 from pg_trigger where tgrelid='public.profiles'::regclass and tgname='guard_sole_admin_profile') then
  alter table public.profiles disable trigger guard_sole_admin_profile;
 end if;
end $$;
update public.profiles set is_admin=true where id=(select admin_id from actors);
do $$begin
 if exists(select 1 from pg_trigger where tgrelid='public.profiles'::regclass and tgname='guard_sole_admin_profile') then
  alter table public.profiles enable trigger guard_sole_admin_profile;
 end if;
end $$;
insert into acf_private.system_owner(user_id) select admin_id from actors;
insert into public.plan_versions(user_id,period_start,period_end,revision,items,recorded_by)
 select employee,d,d+6,2,'[]'::jsonb,leader from actors;
insert into public.plan_recycle_bin(user_id,period_start,period_end,deletion_revision,items,deleted_by,deleted_by_name,deletion_reason)
 select employee,d,d+6,2,'[{"content":"recycled plan"}]'::jsonb,leader,'backup supervisor','test' from actors;
insert into public.publication_drafts(author_id,kind,period_start,period_end,items,recipients)
 select leader,'arrangement',d,d+6,'[{"content":"draft item"}]'::jsonb,array[employee] from actors;
insert into public.publications(id,kind,status,current_version,original_publisher)
 select pub,'notice','published',1,leader from actors;
insert into public.publication_versions(publication_id,version,title,items,recorded_by)
 select pub,1,'Notice title','[{"content":"notice body"}]'::jsonb,leader from actors;
insert into public.publication_recipients(publication_id,recipient_id,added_by)
 select pub,employee,leader from actors;
insert into public.publication_reads(publication_id,recipient_id,version)
 select pub,employee,1 from actors;
insert into public.publication_hides(publication_id,recipient_id,version)
 select pub,employee,1 from actors;
insert into acf_private.publication_audit(publication_id,kind,action,version,original_publisher,actor,recipients)
 select pub,'notice','publish',1,leader,leader,array[employee] from actors;
update actors a set audit_id=(select max(id) from acf_private.publication_audit);
select set_config('request.headers',jsonb_build_object('x-report-generation',generation)::text,true) from acf_private.report_system_state;
create temporary table saved(backup jsonb);
grant select on actors to authenticated;
-- Test-only, rolled back: recompute checksums for tampered fixtures.
grant execute on function acf_private.backup_checksum(jsonb),acf_private.backup_canonical(jsonb) to authenticated;
grant select,insert,update,delete on saved to authenticated;
set local role authenticated;
do $test$
declare f actors; backup jsonb; preview jsonb; receipt jsonb; tampered jsonb; section text;
begin
 select * into f from actors;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin_id,'session_id',f.session_id)::text,true);
 backup:=public.export_business_backup();
 foreach section in array array['plan_recycle_bin','publication_drafts','publications','publication_versions',
  'publication_recipients','publication_reads','publication_hides','publication_audit'] loop
  if jsonb_typeof(backup->'data'->section) is distinct from 'array'
   or jsonb_array_length(backup->'data'->section)<>1
   or (backup->'counts'->>section)::integer<>1
  then raise exception 'business backup section missing: %',section;end if;
 end loop;
 preview:=public.preview_backup_restore(backup);
 if preview->>'kind'<>'business' or (preview->>'missing_current_employees')::bigint<>0
  or (preview->>'retired_current_employees')::bigint<>0
  or (preview->'counts'->>'publication_audit')::integer<>1
  or (preview->'current_counts'->>'publications')::integer<>1
 then raise exception 'business preflight mismatch';end if;
 -- A pre-expansion backup without the new sections still previews, with
 -- those sections counted as empty; unknown extra sections are rejected.
 tampered:=jsonb_set(backup,'{data}',(backup->'data')-'publication_reads'-'publication_audit');
 tampered:=jsonb_set(tampered,'{counts}',(tampered->'counts')-'publication_reads'-'publication_audit');
 tampered:=jsonb_set(tampered,'{checksum}',to_jsonb(acf_private.backup_checksum(tampered->'data')));
 preview:=public.preview_backup_restore(tampered);
 if (preview->'counts'->>'publication_reads')::integer<>0
  or (preview->'counts'->>'publication_audit')::integer<>0
 then raise exception 'legacy backup sections not read as empty';end if;
 tampered:=jsonb_set(backup,'{data}',(backup->'data')||'{"unknown_section":[]}'::jsonb);
 tampered:=jsonb_set(tampered,'{checksum}',to_jsonb(acf_private.backup_checksum(tampered->'data')));
 begin perform public.preview_backup_restore(tampered);raise exception 'unknown section accepted';
 exception when raise_exception then if sqlerrm<>'备份数据结构无效' then raise;end if;end;
 -- Historical recipients need not resolve to a current profile.
 tampered:=backup;
 tampered:=jsonb_set(tampered,'{data,publication_recipients,0,recipient_id}',to_jsonb(gen_random_uuid()::text));
 tampered:=jsonb_set(tampered,'{checksum}',to_jsonb(acf_private.backup_checksum(tampered->'data')));
 if (public.preview_backup_restore(tampered)->>'missing_current_employees')::bigint<>0
 then raise exception 'historical recipient blocked preflight';end if;
 -- A draft author is a record owner and must resolve.
 tampered:=backup;
 tampered:=jsonb_set(tampered,'{data,publication_drafts,0,author_id}',to_jsonb(gen_random_uuid()::text));
 tampered:=jsonb_set(tampered,'{checksum}',to_jsonb(acf_private.backup_checksum(tampered->'data')));
 preview:=public.preview_backup_restore(tampered);
 if (preview->>'missing_current_employees')::bigint<>1 or preview->>'restore_enabled'<>'false'
 then raise exception 'missing draft author not reported';end if;
 insert into saved values(backup);
end $test$;
reset role;
-- Mutate publication and plan-bin state after the export; the restore must
-- overwrite it verbatim, including the audit identity value.
delete from public.publication_hides where true;
delete from public.publication_reads where true;
update public.publication_versions set title='Changed title' where publication_id=(select pub from actors);
delete from public.plan_recycle_bin where true;
insert into public.publications(id,kind,status,current_version,original_publisher)
 select gen_random_uuid(),'notice','published',1,leader from actors;
set local role authenticated;
do $test$
declare f actors; backup jsonb; preview jsonb; receipt jsonb;
begin
 select * into f from actors;
 select s.backup into backup from saved s;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin_id,'session_id',f.session_id)::text,true);
 preview:=public.preview_backup_restore(backup);
 receipt:=public.restore_business_backup(backup,preview->>'current_business_checksum');
 if receipt->>'restored'<>'true' or receipt->>'restored_checksum'<>backup->>'checksum'
 then raise exception 'business restore receipt mismatch';end if;
 -- Tables have no client grants; verify through a fresh export.
 backup:=public.export_business_backup();
 if jsonb_array_length(backup->'data'->'publications')<>1
  or backup->'data'->'publication_versions'->0->>'title'<>'Notice title'
  or jsonb_array_length(backup->'data'->'publication_reads')<>1
  or jsonb_array_length(backup->'data'->'publication_hides')<>1
  or jsonb_array_length(backup->'data'->'plan_recycle_bin')<>1
 then raise exception 'business restore publication state mismatch';end if;
 if (backup->'data'->'publication_audit'->0->>'id')::bigint<>f.audit_id
 then raise exception 'publication audit identity not preserved';end if;
end $test$;
reset role;
-- Then prove the full backup (which nests the same business sections)
-- restores the publication state too.
delete from public.publication_hides where true;
delete from public.publication_reads where true;
update public.publication_versions set title='Changed title' where publication_id=(select pub from actors);
delete from public.plan_recycle_bin where true;
set local role authenticated;
do $test$
declare f actors; backup jsonb; preview jsonb; receipt jsonb;
begin
 select * into f from actors;
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin_id,'session_id',f.session_id)::text,true);
 -- The business restore rotated the generation; refresh the request header.
 perform set_config('request.headers',jsonb_build_object('x-report-generation',public.report_generation())::text,true);
 -- Snapshot the mutated state as a full backup, mutate again, restore.
 backup:=public.export_full_backup();
 if jsonb_array_length(backup->'data'->'business'->'publications')<>1
  or jsonb_array_length(backup->'data'->'business'->'publication_audit')<>1
 then raise exception 'full backup publication sections missing';end if;
 preview:=public.preview_backup_restore(backup);
 if preview->>'kind'<>'full' or preview->>'restore_enabled'<>'true'
 then raise exception 'full preflight mismatch';end if;
 receipt:=public.restore_full_backup(backup,preview->>'current_full_checksum');
 if receipt->>'restored'<>'true' or receipt->>'restored_checksum'<>backup->>'checksum'
 then raise exception 'full restore receipt mismatch';end if;
 backup:=public.export_business_backup();
 if backup->'data'->'publication_versions'->0->>'title'<>'Changed title'
 then raise exception 'full restore publication mismatch';end if;
 if (backup->'data'->'publication_audit'->0->>'id')::bigint<>f.audit_id
 then raise exception 'full restore audit identity mismatch';end if;
end $test$;
reset role;
-- The audit sequence must continue past the restored identity.
insert into acf_private.publication_audit(publication_id,kind,action,version,original_publisher,actor,recipients)
 select pub,'notice','update_content',1,leader,leader,array[employee] from actors;
do $$begin
 if (select max(id) from acf_private.publication_audit)<=(select audit_id from actors)
 then raise exception 'publication audit sequence not advanced';end if;
end $$;
-- Restoring a pre-expansion backup overwrites the new sections with empty.
set local role authenticated;
do $test$
declare f actors; legacy jsonb; preview jsonb; receipt jsonb; section text;
begin
 select * into f from actors;
 select s.backup into legacy from saved s;
 foreach section in array array['plan_recycle_bin','publication_drafts','publications',
  'publication_versions','publication_recipients','publication_reads',
  'publication_hides','publication_audit'] loop
  legacy:=jsonb_set(legacy,'{data}',(legacy->'data')-section);
  legacy:=jsonb_set(legacy,'{counts}',(legacy->'counts')-section);
 end loop;
 legacy:=jsonb_set(legacy,'{checksum}',to_jsonb(acf_private.backup_checksum(legacy->'data')));
 perform set_config('request.jwt.claim.sub',f.admin_id::text,true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin_id,'session_id',f.session_id)::text,true);
 perform set_config('request.headers',jsonb_build_object('x-report-generation',public.report_generation())::text,true);
 preview:=public.preview_backup_restore(legacy);
 receipt:=public.restore_business_backup(legacy,preview->>'current_business_checksum');
 if receipt->>'restored'<>'true' then raise exception 'legacy restore failed';end if;
 legacy:=public.export_business_backup();
 if jsonb_array_length(legacy->'data'->'publications')<>0
  or jsonb_array_length(legacy->'data'->'publication_audit')<>0
  or jsonb_array_length(legacy->'data'->'plan_recycle_bin')<>0
 then raise exception 'legacy restore did not clear new sections';end if;
end $test$;
reset role;
rollback;
