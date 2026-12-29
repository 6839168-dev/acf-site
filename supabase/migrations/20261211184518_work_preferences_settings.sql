-- 2026-12-29 approved ACF catalog baseline (16 areas, 14 lines, 6 quick words).
-- Initial installation only; do not re-run this migration against the live database.
create table public.user_preferences(user_id uuid primary key references public.profiles(id) on delete cascade, default_shift text not null default '日班' check(default_shift in ('日班','夜班')), quick_words text[] check(cardinality(quick_words)<=60));
create table public.system_settings(id integer primary key check(id=1), quick_words text[] not null check(cardinality(quick_words)<=60), areas text[] not null check(cardinality(areas)<=100), lines text[] not null check(cardinality(lines)<=100));
insert into public.system_settings values(1,array['维修','保养','更换','检查','调整','清理'],array['混料','磨粉','挤出','挤出养生区','贴合下基材','贴合上基材','贴合码垛','贴合冷压','贴合养生区','多片锯','开槽','IXPE','包装','空压机','RGV','其它'],array['1','2','3','4','1A','1B','2A','2B','5','6','7','8','9','10']);
alter table public.user_preferences enable row level security;
alter table public.system_settings enable row level security;
revoke all on public.user_preferences,public.system_settings from anon,authenticated;
grant select,insert,update on public.user_preferences to authenticated;
grant select,update on public.system_settings to authenticated;
create policy preferences_read on public.user_preferences for select to authenticated using(user_id=auth.uid() and acf_private.allowed('active'));
create policy preferences_insert on public.user_preferences for insert to authenticated with check(user_id=auth.uid() and acf_private.allowed('active'));
create policy preferences_update on public.user_preferences for update to authenticated using(user_id=auth.uid() and acf_private.allowed('active')) with check(user_id=auth.uid() and acf_private.allowed('active'));
create policy settings_read on public.system_settings for select to authenticated using(acf_private.allowed('active'));
create policy settings_update on public.system_settings for update to authenticated using(acf_private.allowed('admin')) with check(acf_private.allowed('admin'));