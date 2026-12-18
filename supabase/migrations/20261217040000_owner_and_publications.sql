-- ACF 新系统完整替换旧系统：批次 3/4 账号/发布
-- 由 supabase/design/ 原文按 CI fresh 安装序生成，未改写逻辑；
-- 每节文件头标注源文件。design 文件保留作源，CI 改跑本迁移。
-- 前置：20261217010000_clear_legacy_data.sql 已清空旧账号与测试数据。
-- 本文件为单事务：任一语句失败整批回滚。
begin;

-- ===== 源文件：supabase/design/sole-owner.sql（原文） =====
-- Candidate only. Apply after all legacy regression fixtures have rolled back.
-- Refuse ambiguous installations rather than silently reassigning the owner.
do $$
begin
 if exists(select 1 from public.profiles p where p.is_admin and not exists(select 1 from acf_private.system_owner o where o.user_id=p.id)) then
  raise exception '存在非总管理员的管理员标记，请先核对身份';
 end if;
 if exists(select 1 from acf_private.system_owner o left join public.profiles p on p.id=o.user_id where p.id is null or not p.active or not p.is_admin) then
  raise exception '总管理员身份异常，请先核对';
 end if;
 if exists(select 1 from public.profiles) and not exists(select 1 from acf_private.system_owner) then
  raise exception '请先登记唯一总管理员';
 end if;
end $$;

-- The singleton remains the authoritative identity. Initial registration in
-- an empty database is a trusted provisioning operation, not an app feature.
create function acf_private.guard_sole_admin_profile() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then
  if new.is_admin then raise exception '不能新增管理员';end if;
  return new;
 end if;
 if new.is_admin and not exists(select 1 from acf_private.system_owner o where o.user_id=new.id) then
  raise exception '不能新增管理员';
 end if;
 return new;
end $$;
revoke all on function acf_private.guard_sole_admin_profile() from public,anon,authenticated;
create trigger guard_sole_admin_profile before insert or update on public.profiles
for each row execute function acf_private.guard_sole_admin_profile();

create function acf_private.guard_sole_owner_binding() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 raise exception '总管理员身份不可更换或删除';
end $$;
revoke all on function acf_private.guard_sole_owner_binding() from public,anon,authenticated;
create trigger guard_sole_owner_binding before update or delete on acf_private.system_owner
for each row execute function acf_private.guard_sole_owner_binding();

create function acf_private.guard_owner_auth_delete() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from acf_private.system_owner o where o.user_id=old.id) then raise exception '总管理员账号不可删除';end if;
 return old;
end $$;
revoke all on function acf_private.guard_owner_auth_delete() from public,anon,authenticated;
create trigger guard_owner_auth_delete before delete on auth.users
for each row execute function acf_private.guard_owner_auth_delete();

-- Replace legacy administrator flags as an authority, not the protected flag
-- retained for existing UI and compatibility.
create or replace function acf_private.allowed(flag text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select p.active and case flag
 when 'active' then true when 'write' then true
 when 'admin' then exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 when 'leader' then p.is_leader or exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 else false end from public.profiles p where p.id=auth.uid()),false)
$$;
create or replace function acf_private.operation_allowed(capability text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select p.active and (
 acf_private.fixed_operation(case when exists(select 1 from acf_private.system_owner o where o.user_id=p.id) then 'admin' when p.is_leader then 'leader' else 'employee' end,capability)
 or exists(select 1 from acf_private.operation_grants g where g.holder=p.id and g.permission=capability))
 from public.profiles p where p.id=auth.uid()),false)
$$;

-- ===== 源文件：supabase/design/owner-email-change.sql（原文） =====
-- Candidate only. Install after sole-owner.sql.
-- Use the Auth admin API for credential changes. A database trigger records
-- the change and revokes existing sessions within the Auth update transaction.
create table acf_private.owner_email_audit (
 id bigint generated always as identity primary key,
 owner_id uuid not null,
 previous_email text not null,
 new_email text not null,
 changed_at timestamptz not null default clock_timestamp()
);
alter table acf_private.owner_email_audit enable row level security;
revoke all on acf_private.owner_email_audit from public,anon,authenticated;
create function acf_private.owner_email_changed() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from acf_private.system_owner o where o.user_id=new.id)
 or lower(old.email) is not distinct from lower(new.email) then return new;end if;
 insert into acf_private.owner_email_audit(owner_id,previous_email,new_email)
 values(new.id,old.email,new.email);
 delete from auth.sessions where user_id=new.id;
 return new;
end $$;
revoke all on function acf_private.owner_email_changed() from public,anon,authenticated;
create trigger owner_email_changed after update of email on auth.users
for each row execute function acf_private.owner_email_changed();

