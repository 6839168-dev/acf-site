-- Employee management order only. Admin/retired profiles remain untouched.
create sequence if not exists public.employee_display_order_seq;
alter table public.profiles add column if not exists display_order bigint;
with initial as (
 select id,row_number() over(order by display_name collate "C",id) as rank
 from public.profiles where retired_at is null and not is_admin
)
update public.profiles p set display_order=initial.rank from initial
 where p.id=initial.id and p.display_order is null and p.retired_at is null and not p.is_admin;
select setval('public.employee_display_order_seq'::regclass,
 greatest(coalesce((select max(display_order) from public.profiles),0),1),
 (select count(display_order)>0 from public.profiles));
alter table public.profiles alter column display_order set default nextval('public.employee_display_order_seq'::regclass);
create index if not exists profiles_management_order_idx on public.profiles(display_order,id)
 where is_admin=false and retired_at is null;
create or replace function public.move_employee_order(employee uuid,neighbor uuid,expected_order bigint,expected_neighbor_order bigint)
returns void language plpgsql security definer set search_path='' as $move$
declare from_order bigint;to_order bigint;
begin
 if not acf_private.allowed('admin') or employee is null or neighbor is null
    or employee=neighbor or expected_order is null or expected_neighbor_order is null
 then raise exception '无权调整员工顺序'; end if;
 perform pg_catalog.pg_advisory_xact_lock(73842119);
 select p.display_order into from_order from public.profiles p
  where p.id=employee and p.active and not p.is_admin and p.retired_at is null for update;
 select p.display_order into to_order from public.profiles p
  where p.id=neighbor and p.active and not p.is_admin and p.retired_at is null for update;
 if from_order is null or to_order is null
    or from_order<>expected_order or to_order<>expected_neighbor_order
    or (select count(*) from public.profiles p where p.active and not p.is_admin
       and p.retired_at is null and p.display_order>least(from_order,to_order)
       and p.display_order<greatest(from_order,to_order))<>0
 then raise exception '员工顺序已变化，请刷新后重试'; end if;
 update public.profiles set display_order=case id
  when employee then to_order when neighbor then from_order end
 where id in(employee,neighbor);
end $move$;
revoke all on function public.move_employee_order(uuid,uuid,bigint,bigint) from public,anon,authenticated;
grant execute on function public.move_employee_order(uuid,uuid,bigint,bigint) to authenticated;
