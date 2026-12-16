-- Candidate only: install after operation cutover in an isolated database.
-- No client grants until transactional workflow and access policies are implemented.
create table public.plan_drafts (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references public.profiles(id),
 period_type text not null check(period_type in ('day','week','month')),
 period_start date not null,
 content text not null check(length(btrim(content))>0),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 change_token uuid not null unique default gen_random_uuid(),
 check(case period_type when 'week' then extract(isodow from period_start)=1 when 'month' then extract(day from period_start)=1 else true end)
);
create index plan_drafts_owner_period on public.plan_drafts(user_id,period_type,period_start);
create table public.plan_versions (
 user_id uuid not null references public.profiles(id),
 period_type text not null check(period_type in ('day','week','month')),
 period_start date not null,
 revision integer not null check(revision>0),
 items jsonb not null check(jsonb_typeof(items)='array'),
 effective_submitted_at timestamptz not null default now(),
 recorded_by uuid not null,
 recorded_at timestamptz not null default now(),
 primary key(user_id,period_type,period_start,revision),
 check(case period_type when 'week' then extract(isodow from period_start)=1 when 'month' then extract(day from period_start)=1 else true end)
);
alter table public.plan_drafts enable row level security;
alter table public.plan_versions enable row level security;
revoke all on public.plan_drafts,public.plan_versions from public,anon,authenticated;

-- Shared server-side civil-period rules; factory_today uses configured timezone.
create function acf_private.plan_period_end(kind text, starts date)
returns date language plpgsql immutable strict set search_path='' as $$
begin
 case kind
 when 'day' then return starts;
 when 'week' then
  if extract(isodow from starts)<>1 then raise exception 'Invalid week start'; end if;
  return starts+6;
 when 'month' then
  if extract(day from starts)<>1 then raise exception 'Invalid month start'; end if;
  return (starts+interval '1 month'-interval '1 day')::date;
 else raise exception 'Invalid plan period';
 end case;
end $$;
create function acf_private.plan_is_overdue(kind text, starts date)
returns boolean language sql stable strict set search_path='' as $$
 select acf_private.plan_period_end(kind,starts)<acf_private.factory_today()
$$;
revoke all on function acf_private.plan_period_end(text,date),acf_private.plan_is_overdue(text,date) from public,anon,authenticated;
