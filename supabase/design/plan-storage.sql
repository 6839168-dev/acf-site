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
