-- Pin the designated administrator by UUID. Existing administrators retain their
-- other permissions until their assignments have been reviewed.
create table acf_private.system_owner (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null unique references public.profiles(id) on delete restrict
);
revoke all on acf_private.system_owner from public, anon, authenticated;
insert into acf_private.system_owner(user_id)
select p.id from public.profiles p join auth.users u on u.id=p.id
where lower(u.email)='admin@acf.openaa.com' and p.active and p.is_admin;
do $$ begin
  if exists(select from public.profiles) and not exists(select from acf_private.system_owner)
  then raise exception '请先核对现有总管理员 UUID'; end if;
end $$;

create function public.is_system_owner() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select from acf_private.system_owner o join public.profiles p on p.id=o.user_id
                where p.id=auth.uid() and p.active and p.is_admin)
$$;
revoke all on function public.is_system_owner() from public,anon;
grant execute on function public.is_system_owner() to authenticated;

create function acf_private.protect_system_owner() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select from acf_private.system_owner where user_id=old.id)
     and (new.id<>old.id or not new.active or not new.is_admin
          or (auth.uid() is distinct from old.id and new is distinct from old)) then
    raise exception '总管理员资料受保护';
  end if;
  return new;
end $$;
revoke all on function acf_private.protect_system_owner() from public,anon,authenticated;
create trigger protect_system_owner before update on public.profiles
for each row execute function acf_private.protect_system_owner();

alter function public.preview_report_reset() set schema acf_private;
alter function public.reset_report_system(uuid,text) set schema acf_private;
revoke all on function acf_private.preview_report_reset(), acf_private.reset_report_system(uuid,text)
  from public,anon,authenticated;

create function public.preview_report_reset() returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  if not public.is_system_owner() then raise exception '仅总管理员可重置'; end if;
  return acf_private.preview_report_reset();
end $$;
create function public.reset_report_system(challenge_id uuid,confirmation text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not public.is_system_owner() then raise exception '需要管理员确认重置'; end if;
  perform acf_private.reset_report_system(challenge_id,confirmation);
end $$;
revoke all on function public.preview_report_reset(),public.reset_report_system(uuid,text) from public,anon;
grant execute on function public.preview_report_reset(),public.reset_report_system(uuid,text) to authenticated;
