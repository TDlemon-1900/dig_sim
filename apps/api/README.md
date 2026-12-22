# @lab/api · 具身智能实验室数字孪生调度平台后端

一期脚手架后端：**Fastify 5 + TypeScript + Prisma 7（PostgreSQL 16）+ Zod 4 + JWT(httpOnly Cookie) + RBAC + OpenAPI/Swagger + Vitest**。
仅负责 `apps/api/**`；共享契约在 `packages/shared`（`API_ROUTES`、`API_PREFIX=/api/v1`、DTO、Zod schema、状态机、角色权限）。

## 快速开始

```bash
# 1) 环境（apps/api/.env 已由 scripts/setup-env.mjs 生成；可参考 .env.example）
# 2) 数据库：docker compose up -d db  （或本地已有 lab-pg-dev: localhost:5432/lab/lab_dev_password/lab_twin）
pnpm --filter @lab/api db:deploy      # 应用迁移（prisma migrate deploy）
pnpm --filter @lab/api db:seed        # 幂等种子（已有用户则跳过）
pnpm --filter @lab/api dev            # tsx watch 启动（http://localhost:4000）
# 或
pnpm --filter @lab/api build && pnpm --filter @lab/api start
```

- API 文档：<http://localhost:4000/docs>（Swagger UI，可 Cookie 试调；也可 Authorize 填 Bearer）
- OpenAPI JSON：<http://localhost:4000/docs/json>
- 健康检查：<http://localhost:4000/health>（**不带 `/api/v1` 前缀**，直接返回 `HealthStatus`；DB 不可用时 503 + `status=degraded`）

### 演示账号（密码 bcrypt 存储；`username` 登录）

| 用户名 | 密码 | 角色 | 显示名 |
|---|---|---|---|
| `admin` | `Admin@12345` | ADMIN 平台管理员 | 系统管理员 |
| `operator` | `Operator@12345` | OPERATOR 实验运营负责人 | 王运营 |
| `field` | `Field@12345` | FIELD 现场设备负责人 | 李现场 |
| `researcher` | `Researcher@12345` | RESEARCHER 研发人员 | 陈研发 |
| `experimenter` | `Experimenter@12345` | EXPERIMENTER 实验人员 | 赵实验 |
| `manager` | `Manager@12345` | MANAGER 项目负责人 | 周负责人 |

> 种子数据：1 项目、2 实验区（A 区 · 抓取与复核实验区 / B 区 · 移动操作实验区）、10 台设备、6 个工位、5 个共享区域、3 模板 / 4 流程版本、5 算法版本、4 样件 / 3 场景 / 2 评测规则、12 条实验申请（覆盖 9 种状态中的 8 种，含 COMPLETED 完整闭环）、8 个实验运行、4 个基线、4 个虚拟批次 / 19 个虚拟运行、6 条告警、52 条审计，以及维护/导出/留存/备份/升级/停用等运营记录。
> 重置演示数据：`SEED_RESET=true pnpm --filter @lab/api db:seed`（按依赖顺序清空后重建；会更换 UUID，已登录会话失效）。

## 脚本

| 命令 | 说明 |
|---|---|
| `pnpm --filter @lab/api dev` | tsx watch 开发启动（`src/server.ts`） |
| `pnpm --filter @lab/api build` | tsup 打包到 `dist/server.js`（generated/prisma 由 esbuild 内联） |
| `pnpm --filter @lab/api start` | `node dist/server.js` |
| `pnpm --filter @lab/api typecheck` | `tsc --noEmit`（含 `src`、`tests`、`prisma`） |
| `pnpm --filter @lab/api test` | Vitest 单元 + 集成（DB 不可用/未种子化时集成自动 skip） |
| `pnpm --filter @lab/api db:generate` | `prisma generate` → `generated/prisma`（TS 源码，已 gitignore） |
| `pnpm --filter @lab/api db:deploy` | `prisma migrate deploy` |
| `pnpm --filter @lab/api db:seed` | `tsx prisma/seed.ts`（幂等；`SEED_RESET=true` 重建） |
| `pnpm --filter @lab/api db:migrate` / `db:reset` / `db:studio` | 开发迁移 / 重置 / Studio |

其他（本目录 `scripts/`，仅开发辅助，不随镜像运行）：

```bash
node apps/api/scripts/verify-api.mjs          # 对运行中的后端做 198 项冒烟断言（会创建少量验证数据，建议随后重建种子）
pnpm --filter @lab/api exec tsx scripts/cleanup-verify-artifacts.ts   # 定向清理冒烟脚本的「验证用-*」记录（不重置种子）
pnpm --filter @lab/api exec tsx scripts/cleanup-garbled-algorithms.ts # 定向清理指定乱码算法版本
pnpm --filter @lab/api exec tsx scripts/inspect-db.ts                 # 只读盘点当前库
```

