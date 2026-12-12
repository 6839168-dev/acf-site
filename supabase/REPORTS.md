# ACF 报表存储

每份报表按员工和工厂工作日标识。work_drafts 独立存储本人的私人草稿。report_versions 每次追加一个完整快照，工作明细按录入顺序存入 items。work_reports 以调用者权限返回最新版本，是个人记录、团队统计和 Excel 的共同数据源。

report_requests 保存原版本号、完整申请、审批人、时间及结果。退回或取消后重新申请会生成另一条记录。report_tasks 保存主管针对员工及日期发出的任务，通过审批时自动完成。

系统按 America/New_York 计算工厂日期。submission_deadline_days 默认 3，包括当天，NULL 表示不限制。草稿的 change_token 随编辑更新。提交时检查确认过的 token，按员工串行处理提交与审批。同一次调用涉及的日期、历史版本和草稿移动共同提交或回滚。

迁移按员工和日期将旧测试明细归入首版报表，然后清理旧表、退回函数和撤回权限。账号、登录认证、上下级、个人及系统设置保留。旧迁移文件作为建库历史保存。数据库回归用例在 supabase/tests/report_workflow.sql 内，使用临时身份并在事务末尾回滚。该用例以三天期限为初始条件。
