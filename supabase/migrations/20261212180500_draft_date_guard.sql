create function acf_private.check_draft_date() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  today date;
  deadline integer;
begin
  select (statement_timestamp() at time zone factory_timezone)::date,
         submission_deadline_days into strict today, deadline
    from public.system_settings where id = 1;
  if tg_op = 'UPDATE' then
    if new.work_date = old.work_date then return new; end if;
    if today - old.work_date >= deadline then
      raise exception '逾期草稿须保留原工作日期' using errcode = '42501';
    end if;
  end if;
  if new.work_date > today or today - new.work_date >= deadline then
    raise exception '请选择允许录入的日期，超过期限请申请补交' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function acf_private.check_draft_date() from public, anon, authenticated;
create trigger check_draft_date before insert or update of work_date on public.work_drafts
for each row execute function acf_private.check_draft_date();