-- Only server-side callers can check the actual session; JWT signature and
-- user identity must already have been verified by Auth before calling.
create function public.acf_owner_session_valid(owner_id uuid,session_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from acf_private.system_owner o
 join public.profiles p on p.id=o.user_id
 join auth.sessions s on s.user_id=o.user_id
 where o.user_id=owner_id and s.id=session_id and p.active and p.is_admin)
$$;
revoke all on function public.acf_owner_session_valid(uuid,uuid) from public,anon,authenticated;
grant execute on function public.acf_owner_session_valid(uuid,uuid) to service_role;

-- Restrictive policies apply in addition to the existing permissive policies.
-- A revoked owner JWT must not retain ordinary table read/write access.
create function acf_private.owner_session_current()
returns boolean language sql stable security definer set search_path='' as $$
 select case when not exists(select 1 from acf_private.system_owner o where o.user_id=auth.uid()) then true
 else exists(select 1 from auth.sessions s where s.user_id=auth.uid()
 and s.id::text=auth.jwt()->>'session_id') end
$$;
revoke all on function acf_private.owner_session_current() from public,anon,authenticated;
grant execute on function acf_private.owner_session_current() to authenticated;
do $$
declare t record;
begin
 for t in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind in ('r','p') and c.relrowsecurity
 loop
 execute format('create policy owner_session_current on public.%I as restrictive for all to authenticated using (acf_private.owner_session_current()) with check (acf_private.owner_session_current())',t.relname);
 end loop;
end $$;
-- Security-definer business operations must also reject revoked owner sessions.
create or replace function acf_private.allowed(flag text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select p.active and acf_private.owner_session_current() and case flag
 when 'active' then true when 'write' then true
 when 'admin' then exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 when 'leader' then p.is_leader or exists(select 1 from acf_private.system_owner o where o.user_id=p.id)
 else false end from public.profiles p where p.id=auth.uid()),false)
$$;
create or replace function acf_private.operation_allowed(capability text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select p.active and acf_private.owner_session_current() and (
 acf_private.fixed_operation(case when exists(select 1 from acf_private.system_owner o where o.user_id=p.id) then 'admin' when p.is_leader then 'leader' else 'employee' end,capability)
 or exists(select 1 from acf_private.operation_grants g where g.holder=p.id and g.permission=capability))
 from public.profiles p where p.id=auth.uid()),false)
$$;
create or replace function public.is_system_owner()
returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.allowed('admin')
$$;

