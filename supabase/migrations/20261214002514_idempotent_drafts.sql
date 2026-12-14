-- Keep a receipt after a draft is submitted or deleted, so delayed retries cannot recreate it.
create table acf_private.draft_save_receipts (
 employee uuid not null references public.profiles(id),
 request_id uuid not null,
 payload_hash text not null,
 primary key(employee,request_id)
);
revoke all on acf_private.draft_save_receipts from public,anon,authenticated;

create function public.save_new_work_draft(request_id uuid, item jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare employee_id uuid=auth.uid(); saved_hash text;
begin
 perform acf_private.check_generation();
 if not acf_private.allowed('write') or request_id is null or item is null then raise exception '无法保存草稿';end if;
 insert into acf_private.draft_save_receipts values(employee_id,request_id,md5(item::text))
 on conflict do nothing;
 if not found then
  select r.payload_hash into strict saved_hash from acf_private.draft_save_receipts r
   where r.employee=employee_id and r.request_id=save_new_work_draft.request_id;
  if saved_hash<>md5(item::text) then raise exception '保存内容已变化，请核对已有草稿';end if;
  return request_id;
 end if;
 insert into public.work_drafts(id,user_id,work_date,shift,area,line,job,hours,status,note)
 values(request_id,employee_id,(item->>'work_date')::date,item->>'shift',item->>'area',item->>'line',
 item->>'job',(item->>'hours')::numeric,item->>'status',item->>'note');
 return request_id;
end $$;
revoke all on function public.save_new_work_draft(uuid,jsonb) from public,anon;
grant execute on function public.save_new_work_draft(uuid,jsonb) to authenticated;
