-- ACF 新系统完整替换旧系统：批次 0 清除旧账号与全部测试数据（先行）
--
-- 站长定版：旧账号/测试数据全部删除、不保留、不回填；新系统从空库起步。
-- 本批必须排在四批功能迁移之前，原因：
--   1. sole-owner 预检（批次 3）：profiles 非空且无 system_owner、或存在
--      非总管理员的 is_admin 标记时拒绝安装；先清空则预检直接通过。
--   2. operation-admin 的姓名唯一索引 profiles_display_name_unique
--      （批次 1）：旧数据若有重名会建索引失败；先清空无此风险。
--   3. sole-owner 的 guard_owner_auth_delete / guard_sole_owner_binding
--      （批次 3）一旦装上就禁止删除总管理员 auth.users 与 system_owner
--      绑定；先清空时这些守卫尚未安装，无需临时拆守卫。
-- 保留的种子/配置默认值：
--   * public.system_settings id=1 一行：重置为迁移种子默认值（新列的
--     默认值由批次 4 report-pagination-config 的 add column default 补齐）。
--   * acf_private.report_system_state 单例一行：保留并换新 generation，
--     使旧页面会话的 x-report-generation 全部失效。
--   * acf_private.report_templates 种子行不动（批次 1 整表删除）。
-- 清除范围：全部业务表数据、profiles、acf_private.system_owner、
-- auth.users 全部账号（auth.identities/sessions 等由 GoTrue 外键级联）。
-- 注意：auth.users 删除若被其它 schema 的外键（如 storage.objects.owner）
-- 以 restrict 引用且存在数据，本批会整体回滚——执行前须确认无此类数据。
-- 本文件为单事务：任一语句失败整批回滚，旧数据原样保留。
begin;

-- 旧守卫临时停用（本批末尾恢复；team_members 随后在批次 1 整表删除）：
--   protect_system_owner    禁止删除/改动总管理员 profiles 行
--   preserve_retired_profile 禁止删除已注销员工 profiles 行
--   guard_draft_generation  work_drafts 增删改要求会话带 generation 头
--   end_team_grants         team_members 删除时联动旧授权清理
alter table public.profiles disable trigger protect_system_owner;
alter table public.profiles disable trigger preserve_retired_profile;
alter table public.work_drafts disable trigger guard_draft_generation;
alter table public.team_members disable trigger end_team_grants;

-- 业务数据（子表先行，避免外键 restrict；全部带 where true，
-- 与 safeupdate 类防护兼容）。
delete from public.report_management_logs where true;
delete from public.report_recycle_bin where true;
delete from public.report_requests where true;
delete from public.report_tasks where true;
delete from public.report_versions where true;
delete from public.work_drafts where true;
delete from public.user_preferences where true;
delete from public.team_members where true;
delete from acf_private.report_grants where true;
delete from acf_private.draft_save_receipts where true;
delete from acf_private.reset_challenges where true;
delete from acf_private.employee_identity_log where true;

-- 账号：先解总管理员绑定（system_owner 外键 restrict 指向 profiles），
-- 再删档案，最后删全部登录账号。
delete from acf_private.system_owner where true;
delete from public.profiles where true;
delete from auth.users where true;

-- 新系统切换时以 2026-12-29 已确认的正式基础资料作为种子（仅隔离新建库；不应在正式库重跑本清理脚本）。
-- 系统配置重置为种子默认值（20261211184518 种子 +
-- 20261212130854 的 submission_deadline_days/factory_timezone 默认 +
-- 20261213123040 的 inactive_* 默认 '{}'）。
insert into public.system_settings(id,quick_words,areas,lines,
  submission_deadline_days,factory_timezone,
  inactive_quick_words,inactive_areas,inactive_lines)
values(1,
  array['维修','保养','更换','检查','调整','清理'],
  array['混料','磨粉','挤出','挤出养生区','贴合下基材','贴合上基材','贴合码垛','贴合冷压','贴合养生区','多片锯','开槽','IXPE','包装','空压机','RGV','其它'],
  array['1','2','3','4','1A','1B','2A','2B','5','6','7','8','9','10'],
  3,'America/New_York','{}','{}','{}')
on conflict(id) do update set
  quick_words=excluded.quick_words,
  areas=excluded.areas,
  lines=excluded.lines,
  submission_deadline_days=excluded.submission_deadline_days,
  factory_timezone=excluded.factory_timezone,
  inactive_quick_words=excluded.inactive_quick_words,
  inactive_areas=excluded.inactive_areas,
  inactive_lines=excluded.inactive_lines;

-- 报表系统单例保留，换新 generation 使旧会话失效。
update acf_private.report_system_state set generation=gen_random_uuid() where true;

alter table public.profiles enable trigger protect_system_owner;
alter table public.profiles enable trigger preserve_retired_profile;
alter table public.work_drafts enable trigger guard_draft_generation;
alter table public.team_members enable trigger end_team_grants;

commit;