-- Serialize application email changes across Edge Function instances. No
-- automatic lease expiry: a timed-out Auth request may still commit remotely.
-- A maintenance operator must reconcile any abandoned request before clearing it.
create table acf_private.owner_email_change_lock (
 owner_id uuid primary key,
 request_id uuid not null unique,
 acquired_at timestamptz not null default clock_timestamp()
);
alter table acf_private.owner_email_change_lock enable row level security;
revoke all on acf_private.owner_email_change_lock from public,anon,authenticated;
create function public.acf_claim_owner_email_change(p_owner uuid,p_session uuid,p_request uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not public.acf_owner_session_valid(p_owner,p_session) or p_request is null then return false;end if;
 insert into acf_private.owner_email_change_lock(owner_id,request_id) values(p_owner,p_request)
 on conflict(owner_id) do nothing;
 return found;
end $$;
create function public.acf_release_owner_email_change(p_owner uuid,p_request uuid)
returns void language sql security definer set search_path='' as $$
 delete from acf_private.owner_email_change_lock where owner_id=p_owner and request_id=p_request
$$;
revoke all on function public.acf_claim_owner_email_change(uuid,uuid,uuid),public.acf_release_owner_email_change(uuid,uuid) from public,anon,authenticated;
grant execute on function public.acf_claim_owner_email_change(uuid,uuid,uuid),public.acf_release_owner_email_change(uuid,uuid) to service_role;

-- Keep the uniqueness registry in our own schema, rather than creating an
-- index on Supabase-managed auth.users. Its primary key serializes competing
-- logical account assignments, including metadata-only updates.
create table acf_private.logical_login_registry (
 login_name text primary key,
 user_id uuid not null unique
);
alter table acf_private.logical_login_registry enable row level security;
revoke all on acf_private.logical_login_registry from public,anon,authenticated;
-- Fail closed on pre-existing duplicates; never silently rename accounts.
insert into acf_private.logical_login_registry(login_name,user_id)
select lower(coalesce(raw_app_meta_data->>'acf_account',email)),id
from auth.users where coalesce(raw_app_meta_data->>'acf_account',email) is not null;
create function acf_private.sync_logical_login_registry()
returns trigger language plpgsql security definer set search_path='' as $$
declare new_login text;
begin
 if tg_op='DELETE' then
  delete from acf_private.logical_login_registry where user_id=old.id;
  return old;
 end if;
 new_login:=lower(coalesce(new.raw_app_meta_data->>'acf_account',new.email));
 if new_login is null then
  delete from acf_private.logical_login_registry where user_id=new.id;
 else
  insert into acf_private.logical_login_registry(login_name,user_id)
  values(new_login,new.id)
  on conflict(user_id) do update set login_name=excluded.login_name;
 end if;
 return new;
end $$;
revoke all on function acf_private.sync_logical_login_registry() from public,anon,authenticated;
create trigger sync_logical_login_registry
after insert or update of email,raw_app_meta_data or delete on auth.users
for each row execute function acf_private.sync_logical_login_registry();
-- Preflight both physical and logical login before dispatching the Auth write.
create function public.acf_owner_email_available(p_owner uuid,p_session uuid,p_email text)
returns boolean language sql stable security definer set search_path='' as $$
 select public.acf_owner_session_valid(p_owner,p_session)
 and p_email is not null
 and not exists(
  select 1 from auth.users u where u.id<>p_owner and
   (lower(u.email)=lower(p_email) or lower(coalesce(u.raw_app_meta_data->>'acf_account',u.email))=lower(p_email))
 )
$$;
revoke all on function public.acf_owner_email_available(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.acf_owner_email_available(uuid,uuid,text) to service_role;

-- ===== 源文件：supabase/design/arrangements-notices.sql（原文） =====
-- Candidate only: install after owner-email-change.sql in an isolated database.
-- Stage 04: work arrangements and notices share one publishing module.
-- Arrangements carry an inclusive date range and itemized content; notices
-- carry a title and body with an automatic publish time. Drafts are private
-- to their author and keyed by kind plus recipient set, so drafts aimed at
-- different recipients never merge. Publishing freezes the recipient list;
-- content changes create a new version that every current recipient must
-- re-read, while recipient-only changes preserve unaffected read/hidden
-- state. All access goes through security-definer RPCs; tables have RLS
-- enabled and no client grants.
create table public.publication_drafts (
 id uuid primary key default gen_random_uuid(),
 author_id uuid not null references public.profiles(id),
 kind text not null check(kind in ('arrangement','notice')),
 period_start date,
 period_end date,
 title text,
 items jsonb not null default '[]'::jsonb check(jsonb_typeof(items)='array'),
 recipients uuid[] not null default '{}',
 change_token uuid not null unique default gen_random_uuid(),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 check((kind='arrangement' and period_start is not null and period_end is not null and period_end>=period_start and title is null)
    or (kind='notice' and period_start is null and period_end is null))
);
create index publication_drafts_author on public.publication_drafts(author_id,kind,updated_at desc);
create table public.publications (
 id uuid primary key default gen_random_uuid(),
 kind text not null check(kind in ('arrangement','notice')),
 status text not null default 'published' check(status in ('published','revoked')),
 current_version integer not null check(current_version>0),
 original_publisher uuid not null,
 published_at timestamptz not null default now(),
 revoked_by uuid,
 revoked_at timestamptz,
 change_token uuid not null unique default gen_random_uuid(),
 check((status='published' and revoked_at is null and revoked_by is null)
    or (status='revoked' and revoked_at is not null and revoked_by is not null))
);
create table public.publication_versions (
 publication_id uuid not null references public.publications(id),
 version integer not null check(version>0),
 period_start date,
 period_end date,
 title text,
 items jsonb not null check(jsonb_typeof(items)='array' and jsonb_array_length(items)>0),
 recorded_by uuid not null,
 recorded_at timestamptz not null default now(),
 primary key(publication_id,version),
 check((period_start is null and period_end is null) or (period_start is not null and period_end>=period_start))
);
create table public.publication_recipients (
 publication_id uuid not null references public.publications(id),
 recipient_id uuid not null,
 added_by uuid not null,
 added_at timestamptz not null default now(),
 removed_by uuid,
 removed_at timestamptz,
 primary key(publication_id,recipient_id),
 check((removed_at is null and removed_by is null) or (removed_at is not null and removed_by is not null))
);
create table public.publication_reads (
 publication_id uuid not null references public.publications(id),
 recipient_id uuid not null,
 version integer not null check(version>0),
 read_at timestamptz not null default now(),
 primary key(publication_id,recipient_id,version)
);
create table public.publication_hides (
 publication_id uuid not null references public.publications(id),
 recipient_id uuid not null,
 version integer not null check(version>0),
 hidden_at timestamptz not null default now(),
 primary key(publication_id,recipient_id,version)
);
create table acf_private.publication_audit (
 id bigint generated always as identity primary key,
 publication_id uuid not null,
 kind text not null,
 action text not null check(action in ('publish','update_content','update_recipients','revoke')),
 version integer not null,
 original_publisher uuid not null,
 actor uuid not null,
 recipients uuid[] not null default '{}',
 created_at timestamptz not null default now()
);
alter table public.publication_drafts enable row level security;
alter table public.publications enable row level security;
alter table public.publication_versions enable row level security;
alter table public.publication_recipients enable row level security;
alter table public.publication_reads enable row level security;
alter table public.publication_hides enable row level security;
alter table acf_private.publication_audit enable row level security;
revoke all on public.publication_drafts,public.publications,public.publication_versions,
 public.publication_recipients,public.publication_reads,public.publication_hides,
 acf_private.publication_audit from public,anon,authenticated;

-- Capability per kind; leaders hold both by role, admins hold everything,
-- employees only through an explicit operation grant.
create function acf_private.publication_capability(kind text)
returns text language sql immutable set search_path='' as $$
 select case kind when 'arrangement' then 'can_publish_arrangements'
                  when 'notice' then 'can_publish_notices' end
$$;
create function acf_private.can_publish(kind text)
returns boolean language sql stable security definer set search_path='' as $$
 select coalesce(acf_private.operation_allowed(acf_private.publication_capability(kind)),false)
$$;
-- Managing already-published content is a shared leader/admin right: any
-- holder of the kind capability may view, edit, append to or revoke another
-- publisher's formal publication. Private drafts are never shared.
create function acf_private.publication_role(p public.profiles)
returns text language sql stable security definer set search_path='' as $$
 select case when p.is_admin or exists(select 1 from acf_private.system_owner o where o.user_id=p.id) then 'admin'
             when p.is_leader then 'leader' else 'employee' end
$$;
revoke all on function acf_private.publication_capability(text),acf_private.can_publish(text),
 acf_private.publication_role(public.profiles) from public,anon,authenticated;

-- Validate and normalize a content payload. Arrangements: date range plus
-- itemized non-empty lines. Notices: title plus a single body item.
create function acf_private.publication_content(kind text, payload jsonb)
returns table(period_start date,period_end date,title text,items jsonb)
language plpgsql immutable set search_path='' as $$
declare raw jsonb; cleaned jsonb;
begin
 if kind is null or kind not in ('arrangement','notice') or payload is null or jsonb_typeof(payload)<>'object' then
  raise exception '发布内容无效';
 end if;
 raw:=payload->'items';
 if raw is null or jsonb_typeof(raw)<>'array' then raise exception '发布内容无效'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('content',btrim(e.value->>'content')) order by e.ord),'[]'::jsonb) into cleaned
 from jsonb_array_elements(raw) with ordinality e(value,ord)
 where jsonb_typeof(e.value)='object' and jsonb_typeof(e.value->'content')='string' and length(btrim(e.value->>'content'))>0;
 if jsonb_array_length(cleaned)<>jsonb_array_length(raw) or jsonb_array_length(cleaned)=0 then
  raise exception '发布内容无效';
 end if;
 if kind='arrangement' then
  period_start:=(payload->>'period_start')::date;
  period_end:=(payload->>'period_end')::date;
  if period_start is null or period_end is null or period_end<period_start then raise exception '发布内容无效'; end if;
  title:=null;
 else
  period_start:=null; period_end:=null;
  title:=nullif(btrim(coalesce(payload->>'title','')),'');
  if title is null or jsonb_array_length(cleaned)<>1 then raise exception '发布内容无效'; end if;
 end if;
 items:=cleaned;
 return next;
