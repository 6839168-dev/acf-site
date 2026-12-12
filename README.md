# ACF 工作管理

员工按纽约工厂工作日录入私人草稿，提交日报。领导按人员管理关系审批修改与补交申请。管理员管理账号、权限、回收和系统设置。

## 运行及部署

静态入口为 cloud-work.html。在仓库根目录运行 `python3 -m http.server 8000`，打开 http://localhost:8000/cloud-work.html 。前端直接使用浏览器 ES 模块，无打包步骤。连接测试库时替换 work/app.js 的项目 URL 和 publishable key。线上静态目录需要同时发布 HTML 和 work/，避免混用不同版本。先部署兼容数据库迁移，再发布依赖新 RPC 的前端。

## 目录

- work/app.js 管理登录、录入、日报、申请、任务和权限界面。
- work/management.js 管理报表删除、恢复、回收和重置。
- work/export.js 和 work/styles.css 分别负责 Excel 和页面布局。
- supabase/migrations/ 保存数据库变更；supabase/tests/ 保存回滚型 SQL 测试。
- supabase/functions/manage-employees/ 管理员工账号创建与密码重置。

## 数据库及账号

现有项目先核对迁移历史与实际对象。仓库已按生产记录恢复两份早期授权迁移，并按生产时间戳命名历史文件。同版本迁移只执行一次。新测试项目应在隔离环境按迁移顺序初始化并核对权限。首次管理员先通过 Supabase Auth 创建账号，再由数据库管理员为该用户 UUID 建立 active、is_admin 为真的 profiles 记录。上线前检查人员管理关系、工厂时区和提交期限。

部署 manage-employees Edge Function 时由服务端提供 SUPABASE_URL、SUPABASE_ANON_KEY 和 SUPABASE_SERVICE_ROLE_KEY。服务角色密钥仅供函数使用。函数先验证调用人的登录身份与管理员权限，再创建员工或设置密码。

## 报表、授权与维护

工作日固定按 America/New_York 计算。提交期限含当天，NULL 允许任意过去日期。正式报表采用按员工、日期及版本编号追加的 JSON 快照。修改和补交通过统一申请 RPC。已发送任务可查看处理进度，审批结果阅读状态保存在数据库。

工作录入、团队查看、报表审批和报表管理分别授权。管理范围由 team_members 决定。团队 Excel 和正常报表使用同一查询；审批与管理使用各自的限定查询。

回收站保留 30 天，pg_cron 每小时第 17 分钟执行过期清理。管理员可主动永久删除。系统重置需预览、重新验证密码和确认文字，并更换系统代号。操作日志、账号、人员关系及设置保留。

## 测试与恢复

先在隔离项目执行 SQL 回归，再用员工、领导、管理员分别验证浏览器操作、权限组合与 Excel。重置场景仅在隔离项目测试。测试脚本中的 BEGIN/ROLLBACK 必须在同一连接中完整执行。发布前备份数据库并记录前端及函数版本。恢复演练先在独立实例检查 Auth、公开和私有 schema、报表版本、RLS、定时任务及权限，再决定生产切换。