## 环境变量（`src/config/env.ts`，Zod 校验；缺 `DATABASE_URL` / `JWT_SECRET` 启动即报错）

| 变量 | 默认 | 说明 |
|---|---|---|
| `NODE_ENV` | `development` | `development` 时 pino-pretty；`production` 输出 JSON 且隐藏 500 细节 |
| `API_HOST` / `API_PORT` | `0.0.0.0` / `4000` | 监听地址 / 端口 |
| `DATABASE_URL` | —（必填） | PostgreSQL 连接串（`postgresql://lab:lab_dev_password@localhost:5432/lab_twin?schema=public`） |
| `JWT_SECRET` | —（必填，≥16 位） | HS256 签名密钥 |
| `JWT_EXPIRES_IN` | `8h` | JWT 有效期；同时用于 Cookie `Max-Age`（`8h → 28800s`） |
| `COOKIE_SECURE` | `false` | `true` 时 Cookie 带 `Secure`（HTTPS 部署开启） |
| `CORS_ORIGIN` | `http://localhost:3000` | 逗号分隔白名单，`credentials: true`；`*` 表示反射来源 |
| `LOG_LEVEL` | `info` | pino 日志级别（`fatal/error/warn/info/debug/trace/silent`） |

## 认证与 RBAC

- 登录：`POST /api/v1/auth/login`（限流 20 次/分钟；全局 300 次/分钟）→ `{ data: { user, token } }`（`user` 为 shared `UserDTO`；`token` 与 Cookie 值相同，供脚本/API 客户端使用，Web 端不存储），并写 httpOnly Cookie **`lab_session`**（`SameSite=Lax`、`Path=/`、`Max-Age` 与 JWT 一致、`secure` 由 `COOKIE_SECURE` 控制）。
- 同时接受 `Authorization: Bearer <token>`（token 即登录响应 `data.token` / `lab_session` Cookie 值；也可从登录 `Set-Cookie` 读取）。
- `GET /api/v1/auth/me` / `POST /api/v1/auth/logout`（清 Cookie，幂等）。
- 每次请求由 JWT 的 `sub` 查 DB 当前用户，权限来自 DB `role_permission`（缺失时回退 shared `ROLE_PERMISSIONS`）；用户禁用立即失效。
- 每个受保护路由用共享 `PermissionCode` 做 `requirePermission`；不足返回 403 `FORBIDDEN`。动作类接口按 `EXPERIMENT_ACTIONS[action].permission` 鉴权。
- 登录失败统一 401「用户名或密码错误」（不区分账号不存在/密码错误）；密码/Token 不落日志（pino redact `authorization`/`cookie`/`set-cookie`）。

## REST 端点（全部在 `/api/v1`；路径与 `API_ROUTES` 对齐）

