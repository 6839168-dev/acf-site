alter table public.user_preferences add column show_personal_functions boolean not null default false;
alter table public.user_preferences drop column show_work_entry, drop column show_my_records;