end $$;
revoke all on function acf_private.publication_content(text,jsonb) from public,anon,authenticated;

-- Recipient candidates: every enabled account (employees, leaders, admins).
-- Disabled or retired accounts never appear and cannot be selected.
create function public.publication_recipient_candidates()
returns table(employee_id uuid,display_name text,role text,default_selected boolean)
language sql stable security definer set search_path='' as $$
 select p.id,p.display_name,acf_private.publication_role(p),
        acf_private.publication_role(p)='employee'
 from public.profiles p
 where p.active and p.retired_at is null
   and (acf_private.can_publish('arrangement') or acf_private.can_publish('notice'))
 order by acf_private.publication_role(p)='employee' desc,p.display_name,p.id
$$;
revoke all on function public.publication_recipient_candidates() from public,anon;
grant execute on function public.publication_recipient_candidates() to authenticated;

-- Validate a requested recipient list against currently enabled accounts.
-- Existing recipients who have since been disabled may be kept on an update
-- (they stop counting as pending readers but their history is retained);
-- newly added recipients must be enabled accounts.
create function acf_private.publication_recipient_set(requested uuid[], keep uuid[] default '{}')
returns uuid[] language plpgsql stable security definer set search_path='' as $$
declare cleaned uuid[];
begin
 select coalesce(array_agg(distinct r order by r),'{}') into cleaned
 from unnest(coalesce(requested,'{}')) r where r is not null;
 if cardinality(cleaned)=0 then raise exception '请选择接收人'; end if;
 if exists(select 1 from unnest(cleaned) r
           where not (r=any(coalesce(keep,'{}')))
             and not exists(select 1 from public.profiles p
                            where p.id=r and p.active and p.retired_at is null)) then
  raise exception '接收人包含停用或不存在的账号';
 end if;
 return cleaned;
