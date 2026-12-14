# ACF · 工作管理

企业内部的手机优先日报系统。员工录入私人云端草稿，按工厂工作日批量提交；领导在获准的人员范围内派发任务、审批和查看团队统计。系统由静态网页、Supabase Auth、PostgreSQL 和两个 Edge Function 组成。

[打开工作管理](https://acf.openaa.com/cloud-work.html) · [完整功能表](https://dev.openaa.com/acf.openaa.com/) · [待开发与待验收](https://dev.openaa.com/acf.openaa.com/index.html#tasks)

## 日常使用

- **录入与提交**　填写日期、班次、内容和工时，可加工序、线号、状态、备注或快捷词。点击「保存草稿」后可跨设备编辑。同一次录入遇到回执丢失，重试沿用保存编号，避免重复累计；再录一项相同工作仍可正常保存。工时输入旁同步显示小时和分钟。提交确认列出日期、项目数和工时。同一人同日分批提交会合入同一份有效日报。
- **日期与申请**　采用 America/New_York 工厂自然日，默认 3 天含当天，可选 1、2、3、5、7、15、30 天或不限过去日期。禁止未来日期。逾期草稿可申请补交；已有日报时提交修改申请，审批通过后生成新版本。
- **查看与派工**　个人及团队报表按月或指定日期查看，长按整日卡片复制纯文本。授权人员可同时选择多名员工和多个日期派发任务。团队 Excel 按当前人员和日期筛选，仅统计有效报表；按 UUID 区分同名员工。支持系统文件分享及下载。
- **账号与历史**　员工可使用中文或其他非邮箱登录名。登录名、显示姓名和员工 UUID 分开。停用可重新启用；删除登录账号会移除认证身份和在线访问权，保留原姓名、草稿、报表、工时、任务、审批、历史版本及审计。重新使用相同姓名和登录名时，会创建独立身份。
- **管理与清理**　后台包含员工、权限、系统设置、基础资料、报表和数据管理。删除报表、恢复、永久删除、查看日志各有独立权限。回收期 30 天。清理关联测试资料须预览、再次确认；整站报表重置只向指定总管理员开放。

## 代码位置

| 位置 | 用途 |
| --- | --- |
| index.html、cloud-work.html | 站点首页及登录版工作界面 |
| work/app.js、work/styles.css | 登录、录入、查询、申请、审批、账号权限及样式 |
| work/management.js、work/export.js | 回收、恢复、重置，以及 XLSX 生成和打印设置 |
| supabase/migrations/ | 按时间排序的数据库迁移、约束、行级安全策略和事务函数 |
| supabase/functions/ | acf-login、manage-employees 及两者共用的账号处理代码 |
| supabase/tests/、supabase/REPORTS.md | SQL 回归用例与报表数据库说明 |

## 本地运行与初始化

在仓库根目录运行 `python3 -m http.server 8000`，访问 `http://localhost:8000/cloud-work.html`。前端使用浏览器 ES 模块，无构建步骤。仓库默认连接生产 Supabase，开发和测试时先将 work/app.js 中的项目地址与 publishable key 换成隔离项目的配置。

新建隔离项目时依次应用 supabase/migrations/ 中的迁移，启用迁移使用的 pg_cron。保持公众注册关闭。对于空库，先完成迁移，再创建初始管理员 Auth 身份、以相同 UUID 建立已启用的管理员 profiles 档案，并将核对过的 UUID 登记到 acf_private.system_owner。生产指定管理员为 admin@acf.openaa.com。初始化后检查工厂时区、提交期限及团队关系。

## 部署与权限

1. 核对部署目标和已应用的迁移。生产项目为 acf-site，项目 ID 为 llmeppxjdbzrmlrysxjw。2026-12-13 的功能基线为 e57b95a，对应当时的迁移 20261213184647_retire_login_keep_history；草稿重试防重新增迁移 20261214002514_idempotent_drafts。
2. 先应用新增的兼容迁移，再发布依赖新接口的函数和页面。acf-login 接受未登录用户提交的账号密码，关闭网关 JWT 检查并在函数内验证密码；manage-employees 保持 JWT 检查并验证调用者、人员范围和操作权限。部署函数时一并包含 _shared/account.ts。
3. 函数运行环境提供 SUPABASE_URL、SUPABASE_ANON_KEY 和 SUPABASE_SERVICE_ROLE_KEY。服务角色密钥只用于服务端。已核对的生产函数为 acf-login 第 1 版、manage-employees 第 6 版。
4. GitHub 主分支为 main，Vercel 发布仓库根目录静态文件。一起发布 HTML 和 work/，核对生产提交以及正式域名下的登录入口。

员工默认只能处理个人业务。领导的直接授权和团队关系确定可管理范围，下授权限记录来源；撤回上级来源使对应下授失效。数据访问由数据库策略和 RPC 校验。删除登录账号与删除业务记录使用不同权限和操作。账号删除必须通过后台的专用事务，避免手工处理认证身份或历史档案。

## 回归、备份与恢复

在独立测试项目按序应用迁移，再用同一数据库连接完整执行每个 supabase/tests/*.sql 的 BEGIN 至 ROLLBACK。重置用例要求空业务库。现有 13 个测试文件覆盖草稿和提交、任务和批量派发、授权、账号创建及启停、账号删除留档、设置、回收和关联清理。设备端待验收场景维护在开发档案。

发布数据库变更前备份认证和业务数据，记录静态版本、迁移编号与函数版本。恢复演练使用独立实例，核对 auth、public、acf_private、员工 UUID、报表版本、行级安全策略及清理定时任务。验证旧账号、报表汇总与访问范围后再决定生产切换。

## 界面语言和 Excel

首页、登录页及个人设置提供中文、English、Español。登录前的选择保存在当前浏览器，登录后保存在本人偏好中，换设备登录可恢复。系统文字和班次、完成状态按所选语言显示，数据库仍使用原有业务值。姓名、工序、线号、快捷词、工作正文、备注及手写原因按原文使用。管理员可自行录入多语名称，例如“混料 / Mixing / Mezclado”。

所有语言使用相同的 Excel 模板，日报、期间汇总和工作明细固定显示中文、英文、西班牙文表头。微信纯文本复制沿用原格式。界面词表位于 work/messages.js，语言选择和静态页面翻译位于 work/i18n.js。

登录页的「忘记密码」向已绑定的邮箱发送重置链接。Supabase Auth 的 Redirect URLs 需允许 https://acf.openaa.com/recover.html。收到邮件后打开链接，输入两次新密码，再返回登录。只有内部登录名的员工仍由管理人员重置密码。

密码找回页同时显示中文、英文和西班牙文，两个密码框可分别查看。Supabase 的 Reset password 邮件正文使用 supabase/templates/recovery.html，主题为「ACF · 重置密码 / Reset password / Restablecer contraseña」。模板需同步到托管项目后才影响发出的邮件。