| 模块 | 方法与路径 | 权限 | 说明 |
|---|---|---|---|
| 系统 | `GET /health`（无前缀） | 公开 | 直接返回 `HealthStatus`；DB 挂 → 503 `degraded` |
| 认证 | `POST /auth/login`、`POST /auth/logout`、`GET /auth/me` | 公开 / 登录 | Cookie + Bearer |
| 仪表盘 | `GET /dashboard/summary` | `experiment:read` | 8 统计 + 9 申请状态 + 4 设备状态 + 最近 5 申请 + 活跃告警 5 + 活跃批次 3 |
| 选项 | `GET /lookups`、`GET /experiment-templates` | `experiment:read` / `template:read` | 模板含全部流程版本与 `currentFlowVersionId` |
| 设备 | `GET /devices`、`GET /devices/:id` | `device:read` | 分页/筛选 `status` `connectivity` `labAreaId` `search` |
| 设备 | `POST /devices`、`PATCH /devices/:id` | `device:write` | 自动编号 `DEV-{区字母}-NN`；按类型写默认能力；维护状态联动维护记录/阻断；审计 |
| 孪生 | `GET /twin/map?labAreaId=` | `device:read` | 当前 `MapLayoutVersion` 坐标覆盖 + 资源状态 + `currentApplicationCode` |
| 实验 | `GET /experiment-applications`、`GET /:id` | `experiment:read` | 分页/筛选；详情含 run/steps/events/interruptions/dispatchTasks/assets/auditLogs/allowedActions/safetyNotice |
| 实验 | `POST /experiment-applications` | `experiment:create` | 校验模板/流程 PUBLISHED/算法 APPROVED+范围/样件/实验区；编号 `EXP-YYYYMMDD-NNNN`；忽略客户端 `status`/`applicantId` |
| 实验 | `POST /experiment-applications/:id/actions` | 按动作 | `SCHEDULE/START/COMPLETE/INTERRUPT/RESUME/FAIL/REQUEST_CANCEL/CONFIRM_CANCEL/REJECT`（见下） |
| 虚拟 | `GET /virtual-batches`、`GET /:id` | `virtual:read` | 统计由 runs 实时计算（0–100 百分数，1 位小数；total=0 → null）；failureReasons 聚合 |
| 算法 | `GET /algorithm-versions` | `algorithm:read` | 分页/筛选 |
| 算法 | `POST /algorithm-versions` | `algorithm:create` | 提交即 `PENDING_REVIEW`；`(name,version)` 唯一 → 409 |
| 算法 | `POST /algorithm-versions/:id/review` | `algorithm:approve` | 仅 `PENDING_REVIEW`；**提交人≠批准人**（自审 403）；APPROVE→APPROVED；REJECT→RETIRED（意见追加 description + 审计） |
| 告警 | `GET /alerts`、`PATCH /alerts/:id` | `alerts:read` / `alerts:manage` | `OPEN→IN_PROGRESS→RESOLVED→CLOSED`（允许 OPEN→RESOLVED/CLOSED、IN_PROGRESS→CLOSED；同态幂等；回退/非法 409） |
| 运营 | `GET /users`、`GET /audit-logs` | `user:read` / `audit:read` | 用户含角色/权限/isActive/lastLoginAt；审计倒序、可按 entityType/entityId/search |

### 统一响应与错误

- 成功：`{ "data": ... }`；列表：`{ "data": [...], "meta": { page, pageSize, total, totalPages } }`（`total=0` 时 `totalPages=0`）。
- 错误：`{ "error": { "code", "message", "details"?, "requestId" } }`，`code` ∈ shared `API_ERROR_CODES`；响应头 `x-request-id` 与 `error.requestId` 一致。
- 状态码：400 `VALIDATION_ERROR`（Zod 校验；`details` 为 `[{path, message}]`，便于前端字段级提示）/ `BAD_REQUEST`；401 `UNAUTHORIZED`；403 `FORBIDDEN`；404 `NOT_FOUND`；409 `CONFLICT`（状态冲突/唯一冲突）；429 `RATE_LIMITED`；500 `INTERNAL_ERROR`（生产隐藏细节并记录 requestId）；503 `SERVICE_UNAVAILABLE`。
- Prisma：`P2002`→409、`P2025`→404、`P2003/P2014`→409；未知异常不泄露堆栈。
- 未匹配路由 → 404 `NOT_FOUND` 统一信封。

### 实验状态机与动作语义（与 `packages/shared/src/transitions.ts` 一致）

| 动作 | 迁移 | 权限 | 事务内副作用（摘要） |
|---|---|---|---|
| `SCHEDULE` | PENDING→SCHEDULED | `experiment:schedule` | 队列项→SCHEDULED；清等待原因；审计 |
| `START` | SCHEDULED→RUNNING | `experiment:schedule` | 创建 `RUN`（`RUN-YYYYMMDD-NNNN`）；按流程 steps 建 `StepRecord`（首步 RUNNING）；首步 `DispatchTask`（同类型设备优先可用）；占用设备/空闲工位/共享区（不抢占他人在用设备）；审计 |
| `COMPLETE` | RUNNING→COMPLETED | `experiment:schedule` | 步骤全部 COMPLETED；生成 RESULT 报告资产 + AssetLink；计算完整率与 `archiveStatus`；释放资源；审计 |
| `INTERRUPT` | RUNNING→INTERRUPTED | `experiment:field` | 当前步骤→WAITING_CONFIRM；创建 `InterruptionRecord`（`INT-…`，PENDING_VERIFY，按备注推断 type）；cascade 站/区→HELD；派发标记待核实；创建告警（`实验 <code> 中断待核对`，LINK_LOST/SAFETY→CRITICAL，否则 WARNING）；审计 |
| `RESUME` | INTERRUPTED→RUNNING | `experiment:field` | 最近 open 中断→RESOLVED；关联告警→RESOLVED；HELD→OCCUPIED；对下一步新建 `DispatchTask`（`attemptNo+1`、新 `dispatchKey`，不重放旧命令）；审计 |
| `FAIL` | INTERRUPTED→FAILED | `experiment:field` | 首个未完成步骤→FAILED、其余→CANCELLED；中断→RESOLVED（`resumeDecision=END`）；告警→RESOLVED；释放资源；`archiveStatus=INCOMPLETE`；审计 |
| `REQUEST_CANCEL` | PENDING/SCHEDULED/RUNNING/INTERRUPTED→CANCELLING | `experiment:cancel` | `cancelType=REQUESTED`；队列项取消；run→CANCELLING；创建 `CANCEL_PENDING` 中断（OPEN）+「取消处理中」告警；进行中派发标记停止 + 新建 `STOP` 任务；资源保持占用；审计 |
| `CONFIRM_CANCEL` | CANCELLING→CANCELLED | `experiment:confirm_cancel` | run→CANCELLED/endedAt；未完成步骤→CANCELLED；派发→STOPPED（`stopConfirm=CONFIRMED`）；中断→CLOSED；告警→RESOLVED；释放资源；审计 |
| `REJECT` | PENDING→CANCELLED | `experiment:schedule` | `cancelType=REJECTED`；队列项取消；审计 `experiment.reject`（message 含 `REJECTED`） |