end $$;
revoke all on function acf_private.publication_recipient_set(uuid[],uuid[]) from public,anon,authenticated;

-- Private cloud drafts. Saving with the same kind, period/title and the
-- exact same recipient set appends items; a different recipient set always
-- starts an independent draft, so drafts never merge across audiences.
create function public.save_publication_draft(kind text, payload jsonb, recipients uuid[])
returns uuid language plpgsql security definer set search_path='' as $$
declare c record; wanted uuid[]; existing public.publication_drafts%rowtype;
begin
 perform acf_private.check_generation();
 if auth.uid() is null or not acf_private.can_publish(save_publication_draft.kind) then raise exception '没有发布权限'; end if;
 select * into strict c from acf_private.publication_content(save_publication_draft.kind,payload);
 select coalesce(array_agg(distinct r order by r),'{}') into wanted
 from unnest(coalesce(recipients,'{}')) r where r is not null;
 perform pg_advisory_xact_lock(hashtextextended('publication-draft:'||auth.uid()::text||':'||save_publication_draft.kind,0));
 select d.* into existing from public.publication_drafts d
 where d.author_id=auth.uid() and d.kind=save_publication_draft.kind
   and d.period_start is not distinct from c.period_start
   and d.period_end is not distinct from c.period_end
   and d.title is not distinct from c.title
   and d.recipients=wanted
 order by d.created_at,d.id limit 1 for update;
 if found then
  update public.publication_drafts d
  set items=case when save_publication_draft.kind='notice' then c.items else d.items||c.items end,
      updated_at=now(),change_token=gen_random_uuid()
  where d.id=existing.id;
  return existing.id;
 end if;
 insert into public.publication_drafts(author_id,kind,period_start,period_end,title,items,recipients)
 values(auth.uid(),save_publication_draft.kind,c.period_start,c.period_end,c.title,c.items,wanted)
 returning id into existing.id;
 return existing.id;
end $$;
-- NOTE: qualify the kind parameter with the function name. Unqualified,
-- it resolves to the table's kind column, so the filter matches every row
-- and arrangements/notices leak into each other's lists (editing one from
-- the wrong list then fails validation with 发布内容无效).
create function public.my_publication_drafts(kind text)
returns setof public.publication_drafts
language sql stable security definer set search_path='' as $$
 select d.* from public.publication_drafts d
 where d.author_id=auth.uid() and d.kind=my_publication_drafts.kind
   and acf_private.can_publish(my_publication_drafts.kind)
 order by d.updated_at desc,d.id
$$;
create function public.update_publication_draft(draft_id uuid, expected_token uuid, payload jsonb, recipients uuid[])
returns uuid language plpgsql security definer set search_path='' as $$
declare d public.publication_drafts%rowtype; c record; wanted uuid[]; next_token uuid;
begin
 perform acf_private.check_generation();
 select * into d from public.publication_drafts where id=draft_id and author_id=auth.uid() for update;
 if not found or not acf_private.can_publish(d.kind) then raise exception '草稿已变化，请刷新后重试'; end if;
 select * into strict c from acf_private.publication_content(d.kind,payload);
 select coalesce(array_agg(distinct r order by r),'{}') into wanted
 from unnest(coalesce(recipients,'{}')) r where r is not null;
 update public.publication_drafts set period_start=c.period_start,period_end=c.period_end,
  title=c.title,items=c.items,recipients=wanted,updated_at=now(),change_token=gen_random_uuid()
 where id=draft_id and author_id=auth.uid() and change_token=expected_token
 returning change_token into next_token;
 if not found then raise exception '草稿已变化，请刷新后重试'; end if;
 return next_token;
