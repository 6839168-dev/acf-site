-- 操作日志收窄（Feng 2026-12-18 定）：领导及被授「团队查看及导出」
-- 的员工只看日常管理操作（审批/催办/启停等）；删除、恢复、永久
-- 删除、清理、重置、授权变更类记录只管理员可见，含操作者本人
-- 的同类记录。report_management_logs 目前只写入后一类操作，日常
-- 操作尚未写入此表，故非管理员日志页暂时为空，属预期；将来日常
-- 操作写入时按 operation 名称自动对非管理员可见，新增敏感操作
-- 命名须含 delete/purge/restore/clear/expire/cleanup/reset/grant/
-- revoke 之一，否则会误露给非管理员。
begin;

create or replace function acf_private.management_log_visible(operation text)
returns boolean language sql stable security definer set search_path='' as $$
 select acf_private.allowed('admin')
 or coalesce(operation,'') !~ '(delete|purge|restore|clear|expire|cleanup|reset|grant|revoke)'
$$;
revoke all on function acf_private.management_log_visible(text) from public,anon;
grant execute on function acf_private.management_log_visible(text) to authenticated;

alter policy management_log_scope on public.report_management_logs
 using(acf_private.report_access('can_read_logs',user_id)
   and acf_private.management_log_visible(operation));

commit;
