-- 管理员报表防删（2026-12-18）：非管理员不可删除 / 恢复 / 永久删除
-- 总管理员的报表与计划，查看 / 导出 / 审批 / 催办不变。
--
-- 背景：operation_report_access 此前只校验调用者持有对应能力、且
-- 目标员工存在，不区分目标是不是总管理员。领导或被授「删除及恢复
-- 报表 / 永久删除回收记录」的员工因此能删、恢复、永久删除管理员
-- 本人的报表与计划（身份类操作 operation_identity_access 早已堵住
-- 管理员，报表类漏了这一层）。
--
-- 改法只动这一处通用校验：can_manage_reports（删除）、
-- can_restore_reports（恢复）、can_purge_reports（永久删除）三项
-- 破坏性能力在目标为管理员（is_admin 或登记在 system_owner）且
-- 调用者不是管理员时一律不通过。六个 RPC（报表 / 计划的删除、
-- 恢复、永久删除）与 restore_current_* 全部经此校验，自动受护，
-- 错误文案沿用各 RPC 既有提示（三语词表已有，无需前端改动）。
-- can_view_team_reports / can_export_reports / can_approve_reports /
-- can_assign_tasks / can_read_logs 不加此限制，口径不变。
--
-- 连带效果（与防删一致）：非管理员的报表 / 计划管理列表
-- （manageable_work_reports / manageable_plan_versions）、回收站
-- 可见范围（recycle_scope / plan_recycle_scope 策略）与可永久删除
-- 列表（purgeable_*_recycle_entries）不再出现管理员的记录，界面上
-- 无从下手；管理员本人操作自己的报表 / 计划不受影响。
-- 回收站 30 天到期清理走 acf_private.purge_entries /
-- purge_plan_entries 系统任务，不经此校验，照常清理；清空回收站
-- （clear_bin）原本就只限管理员。备份恢复 / 整站重置 / 清理测试
-- 资料原本就只限管理员，不在本迁移范围。
begin;

create or replace function acf_private.operation_report_access(capability text, subject uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select capability in ('can_view_team_reports','can_export_reports','can_approve_reports','can_assign_tasks','can_manage_reports','can_restore_reports','can_read_logs','can_purge_reports')
 and acf_private.operation_allowed(capability)
 and (exists(select 1 from public.profiles where id=subject)
 or (capability='can_read_logs' and acf_private.allowed('admin')))
 and (capability not in ('can_manage_reports','can_restore_reports','can_purge_reports')
   or acf_private.allowed('admin')
   or not exists(select 1 from public.profiles p where p.id=subject
     and (p.is_admin or exists(select 1 from acf_private.system_owner o where o.user_id=p.id))))
$$;
revoke all on function acf_private.operation_report_access(text,uuid) from public,anon,authenticated;

commit;
