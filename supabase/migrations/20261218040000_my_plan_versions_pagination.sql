-- 个人计划分页（2026-12-18）：my_plan_versions 改四参版。
--
-- 部署顺序：DB 先行，先执行本迁移、再发布前端。旧前端按
-- from_date/to_date 命名参数调用，page_size/page_offset 有默认值，
-- DB 先行时旧前端照常工作（默认 1000 与旧 PostgREST 行数上限一致）；
-- 新前端会传 page_size/page_offset，DB 未先行时 PostgREST 找不到
-- 对应函数签名、个人计划列表/导出/精确周期查询会直接报错。
--
-- 语义不变：只返回本人每个周期的最新有效版本，空最新版（已删除）
-- 不返回，周期与查询范围相交即返回。分页在外层做：内层 distinct on
-- 取每周期最新版并滤掉空版，外层按周期倒序 order + limit/offset，
-- 与 team_plan_versions 的分页口径一致。page_size 上限 1000（默认值），
-- 前端列表传 100、导出传 200、精确周期查找传 100 循环到找到为止。
begin;

drop function public.my_plan_versions(date,date);

create function public.my_plan_versions(from_date date, to_date date, page_size integer default 1000, page_offset integer default 0)
returns setof public.plan_versions
language plpgsql stable security definer set search_path='' as $personal_plan$
begin
 if auth.uid() is null or not coalesce(acf_private.operation_allowed('can_write'),false) then raise exception '没有查看权限';end if;
 if from_date is null or to_date is null or from_date>to_date or to_date-from_date>366 or page_size is null or page_size not between 1 and 1000 or page_offset is null or page_offset<0 then raise exception '查询日期范围无效';end if;
 return query select latest.* from (
  select distinct on (v.period_start,v.period_end) v.*
  from public.plan_versions v
  where v.user_id=auth.uid() and v.period_start<=to_date and v.period_end>=from_date
  order by v.period_start desc,v.period_end desc,v.revision desc
 ) latest where latest.items<>'[]'::jsonb
 order by latest.period_start desc,latest.period_end desc
 limit page_size offset page_offset;
end $personal_plan$;
revoke all on function public.my_plan_versions(date,date,integer,integer) from public,anon;
grant execute on function public.my_plan_versions(date,date,integer,integer) to authenticated;

commit;