- **禁止 `RUNNING→FAILED` 直连**：`EXPERIMENT_ACTIONS.FAIL.from = ['INTERRUPTED']`；`RUNNING` 下尝试 `FAIL` 返回 409。
- 动作校验顺序：动作不存在/参数非法 → 400；无权限 → 403；状态不允许 → 409（`message` 含当前状态与允许动作，`details.allowedActions` 为当前用户可用动作）。
- `allowedActions` 一律由 shared `allowedExperimentActions(status, 当前用户权限)` 计算；`safetyNotice` 恒为 shared `SAFETY_BOUNDARY_NOTICE`。
- 所有动作在同一事务内更新申请/运行/步骤/派发/中断/告警/资源/资料并写 `AuditLog`；审计写入失败随事务回滚（不静默）。

## 数据模型（Prisma 7）

- schema：`prisma/schema.prisma`；配置：`prisma7.config.ts`（Prisma CLI 7.10.1 加载；`datasource.url` 取 `DATABASE_URL`）；迁移：`prisma/migrations/20261222034756_init/migration.sql`。
- **39 个共享实体 + 1 张支撑表 `role_permission`**（共 40 张表）：`app_user`（User 单角色 `roleId`，可扩展 `user_role`）、`app_role`、`permission`、`role_permission`、`project`、`project_member`、`lab_area`、`map_layout_version`、`device`、`device_capability`、`station`、`shared_region`、`maintenance_record`、`experiment_template`、`flow_version`、`experiment_application`、`experiment_run`、`step_record`、`field_event`、`interruption_record`、`resource_reservation`、`queue_entry`、`dispatch_task`、`baseline_record`、`scenario`、`sample`、`evaluation_rule`、`virtual_batch`、`virtual_run`、`algorithm_version`、`experiment_asset`、`asset_link`、`export_record`、`retention_record`、`audit_log`、`alert_record`、`notification`、`backup_record`、`upgrade_record`、`decommission_record`。
- 表名统一 `@@map("snake_case")`；列名为 Prisma 默认的 camelCase（"字段 camelCase 即可，映射说明由 docs/07 统一"）；状态列用 `String` + 索引（值来自 shared 常量，不用 PG enum）；时间统一 `DateTime @db.Timestamptz(3)`。
- 关系：项目↔实验区↔设备/工位/共享区/布局版本；模板↔流程版本↔申请↔运行↔步骤/事件/中断/派发/资料/基线；申请↔算法/样件/实验区/模板/流程/申请人；虚拟批次↔运行↔算法/场景/样件；资料↔AssetLink↔运行；告警↔设备/申请/中断；审计 `actorId` 可空。
- 编号：`EXP/RUN/INT/ALT/DSP/AST/MNT/ALG-YYYYMMDD-NNNN`（Asia/Shanghai 日期键，按当日已有编号取下一个未占用序号，P2002 自动重试）；设备 `DEV-{区字母}-{NN}`；模板/流程/样件/场景/规则/算法种子用短码（`TPL-001`、`FV-002`、`SMP-001`、`SCN-001`、`EVAL-001`、`ALG-001`）。
- 种子：`prisma/seed.ts`，幂等（已有用户则跳过）；`SEED_RESET=true` 按依赖顺序清空重建。

## 测试