end $$;
create function public.delete_publication_draft(draft_id uuid, expected_token uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform acf_private.check_generation();
 delete from public.publication_drafts d
 where d.id=draft_id and d.author_id=auth.uid() and d.change_token=expected_token
   and acf_private.can_publish(d.kind);
 if not found then raise exception '草稿已变化，请刷新后重试'; end if;
end $$;
revoke all on function public.save_publication_draft(text,jsonb,uuid[]),public.my_publication_drafts(text),
 public.update_publication_draft(uuid,uuid,jsonb,uuid[]),public.delete_publication_draft(uuid,uuid) from public,anon;
grant execute on function public.save_publication_draft(text,jsonb,uuid[]),public.my_publication_drafts(text),
 public.update_publication_draft(uuid,uuid,jsonb,uuid[]),public.delete_publication_draft(uuid,uuid) to authenticated;

-- Publish a private draft: freezes the recipient list, records version 1
-- and the audit row, and consumes the draft, all in one transaction.
create function public.publish_publication_draft(draft_id uuid, expected_token uuid)
returns uuid language plpgsql security definer set search_path='' as $$
declare d public.publication_drafts%rowtype; wanted uuid[]; pub_id uuid;
begin
 perform acf_private.check_generation();
 select * into d from public.publication_drafts where id=draft_id and author_id=auth.uid() for update;
 if not found or d.change_token<>expected_token or not acf_private.can_publish(d.kind) then
  raise exception '草稿已变化，请刷新后重试';
 end if;
 wanted:=acf_private.publication_recipient_set(d.recipients);
 insert into public.publications(kind,current_version,original_publisher)
 values(d.kind,1,auth.uid()) returning id into pub_id;
 insert into public.publication_versions(publication_id,version,period_start,period_end,title,items,recorded_by)
 values(pub_id,1,d.period_start,d.period_end,d.title,d.items,auth.uid());
 insert into public.publication_recipients(publication_id,recipient_id,added_by)
 select pub_id,r,auth.uid() from unnest(wanted) r;
 insert into acf_private.publication_audit(publication_id,kind,action,version,original_publisher,actor,recipients)
 values(pub_id,d.kind,'publish',1,auth.uid(),auth.uid(),wanted);
 delete from public.publication_drafts where id=d.id;
 return pub_id;
end $$;
revoke all on function public.publish_publication_draft(uuid,uuid) from public,anon;
grant execute on function public.publish_publication_draft(uuid,uuid) to authenticated;

-- Shared update path for formal publications. Content changes create a new
-- version (every current recipient re-reads; prior hides no longer apply).
-- Recipient-only changes keep the version and preserve unaffected state:
-- added recipients start unread, removed recipients lose recipient access
-- while their read history is retained. No actual change is a no-op that
-- returns the current version without touching reads or reminders.
create function public.update_publication(publication_id uuid, expected_token uuid, payload jsonb, recipients uuid[])
returns integer language plpgsql security definer set search_path='' as $$
declare pub public.publications%rowtype; cur public.publication_versions%rowtype;
 c record; wanted uuid[]; current_recipients uuid[]; content_changed boolean; list_changed boolean;
 next_version integer;
begin
 perform acf_private.check_generation();
 select * into pub from public.publications where id=publication_id for update;
 if not found or pub.status<>'published' or not acf_private.can_publish(pub.kind) then
  raise exception '没有发布权限';
 end if;
 if pub.change_token<>expected_token then raise exception '内容已变化，请刷新后重试'; end if;
 select * into strict cur from public.publication_versions v
 where v.publication_id=pub.id and v.version=pub.current_version;
 select * into strict c from acf_private.publication_content(pub.kind,payload);
 select coalesce(array_agg(r.recipient_id order by r.recipient_id),'{}') into current_recipients
 from public.publication_recipients r
 where r.publication_id=pub.id and r.removed_at is null;
 wanted:=acf_private.publication_recipient_set(recipients,current_recipients);
 content_changed:=cur.period_start is distinct from c.period_start
  or cur.period_end is distinct from c.period_end
  or cur.title is distinct from c.title
  or cur.items is distinct from c.items;
 list_changed:=current_recipients is distinct from wanted;
 if not content_changed and not list_changed then return pub.current_version; end if;
 next_version:=pub.current_version;
 if content_changed then
  next_version:=pub.current_version+1;
  insert into public.publication_versions(publication_id,version,period_start,period_end,title,items,recorded_by)
  values(pub.id,next_version,c.period_start,c.period_end,c.title,c.items,auth.uid());
 end if;
 if list_changed then
  update public.publication_recipients r set removed_by=auth.uid(),removed_at=now()
  where r.publication_id=pub.id and r.removed_at is null and not (r.recipient_id=any(wanted));
  insert into public.publication_recipients(publication_id,recipient_id,added_by)
  select pub.id,r,auth.uid() from unnest(wanted) r
  where not exists(select 1 from public.publication_recipients x
                   where x.publication_id=pub.id and x.recipient_id=r)
  on conflict on constraint publication_recipients_pkey do nothing;
  update public.publication_recipients r set removed_by=null,removed_at=null,added_by=auth.uid(),added_at=now()
  where r.publication_id=pub.id and r.removed_at is not null and r.recipient_id=any(wanted);
 end if;
 update public.publications set current_version=next_version,change_token=gen_random_uuid()
 where id=pub.id;
 insert into acf_private.publication_audit(publication_id,kind,action,version,original_publisher,actor,recipients)
 values(pub.id,pub.kind,case when content_changed then 'update_content' else 'update_recipients' end,
        next_version,pub.original_publisher,auth.uid(),wanted);
 return next_version;
end $$;
create function public.revoke_publication(publication_id uuid, expected_token uuid)
returns void language plpgsql security definer set search_path='' as $$
declare pub public.publications%rowtype; current_recipients uuid[];
begin
 perform acf_private.check_generation();
 select * into pub from public.publications where id=publication_id for update;
 if not found or pub.status<>'published' or not acf_private.can_publish(pub.kind) then
  raise exception '没有发布权限';
 end if;
 if pub.change_token<>expected_token then raise exception '内容已变化，请刷新后重试'; end if;
 select coalesce(array_agg(r.recipient_id order by r.recipient_id),'{}') into current_recipients
 from public.publication_recipients r
 where r.publication_id=pub.id and r.removed_at is null;
 update public.publications set status='revoked',revoked_by=auth.uid(),revoked_at=now(),
  change_token=gen_random_uuid() where id=pub.id;
 insert into acf_private.publication_audit(publication_id,kind,action,version,original_publisher,actor,recipients)
 values(pub.id,pub.kind,'revoke',pub.current_version,pub.original_publisher,auth.uid(),current_recipients);
end $$;
revoke all on function public.update_publication(uuid,uuid,jsonb,uuid[]),public.revoke_publication(uuid,uuid) from public,anon;
grant execute on function public.update_publication(uuid,uuid,jsonb,uuid[]),public.revoke_publication(uuid,uuid) to authenticated;

-- Recipient view: only the latest published version, only while the caller
-- is a current recipient. Old versions are never exposed through this API.
create function public.my_publications(kind text)
returns table(id uuid,version integer,period_start date,period_end date,title text,items jsonb,
 publisher_name text,published_at timestamptz,updated_at timestamptz,is_updated boolean,
 read_at timestamptz,hidden boolean)
language sql stable security definer set search_path='' as $$
 select pub.id,pub.current_version,v.period_start,v.period_end,v.title,v.items,
  coalesce(pp.display_name,''),pub.published_at,v.recorded_at,pub.current_version>1,
  rd.read_at,hd.publication_id is not null
 from public.publications pub
 join public.publication_versions v
   on v.publication_id=pub.id and v.version=pub.current_version
 join public.publication_recipients r
   on r.publication_id=pub.id and r.recipient_id=auth.uid() and r.removed_at is null
 left join public.profiles pp on pp.id=pub.original_publisher
 left join public.publication_reads rd
   on rd.publication_id=pub.id and rd.recipient_id=auth.uid() and rd.version=pub.current_version
 left join public.publication_hides hd
   on hd.publication_id=pub.id and hd.recipient_id=auth.uid() and hd.version=pub.current_version
 where pub.kind=my_publications.kind and pub.status='published' and acf_private.allowed('active')
 order by (rd.read_at is null) desc,v.recorded_at desc,pub.id
$$;
-- Unread count for the home reminder area; management actions never create
-- or clear a personal read, so this only reflects the caller's own reads.
create function public.my_unread_publications()
returns table(id uuid,kind text,version integer,period_start date,period_end date,title text,
 item_count integer,published_at timestamptz,is_updated boolean)
language sql stable security definer set search_path='' as $$
 select pub.id,pub.kind,pub.current_version,v.period_start,v.period_end,v.title,
  jsonb_array_length(v.items),pub.published_at,pub.current_version>1
 from public.publications pub
 join public.publication_versions v
   on v.publication_id=pub.id and v.version=pub.current_version
 join public.publication_recipients r
   on r.publication_id=pub.id and r.recipient_id=auth.uid() and r.removed_at is null
 where pub.status='published' and acf_private.allowed('active')
   and not exists(select 1 from public.publication_reads rd
                  where rd.publication_id=pub.id and rd.recipient_id=auth.uid()
                    and rd.version=pub.current_version)
 order by v.recorded_at desc,pub.id
$$;
revoke all on function public.my_publications(text),public.my_unread_publications() from public,anon;
grant execute on function public.my_publications(text),public.my_unread_publications() to authenticated;

-- Active read confirmation, bound to the caller and the current version.
-- It cannot be withdrawn; repeating it keeps the original time. Reading a
-- superseded version is rejected so stale pages cannot clear new content.
create function public.read_publication(publication_id uuid, version integer)
returns timestamptz language plpgsql security definer set search_path='' as $$
declare pub public.publications%rowtype; confirmed timestamptz;
begin
 perform acf_private.check_generation();
 select * into pub from public.publications where id=publication_id;
 if not found or pub.status<>'published' or not acf_private.allowed('active')
    or not exists(select 1 from public.publication_recipients r
                  where r.publication_id=pub.id and r.recipient_id=auth.uid() and r.removed_at is null) then
  raise exception '无法确认阅读';
 end if;
 if version is distinct from pub.current_version then raise exception '内容已更新，请查看最新内容'; end if;
 insert into public.publication_reads(publication_id,recipient_id,version)
 values(pub.id,auth.uid(),pub.current_version)
 on conflict on constraint publication_reads_pkey do nothing;
 select rd.read_at into strict confirmed from public.publication_reads rd
 where rd.publication_id=pub.id and rd.recipient_id=auth.uid() and rd.version=pub.current_version;
 return confirmed;
end $$;
-- Dismissal hides only the caller's own current version and only after the
-- caller has read it; unread items cannot be dismissed. A new version
-- reappears because hides are keyed by version.
create function public.hide_publication(publication_id uuid, version integer)
returns void language plpgsql security definer set search_path='' as $$
declare pub public.publications%rowtype;
begin
 perform acf_private.check_generation();
 select * into pub from public.publications where id=publication_id;
 if not found or pub.status<>'published' or not acf_private.allowed('active')
    or not exists(select 1 from public.publication_recipients r
                  where r.publication_id=pub.id and r.recipient_id=auth.uid() and r.removed_at is null) then
  raise exception '无法清除这条信息';
 end if;
 if version is distinct from pub.current_version then raise exception '内容已更新，请查看最新内容'; end if;
 if not exists(select 1 from public.publication_reads rd
               where rd.publication_id=pub.id and rd.recipient_id=auth.uid()
                 and rd.version=pub.current_version) then
  raise exception '未读内容不能清除';
 end if;
 insert into public.publication_hides(publication_id,recipient_id,version)
 values(pub.id,auth.uid(),pub.current_version)
 on conflict on constraint publication_hides_pkey do nothing;
end $$;
revoke all on function public.read_publication(uuid,integer),public.hide_publication(uuid,integer) from public,anon;
grant execute on function public.read_publication(uuid,integer),public.hide_publication(uuid,integer) to authenticated;

-- Management view for capability holders: every formal publication of the
-- kind (including revoked history), with current recipients and their
-- read state for the current version. Disabled recipients stay listed for
-- history but are flagged inactive so they are not counted as pending.
create function public.managed_publications(kind text)
returns table(id uuid,status text,version integer,period_start date,period_end date,title text,
 items jsonb,original_publisher uuid,publisher_name text,published_at timestamptz,
 updated_at timestamptz,change_token uuid,recipients jsonb)
language sql stable security definer set search_path='' as $$
 select pub.id,pub.status,pub.current_version,v.period_start,v.period_end,v.title,v.items,
  pub.original_publisher,coalesce(pp.display_name,''),pub.published_at,v.recorded_at,pub.change_token,
  coalesce((select jsonb_agg(jsonb_build_object(
     'employee_id',r.recipient_id,'display_name',coalesce(rp.display_name,''),
     'role',case when rp.id is null then 'employee' else acf_private.publication_role(rp) end,
     'active',coalesce(rp.active and rp.retired_at is null,false),
     'read_at',rd.read_at) order by coalesce(rp.display_name,''),r.recipient_id)
   from public.publication_recipients r
   left join public.profiles rp on rp.id=r.recipient_id
   left join public.publication_reads rd
     on rd.publication_id=pub.id and rd.recipient_id=r.recipient_id and rd.version=pub.current_version
   where r.publication_id=pub.id and r.removed_at is null),'[]'::jsonb)
 from public.publications pub
 join public.publication_versions v
   on v.publication_id=pub.id and v.version=pub.current_version
 left join public.profiles pp on pp.id=pub.original_publisher
 where pub.kind=managed_publications.kind
   and acf_private.can_publish(managed_publications.kind)
 order by (pub.status='published') desc,v.recorded_at desc,pub.id
$$;
-- Audit history: original publisher, actual actor, time and version for
-- every publish, content update, recipient update and revocation.
create function public.publication_history(publication_id uuid)
returns table(action text,version integer,original_publisher uuid,publisher_name text,
 actor uuid,actor_name text,recipients uuid[],created_at timestamptz)
language sql stable security definer set search_path='' as $$
 select a.action,a.version,a.original_publisher,coalesce(pp.display_name,''),
  a.actor,coalesce(ap.display_name,''),a.recipients,a.created_at
 from acf_private.publication_audit a
 join public.publications pub on pub.id=a.publication_id
 left join public.profiles pp on pp.id=a.original_publisher
 left join public.profiles ap on ap.id=a.actor
 where a.publication_id=publication_history.publication_id
   and acf_private.can_publish(pub.kind)
 order by a.created_at,a.id
$$;
revoke all on function public.managed_publications(text),public.publication_history(uuid) from public,anon;
grant execute on function public.managed_publications(text),public.publication_history(uuid) to authenticated;
-- Match the restrictive owner-session policies installed for older tables.
do $$
declare t text;
begin
 foreach t in array array['publication_drafts','publications','publication_versions',
                          'publication_recipients','publication_reads','publication_hides'] loop
  execute format('create policy owner_session_current on public.%I as restrictive for all to authenticated using (acf_private.owner_session_current()) with check (acf_private.owner_session_current())',t);
 end loop;
end $$;

commit;