- `tests/unit/domain.test.ts`：状态机（含禁止 RUNNING→FAILED、REJECT/PENDING→CANCELLED、取消流）、RBAC 权限矩阵与 `permissionsOfUser`（DB 优先/回退/过滤）、算法适用范围、告警迁移、中断类型推断、编号/时长解析、`parseFlowSteps`、虚拟批次统计、错误与 Prisma 错误映射。
- `tests/integration/api.test.ts`：`buildApp` + `app.inject` + 真实 DB；覆盖健康/OpenAPI、Cookie/Bearer/登出/401、RBAC 403、只读契约（仪表盘/选项/模板/设备/孪生/种子实验/虚拟批次/用户/审计）、设备新增+维护、实验生命周期（创建校验、排期→开工→中断→恢复→再中断→异常结束、取消流、驳回、完成）、算法提交/自审拦截/批准/驳回、告警状态机、审计与错误信封。
  - DB 不可用或未种子化时自动 skip 并打印原因；只创建/清理「自动化测试-」前缀记录，不改种子数据（允许与前端联调并行）。
- 运行：`pnpm --filter @lab/api test`（需先 `db:deploy` + `db:seed` 才能跑集成；无 DB 时单元测试仍通过）。

## Docker

- `apps/api/Dockerfile`：多阶段（`node:24-alpine` + `npm i -g pnpm@11.25.0`；builder 安装/构建；runner 以 `node` 用户运行）；`CMD` = `db:deploy && db:seed && start`；`EXPOSE 4000`；含 `/health` HEALTHCHECK。构建上下文为仓库根（见根 `docker-compose.yml` 的 `api` 服务）。**本次未实际构建镜像**（由 lead 统一验证）。
- 构建时 `prisma generate` 使用占位 `DATABASE_URL`（不连接数据库）；运行时由 compose 注入真实 `DATABASE_URL`。

## 与 shared 契约 / 文档的说明与一期未实现项（P2）

- **无 shared 偏差**：DTO 字段名/类型、`API_ROUTES`、`API_ERROR_CODES`、状态机、`ROLE_PERMISSIONS`、`SAFETY_BOUNDARY_NOTICE` 均直接引用 `@lab/shared`；未修改 shared/根配置。
- 主要语义决策：
  - 创建实验的**业务校验失败**（模板/流程/算法/样件/实验区不满足）返回 400 `VALIDATION_ERROR`（shared 无 422 错误码；`details` 为 `[{path, message}]`），按 id 查找资源失败返回 404。
  - `AuditLog.actorRole` 存中文角色名（如「实验运营负责人」）；`actorId` 仍关联用户。
  - 虚拟批次 `failedRuns` 统计 `FAILED + CANCELLED`；`successRate = round(succeeded/total*1000)/10`。
  - 算法驳回（REJECT）置 `RETIRED`，`approvedBy/approvedAt` 保持空（审核人记录在 `reviewComment` 与审计 `algorithm.reject`）；审核意见追加到 `description` 的 `【审核驳回】` 段。
  - `AlertRecord.level` 使用 shared `AlertLevel`（`INFO/WARNING/CRITICAL`）；`source` 使用 `DEVICE/EXPERIMENT/MAINTENANCE` 等字符串。
  - 种子 `BaselineRecord` 按 `B-01~B-04` 拆为 4 条单指标记录（value/unit/sampleSize），而非 D5 的一条四指标行，便于演示与后续对比。
  - 种子除 3 个指定虚拟批次外，额外增加 `BATCH-20261222-0002`（QUEUED，0 runs），用于覆盖「total=0 → successRate=null」并满足仪表盘「活跃批次 3 条」（RUNNING/PARTIAL_FAILED/QUEUED）。
  - 种子 A 区 `CAM-01` 为 `AVAILABLE`（运行中申请尚在第 3 步「抓取」，未到相机复核），以保证设备四态（可用/占用/维护/停用）齐全。
  - `Role` 内置 6 角色对应 shared `ROLE_CODES`（ADMIN/OPERATOR/FIELD/RESEARCHER/EXPERIMENTER/MANAGER）；未建 `user_role` 多角色关联（一期单角色 `User.roleId`，DB 中 `RolePermission` 支撑 RBAC）。
- 一期未实现（P2，已在路由清单中标注）：虚拟批次创建/取消/重跑、模板与流程版本创建/发布、通知列表/已读、导出/留存/备份/升级/停用管理接口、维护记录列表、用户管理（新增/禁用/改角色）、`ResourceReservation`/`QueueEntry` 管理接口、异步 outbox/WebSocket/现场设备接入（IF-01/IF-05 真实对接）、刷新令牌/SSO（IF-06）、`refresh` 与分页游标等。相关数据表与种子已就绪，供后续迭代。
- 其他 P2 加固项：非 root 已启用（`USER node`）；可进一步加 CSP 细化、审计导出、请求幂等键、对象存储真实上传、限流分布式存储（Redis）等。
