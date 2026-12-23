# @lab/api · 具身智能实验室数字孪生调度平台后端

> **历史开发快照**：本文的测试数量（98）、表/迁移/账号/verify-api 计数等已过时；最新一期交付说明、安装与验证证据请以 [D12 一期最终交付说明](../../docs/12-一期最终交付说明.md) 与 [D18 部署运维与备份恢复手册](../../docs/18-P1-部署运维与备份恢复手册.md) 为准（当前 API 测试 212/212，43 文件；52 模型/3 迁移）。

一期脚手架后端（D8 评审加固版）：**Fastify 5 + TypeScript + Prisma 7（PostgreSQL 16）+ Zod 4 + JWT(httpOnly Cookie/Bearer) + RBAC + OpenAPI/Swagger + Vitest**。
仅负责 `apps/api/**`；共享契约在 `packages/shared`（`API_ROUTES`、`API_PREFIX=/api/v1`、DTO、Zod schema、状态机、角色权限）。D8 整改项 CR-01/02/03/04/05/06/10/11/14/16/18/24 与生产环境安全均已落地（详见文末「D8 加固对照」）。

## 快速开始

```bash
# 1) 环境：apps/api/.env（可参考 .env.example；本地由 scripts/setup-env.mjs 生成随机口令/JWT_SECRET）
# 2) 数据库：docker compose up -d db  （或已有 PostgreSQL；.env 的 DATABASE_URL 指向它）
pnpm --filter @lab/api db:deploy      # 应用迁移（含新迁移 20261222130133_hardening）
pnpm --filter @lab/api db:seed        # 幂等种子（已有用户则跳过；SEED_RESET=true 重建）
pnpm --filter @lab/api dev            # tsx watch 启动（http://localhost:4000）
# 或
pnpm --filter @lab/api build && pnpm --filter @lab/api start
```

- API 文档：<http://localhost:4000/docs>（由 `ENABLE_DOCS` 控制；本地默认开、生产默认关；可 Cookie 试调，也可 Authorize 填 Bearer）
- OpenAPI JSON：<http://localhost:4000/docs/json>
- 健康检查：<http://localhost:4000/health>（**不带 `/api/v1` 前缀**，直接返回 `HealthStatus`；DB 不可用时 503 + `status=degraded`）
- 报告归档目录：`STORAGE_DIR/reports/`（默认 `apps/api/storage/reports/`，Docker 下 `/app/apps/api/storage/reports/`）

### 演示账号（密码 bcrypt 存储；`username` 登录；**仅本地演示**）

| 用户名 | 密码 | 角色 | 显示名 |
|---|---|---|---|
| `admin` | `Admin@12345` | ADMIN 平台管理员（只读 + 运维：设备/告警/用户/审计） | 系统管理员 |
| `operator` | `Operator@12345` | OPERATOR 实验运营负责人（排期/开工/完成/取消/审批/告警） | 王运营 |
| `field` | `Field@12345` | FIELD 现场设备负责人（A 区现场动作/确认取消/设备写/告警处理） | 李现场 |
| `researcher` | `Researcher@12345` | RESEARCHER 研发人员（创建/取消本人申请、提交算法） | 陈研发 |
| `experimenter` | `Experimenter@12345` | EXPERIMENTER 实验人员（创建/取消本人申请、仅见本人） | 赵实验 |
| `manager` | `Manager@12345` | MANAGER 项目负责人（只读） | 周负责人 |

> 生产环境（`NODE_ENV=production`）种子**不打印演示口令**（仅打印账号名与提示）；请以交付/初始化记录为准并在首次登录后更换。
> 种子数据：1 项目、2 实验区、10 设备（可用 1 / 占用 7 / 维护 1 / 停用 1；在线 7 / 失联 1 / 离线 2）、6 工位、5 共享区、3 模板 / 4 流程版本、5 算法版本（2 APPROVED / 1 PENDING_REVIEW / 1 RETIRED / 1 DRAFT）、4 样件 / 3 场景 / 2 评测规则、12 条实验申请（8 种非零状态：PENDING 2 / SCHEDULED 1 / RUNNING 2 / INTERRUPTED 1 / CANCELLING 1 / COMPLETED 3 / CANCELLED 1 / FAILED 1）、8 运行、4 基线、4 虚拟批次 / 19 虚拟运行、6 告警、24 资料（含 4 份真实报告文件）、24 资料关联、52 审计；队列 12 条（WAITING 2 / SCHEDULED 4 / CANCELLED 6）；预约 31 条（ACTIVE 8 / HELD 7 / RESERVED 3 / RELEASED 13）。
> 种子自洽：`COMPLETED/FAILED/CANCELLED/CANCELLING` 不留活跃队列/预约；`INTERRUPTED` 的占用设备 `dispatchBlocked=true`（AMR-02 `LOST`、ARM-02 `INTERRUPTED`），预约 `HELD`；`CANCELLING` 保留占用（CAM-02 / ST-A3 / SR-A2 占用，预约 `HELD`）；`FIELD`（李现场）数据范围仅 A 区（`ProjectMember.labAreaIds=[AREA-A]`），其余成员 A+B。
> 重置演示数据：`SEED_RESET=true pnpm --filter @lab/api db:seed`（清空并重建、清空 `STORAGE_DIR/reports` 后重写 4 份报告；会更换 UUID，已登录会话失效）。

## 脚本

| 命令 | 说明 |
|---|---|
| `pnpm --filter @lab/api dev` | tsx watch 开发启动（`src/server.ts`） |
| `pnpm --filter @lab/api build` | tsup 打包到 `dist/server.js`（generated/prisma 由 esbuild 内联） |
| `pnpm --filter @lab/api start` | `node dist/server.js` |
| `pnpm --filter @lab/api typecheck` | `tsc --noEmit`（含 `src`、`tests`、`prisma`） |
| `pnpm --filter @lab/api test` | Vitest 单元 + 集成（共 **98** 用例；DB 不可用/未种子化时集成自动 skip；宿主与容器内均可跑，见「测试」） |
| `pnpm --filter @lab/api db:generate` | `prisma generate` → `generated/prisma`（TS 源码，已 gitignore） |
| `pnpm --filter @lab/api db:deploy` | `prisma migrate deploy` |
| `pnpm --filter @lab/api db:seed` | `tsx prisma/seed.ts`（幂等；`SEED_RESET=true` 重建） |
| `pnpm --filter @lab/api db:migrate` / `db:reset` / `db:studio` | 开发迁移 / 重置 / Studio |

验证脚本（本目录 `scripts/` 仅开发辅助，不随镜像运行）：

```bash
node scripts/smoke.mjs                 # 仓库根：只读冒烟 21 项（lead 维护；不修改数据）
node scripts/smoke.mjs --mutate        # 仓库根：额外写流程 34 项（创建/排期/开工/中断/恢复/完成、算法、告警）
node apps/api/scripts/verify-api.mjs   # 本目录：API 验证（84 项断言，2026-12-22 D8 V0.2 收尾实测 84/84；「验证用-*」前缀；结束自动清理数据+本次报告，--keep 可保留）
pnpm --filter @lab/api exec tsx scripts/cleanup-verify-artifacts.ts   # 手动清理「验证用-*」记录 + 其运行生成的 report-*.md（不删种子 4 份报告；verify 正常会自动调用）
pnpm --filter @lab/api exec tsx scripts/inspect-db.ts                 # 只读盘点当前库
```

## 环境变量（`src/config/env.ts`，Zod 校验；缺 `DATABASE_URL` / `JWT_SECRET` 启动即报错）

| 变量 | 默认 | 说明 |
|---|---|---|
| `NODE_ENV` | `development` | `development` 时 pino-pretty；`production` 输出 JSON、隐藏 500 细节、启用生产安全校验 |
| `API_HOST` / `API_PORT` | `0.0.0.0` / `4000` | 监听地址 / 端口 |
| `DATABASE_URL` | —（必填） | PostgreSQL 连接串 |
| `JWT_SECRET` | —（必填） | HS256 签名密钥。**生产环境**要求：长度 ≥32、不得含 `change-me/CHANGE_ME/dev-only/secret/example/placeholder` 等占位字样、不同字符 ≥8（弱密钥启动即失败并说明原因）；非生产环境至少 16 位 |
| `JWT_EXPIRES_IN` | `8h` | JWT 有效期；同时用于 Cookie `Max-Age`（`8h → 28800s`） |
| `COOKIE_SECURE` | 生产 `true`；其它 `false` | 未显式设置时：`NODE_ENV=production` 默认 `true`（HTTPS 部署），其余默认 `false`（本地 HTTP 演示） |
| `CORS_ORIGIN` | `http://localhost:3000,http://127.0.0.1:3000` | 逗号分隔来源白名单（`credentials: true`；CR-27 同时放行 localhost 与 127.0.0.1 的 3000）。生产禁止 `*`（启动报错）；开发可 `*`（此时 CSRF Origin 校验放行任意来源） |
| `LOG_LEVEL` | `info` | pino 日志级别（`fatal/error/warn/info/debug/trace/silent`） |
| `TRUST_PROXY` | `false` | Fastify `trustProxy`：`false`（直连 API，不信任 `X-Forwarded-For`，防伪造绕过限流）/ `true` / 数字（信任跳数）/ 地址或 CIDR 字符串（如 `loopback`、`127.0.0.1,10.0.0.0/8`） |
| `ENABLE_DOCS` | 生产 `false`；其它 `true` | 是否注册 `/docs` 与 `/docs/json`；生产需显式 `true` 才暴露 Swagger |
| `STORAGE_DIR` | `./storage` | 本地归档目录（相对 `apps/api` 工作目录解析；Docker 下即 `/app/apps/api/storage`）；报告写入 `STORAGE_DIR/reports/report-<runNo>.md` |

> 生产部署要点（D8 CR-07/CR-08）：`NODE_ENV=production` + 强随机 `JWT_SECRET` + `COOKIE_SECURE=true`（HTTPS）+ `ENABLE_DOCS=false` + 明确 `CORS_ORIGIN` + `TRUST_PROXY=false`（除非确有可信反向代理）+ `SEED_ON_START=false`；种子不打印口令。
> 本地 `.env` 示例：`COOKIE_SECURE=false`、`TRUST_PROXY=false`、`ENABLE_DOCS=true`、`CORS_ORIGIN=http://localhost:3000,http://127.0.0.1:3000`。

## 认证、CSRF 与 RBAC

- 登录：`POST /api/v1/auth/login`（限流 20 次/分钟；全局 300 次/分钟）→ `{ data: { user, token } }`（`user` 为 shared `UserDTO`；`token` 与 Cookie 值相同，供脚本/API 客户端使用），并写 httpOnly Cookie **`lab_session`**（`SameSite=Lax`、`Path=/`、`Max-Age` 与 JWT 一致、`secure` 由 `COOKIE_SECURE` 控制）。
- 同时接受 `Authorization: Bearer <token>`（token 即登录响应 `data.token` / `lab_session` Cookie 值）。
- `GET /api/v1/auth/me` / `POST /api/v1/auth/logout`（清 Cookie，幂等）。
- **权限来源（CR-06/CR-14）**：每次请求由 JWT `sub` 查 DB 当前用户；权限**仅来自 DB `role_permission`（权威、默认拒绝，fail-closed）**——`role_permission` 为空即无任何权限，不再回退 shared 默认矩阵；`user.isActive=false`、`user.status!=='ACTIVE'` 或角色 `status!=='ACTIVE'` 一律 401 拒绝。**登录路径同样校验角色状态**（D8 V0.2 CR-14 收尾）：角色非 ACTIVE 时登录返回 401（统一文案「账号角色已停用或不可用，请联系管理员」，不发 Cookie），既有会话请求同样 401；登录/鉴权不信任客户端角色字段。
- 每个受保护路由用共享 `PermissionCode` 做 `requirePermission`；不足返回 403 `FORBIDDEN`。动作类接口按 `EXPERIMENT_ACTIONS[action].permission` 鉴权。
- **CSRF 纵深（CR-18 / CR-27）**：全局 `preHandler` 对写请求（`POST/PATCH/PUT/DELETE`）校验 `Origin`：携带 `Origin` 且不在 `CORS_ORIGIN` 白名单 → 403 `FORBIDDEN`（含登录接口；不落库）；`Origin` 缺失（curl/脚本）放行；`Authorization: Bearer` 请求放行（非浏览器自动凭据）；GET/HEAD 不受限。`CORS_ORIGIN` 各来源均放行（本地默认 `http://localhost:3000` 与 `http://127.0.0.1:3000`）；恶意来源仍 403。注意：直连 4000 用 Cookie 会话且带 `Origin: http://localhost:4000` 会被 403（白名单只认 `CORS_ORIGIN`）；经前端 3000 同源代理（`Origin: http://localhost:3000` 或 `http://127.0.0.1:3000`）或 Bearer/无 Origin 正常。
- 登录失败统一 401「用户名或密码错误」；密码/Token 不落日志（pino redact `authorization`/`cookie`/`set-cookie`）。
- 响应头：`x-request-id` 回显（错误信封 `error.requestId` 一致）；helmet 安全头（含 CSP，允许 Swagger UI 所需资源；前端/代理另见 CR-17）。

### 角色权限矩阵（shared `ROLE_PERMISSIONS`，种子写入 DB `role_permission`）

| 角色 | 权限（18 项中） | 关键边界 |
|---|---|---|
| ADMIN 平台管理员 | 11 项：`experiment:read`、`device:read/write`、`template:read`、`virtual:read`、`algorithm:read`、`alerts:read/manage`、`ops:read`、`user:read`、`audit:read` | **只读 + 运维**：不参与业务动作（无 create/schedule/field/cancel/confirm_cancel/algorithm:create/approve）；可登记/维护设备、处理告警、查用户与审计 |
| OPERATOR 实验运营负责人 | 13 项：`experiment:read/schedule/cancel`、`device:read`、`template:read`、`virtual:read`、`algorithm:read/approve`、`alerts:read/manage`、`ops:read`、`user:read`、`audit:read` | 排期/开工/完成/驳回/申请取消/审批算法/处理告警；**无** 创建实验、设备写、现场动作、确认取消 |
| FIELD 现场设备负责人 | 7 项：`experiment:read`、`experiment:field`、`experiment:confirm_cancel`、`device:read/write`、`alerts:read`、`ops:read` | 现场中断/恢复/异常结束/确认取消 + 设备写（**仅所辖实验区**：种子仅 A 区）；**无** 模板/虚拟/算法读、告警处理、申请取消 |
| RESEARCHER 研发人员 | 7 项：`experiment:read/create/cancel`、`template:read`、`virtual:read`、`algorithm:read/create` | 创建/取消本人申请、提交算法；**无** 设备读、告警读、算法审批（提交人≠批准人） |
| EXPERIMENTER 实验人员 | 5 项：`experiment:read/create/cancel`、`device:read`、`template:read` | **仅本人申请**：列表/详情/统计仅本人（他人详情 403）；创建/取消本人申请；**无** 告警/虚拟/算法读 |
| MANAGER 项目负责人 | 9 项：`experiment:read`、`device:read`、`template:read`、`virtual:read`、`algorithm:read`、`alerts:read`、`ops:read`、`user:read`、`audit:read` | 全量只读，无任何写/动作权限 |

### 对象级授权 / 数据范围（CR-05，单项目内）

- **EXPERIMENTER（R1）**：`GET /experiment-applications` 仅返回本人申请（`applicantId=当前用户`）；`GET /:id` 仅本人，他人申请返回 403 `FORBIDDEN`（统一文案「无权访问该实验申请（仅可查看本人申请）」）；`/dashboard/summary` 的申请统计/按状态/最近申请仅本人；`REQUEST_CANCEL` 仅本人。
- **REQUEST_CANCEL**：仅**申请人本人**或**OPERATOR（R3）**可发起；其它角色（即使有 `experiment:cancel`，如 RESEARCHER 对他人申请）→ 403（「仅申请人本人或实验运营负责人可申请取消该实验」）。
- **FIELD（R4）**：现场动作（`INTERRUPT/RESUME/FAIL/CONFIRM_CANCEL`）与设备 `POST/PATCH` 仅限其 `ProjectMember.labAreaIds`（种子 FIELD 仅 A 区）；越区 → 403（「当前账号仅可操作所辖实验区内的实验 / 仅可维护所辖实验区内的设备」）。ADMIN 设备写不受实验区限制；OPERATOR 无 `device:write` → 设备写 403。
- 其余角色读范围：单项目内可读（非 R1）；告警/虚拟/算法/模板/设备/用户/审计仍受各自 `*:read` 权限约束。

## REST 端点（全部在 `/api/v1`；路径与 `API_ROUTES` 对齐）

| 模块 | 方法与路径 | 权限 | 说明 |
|---|---|---|---|
| 系统 | `GET /health`（无前缀） | 公开 | 直接返回 `HealthStatus`；DB 挂 → 503 `degraded` |
| 认证 | `POST /auth/login`、`POST /auth/logout`、`GET /auth/me` | 公开 / 登录 | Cookie + Bearer；登录返回 `data.token`；写请求受 CSRF Origin 校验 |
| 仪表盘 | `GET /dashboard/summary` | `experiment:read` | 8 统计 + 9 申请状态 + 4 设备状态 + 最近 5 申请 + 活跃告警 5 + 活跃批次 3；**按权限/数据范围收敛**（R1 申请仅本人；无 `alerts:read` → 告警空且 0；无 `virtual:read` → 批次空且 0；无 `device:read` → 设备统计全 0；无 `template:read` → 已发布模板 0；DTO 结构保持完整） |
| 选项 | `GET /lookups`、`GET /experiment-templates` | `experiment:read` / `template:read` | 模板含全部流程版本与 `currentFlowVersionId` |
| 设备 | `GET /devices`、`GET /devices/:id` | `device:read` | 分页/筛选 `status` `connectivity` `labAreaId` `search`；`code asc, id asc` 稳定排序 |
| 设备 | `POST /devices`、`PATCH /devices/:id` | `device:write` | 自动编号 `DEV-{区字母}-NN`；按类型写默认能力；**禁止手动置 OCCUPIED（400）**；活跃占用/在途派发时禁止改状态为 AVAILABLE/MAINTENANCE/DISABLED、禁止改实验区/类型（409，提示先中断/结束/取消），允许改 name/model/maintenanceOwner/位置；维护状态联动维护记录/阻断；FIELD 仅所辖区；审计 |
| 孪生 | `GET /twin/map?labAreaId=` | `device:read` | 当前 `MapLayoutVersion` 坐标覆盖 + 资源状态 + `currentApplicationCode`；默认第一实验区 |
| 实验 | `GET /experiment-applications`、`GET /:id` | `experiment:read` | 分页/筛选；R1 仅本人；详情含 run/steps/events/interruptions/dispatchTasks/assets/auditLogs（倒序 20 条）/allowedActions/safetyNotice |
| 实验 | `POST /experiment-applications` | `experiment:create` | 校验模板/流程 PUBLISHED/算法 APPROVED+范围/样件/实验区；编号 `EXP-YYYYMMDD-NNNN`（冲突重试）；忽略客户端 `status`/`applicantId`；入队 WAITING；审计 |
| 实验 | `POST /experiment-applications/:id/actions` | 按动作 | 动作不存在 400 → 无权限 403 → 对象级授权 403 → 状态冲突 409；**事务内行锁**；见下 |
| 虚拟 | `GET /virtual-batches`、`GET /:id` | `virtual:read` | 统计由 runs 实时计算（0–100 百分数，1 位小数；total=0 → null）；failureReasons 聚合；`createdAt desc, id desc` |
| 算法 | `GET /algorithm-versions` | `algorithm:read` | 分页/筛选；`createdAt desc, id desc` |
| 算法 | `POST /algorithm-versions` | `algorithm:create` | 提交即 `PENDING_REVIEW`；`(name,version)` 唯一 → 409 |
| 算法 | `POST /algorithm-versions/:id/review` | `algorithm:approve` | 事务内行锁：仅 `PENDING_REVIEW` 可审核（否则 409）；**提交人≠批准人**（自审 403）；APPROVE→APPROVED；REJECT→RETIRED（意见追加 description + 审计）；并发 APPROVE∥REJECT 恰一个成功、另一个 409 |
| 告警 | `GET /alerts` | `alerts:read` | 分页/筛选；`createdAt desc, id desc`；含处理说明/解决人/关闭人/关闭说明/重复次数/最后发生时间 |
| 告警 | `PATCH /alerts/:id` | `alerts:manage` | **严格状态机**：`OPEN→IN_PROGRESS→RESOLVED→CLOSED`（同态幂等 200；跳级/回退 409 `details.{from,to,allowedNextStatuses}`）；`note` → `resolutionNote`（RESOLVED）或 `closeNote`（CLOSED）；RESOLVED→CLOSED 不覆盖解决信息；行锁 + 审计 `alert.update`（含 note） |
| 运营 | `GET /users`、`GET /audit-logs` | `user:read` / `audit:read` | 用户含角色/权限/isActive/lastLoginAt；审计 `createdAt desc, id desc`、可按 entityType/entityId/search |

### 统一响应与错误

- 成功：`{ "data": ... }`；列表：`{ "data": [...], "meta": { page, pageSize, total, totalPages } }`（`total=0` 时 `totalPages=0`）。
- 错误：`{ "error": { "code", "message", "details"?, "requestId" } }`，`code` ∈ shared `API_ERROR_CODES`；响应头 `x-request-id` 与 `error.requestId` 一致。
- 状态码：400 `VALIDATION_ERROR`（Zod；`details` 为 `[{path, message}]`）/ `BAD_REQUEST`；401 `UNAUTHORIZED`；403 `FORBIDDEN`；404 `NOT_FOUND`；409 `CONFLICT`（状态冲突/唯一冲突/并发冲突）；413 请求体过大；415 不支持的 `Content-Type`（保留 415，不降级 400；Fastify 默认支持 `application/json` 与 `text/plain`，其它如 `application/xml` → 415）；429 `RATE_LIMITED`；500 `INTERNAL_ERROR`（生产隐藏细节并记录 requestId）；503 `SERVICE_UNAVAILABLE`。
- 并发/事务错误映射（CR-16）：`P2034`（写冲突/死锁）、`P2028`（事务 API 错误）、原生 `40P01/40001` → **409 CONFLICT**（`details.retryable=true`，动作路径已有限重试 3 次）；`P2002` → 409（动作路径有限重试后仍冲突）；`P1001/P1002/P1008/P1017`（DB 不可达）→ 503；`P2025`→404；`P2003/P2014`→409；`P2023`→400。未知异常不泄露堆栈。
- 动作/审批/告警处理均**不因并发返回 500**；重复动作由状态机返回 409。

### 实验状态机与动作语义（与 `packages/shared/src/transitions.ts` 一致）

| 动作 | 迁移 | 权限 | 事务内副作用（摘要） |
|---|---|---|---|
| `SCHEDULE` | PENDING→SCHEDULED | `experiment:schedule` | 队列项→SCHEDULED；清等待原因；审计 |
| `START` | SCHEDULED→RUNNING | `experiment:schedule` | 创建 `RUN`；按流程 steps 建 `StepRecord`（首步 RUNNING）；**严格选设备**：仅 `AVAILABLE && ONLINE && !dispatchBlocked` 且未被他人占用的同类型设备，条件 `updateMany`（count=1）确认占用；**无满足者不派发**（`DispatchTask=PENDING` + `waitReasonCode=NO_AVAILABLE_DEVICE`/等待原因，绝不绑占用/失联/维护设备）；为实际占用的设备/工位/共享区建 `ResourceReservation`（ACTIVE）；队列→SCHEDULED；审计 |
| `COMPLETE` | RUNNING→COMPLETED | `experiment:schedule` | 未完成步骤→COMPLETED；**强制完成清单**写入审计 `details.forcedCompletedSteps` 与报告；**真实本地报告**（`STORAGE_DIR/reports/report-<runNo>.md`，UTF-8、真实 sha256/字节数、`file://` URI、`status=AVAILABLE`、`requiredForArchive=true`、AssetLink REPORT）；归档状态/完整率基于真实资产；释放设备/工位/共享区/预约；**终态队列收口**（`closeQueueEntries→CANCELLED`，`details.closedQueueEntries`）；审计 |
| `INTERRUPT` | RUNNING→INTERRUPTED | `experiment:field` | 当前步骤→WAITING_CONFIRM；创建 `InterruptionRecord`（`INT-…`，PENDING_VERIFY，按备注推断 type）；占用设备置 `dispatchBlocked=true`（LOST→`LOST`，正常→`INTERRUPTED`）；站/区→HELD；预约 ACTIVE/RESERVED→HELD；派发标记待核实；**告警去重**（同 `dedupeKey` OPEN/IN_PROGRESS → 累加 `occurrenceCount`/`lastOccurredAt` 不新建；否则新建 `实验 <code> 中断待核对`，LINK_LOST/SAFETY→CRITICAL，否则 WARNING）；审计 |
| `RESUME` | INTERRUPTED→RUNNING | `experiment:field` | open 中断→RESOLVED（`resumeDecision=CONTINUE`）；关联告警**自动 RESOLVED**（`resolvedByName=系统自动` + 系统原因，不覆盖已关闭记录）；解除占用设备的中断阻断（LOST 保持阻断）；HELD→OCCUPIED；预约 HELD→ACTIVE；**先把该 run 旧活跃派发置 STOPPED（`stopConfirm=CONFIRMED`）**，再对未完成步骤新建 `DispatchTask`（`attemptNo+1`、新 `dispatchKey`、`previousDispatchKey` 指向旧键；优先复用本申请已占用设备，否则从可用池申请，无则 PENDING + 等待原因）；审计（含 `previousDispatchKey`/`stoppedDispatchTasks`/`unblockedDevices`） |
| `FAIL` | INTERRUPTED→FAILED | `experiment:field` | 首个未完成步骤→FAILED、其余→CANCELLED；派发→STOPPED；中断→RESOLVED（`resumeDecision=END`）；告警自动 RESOLVED（系统原因）；释放设备/工位/共享区/预约；**终态队列收口**（`closeQueueEntries→CANCELLED`，`details.closedQueueEntries`）；`archiveStatus=INCOMPLETE`；审计 |
| `REQUEST_CANCEL` | PENDING/SCHEDULED/RUNNING/INTERRUPTED→CANCELLING | `experiment:cancel` | 仅申请人/OPERATOR；`cancelType=REQUESTED`；队列→CANCELLED；当前 RUNNING 步骤→WAITING_CONFIRM（待确认）；run→CANCELLING；创建/复用 `CANCEL_PENDING` 中断（OPEN）；进行中派发标记停止请求（未 STOPPED，待现场确认）+ 新建 `STOP` 任务（有设备 DISPATCHED、无设备 PENDING）；**保留占用**（设备仍 OCCUPIED、预约→HELD）；告警去重/新建「取消处理中」；审计 |
| `CONFIRM_CANCEL` | CANCELLING→CANCELLED | `experiment:confirm_cancel` | 进行中派发/STOP→STOPPED（`stopConfirm=CONFIRMED`）；未完成步骤→CANCELLED；中断→CLOSED；告警自动 RESOLVED（系统原因）；run→CANCELLED；释放设备/工位/共享区/预约；审计（含释放清单） |
| `REJECT` | PENDING→CANCELLED | `experiment:schedule` | `cancelType=REJECTED`；队列→CANCELLED；审计 `experiment.reject`（含 `REJECTED`） |

- **禁止 `RUNNING→FAILED` 直连**：`EXPERIMENT_ACTIONS.FAIL.from = ['INTERRUPTED']`；`RUNNING` 下 `FAIL` → 409。
- **并发（CR-01）**：动作事务开始处 `SELECT id FROM experiment_application WHERE id=$1 FOR UPDATE` 行锁；锁内复核对象级授权与状态；所有更新（申请/运行/步骤/派发/中断/告警/资源/预约/队列/资料/审计）在同一事务；P2034/P2028/40P01/P2002 有限重试，耗尽映射 409。算法审批对 `algorithm_version` 行加锁；告警处理对 `alert_record` 行加锁；设备 PATCH 对 `device` 行加锁。
- 动作校验顺序：动作不存在/参数非法 → 400；无权限/对象级授权不足 → 403；状态不允许 → 409（`message` 含当前状态与允许动作，`details.allowedActions` 为当前用户可用动作）。
- `allowedActions` 一律由 shared `allowedExperimentActions(status, 当前用户权限)` 计算；`safetyNotice` 恒为 shared `SAFETY_BOUNDARY_NOTICE`。
- 审计写入失败随事务回滚（不静默）；`AuditLog` 只追加。

## 告警语义（CR-10，D5 ALT-01..03 收窄）

- 手动 PATCH 严格三步：`OPEN → IN_PROGRESS → RESOLVED → CLOSED`；同态 200 幂等（不改时间戳、不写审计）；跳级/回退/重开 → 409。
- **ALT-03 关闭前置（D8 V0.2 收尾）**：`RESOLVED→CLOSED` 前校验关联中断——若 `AlertRecord.interruptionId` 存在且该中断状态不在 `RESOLVED/CLOSED`（即 `OPEN/IN_PROGRESS/PENDING_VERIFY`）→ **409 CONFLICT**（提示「关联中断 <code> 尚未核实处理（当前状态：待核实），不能关闭告警；请先完成现场核实…」，`details.{interruptionCode,interruptionStatus,requiredInterruptionStatuses}`）；失败尝试不落库、不写审计。无关联中断的告警可正常关闭；`RESUME/FAIL/CONFIRM_CANCEL` 使中断 RESOLVED/CLOSED 后即可关闭（系统自动解决路径不受此限）。
- `note`：进入 IN_PROGRESS 时仅入审计；IN_PROGRESS→RESOLVED 写入/保留 `resolutionNote` + `resolvedAt/resolvedById/resolvedByName`；RESOLVED→CLOSED 写入 `closedAt/closedById/closedByName/closeNote`，**不覆盖** `resolved*`/`resolutionNote`；未提供 note 时写默认文案（「由 X 标记已解决 / 复核关闭」）。
- 系统自动解决：`RESUME/FAIL/CONFIRM_CANCEL` 将本申请仍为 `OPEN/IN_PROGRESS` 的告警置 `RESOLVED`，`resolvedById=null`、`resolvedByName=系统自动`、`resolutionNote=系统自动解决：…（含操作人与原因）`；已 `RESOLVED/CLOSED` 的不动。
- 去重：`dedupeKey`（如 `EXPERIMENT:<code>:INTERRUPTED`、`EXPERIMENT:<code>:CANCEL_PENDING`）在事务内查找同 key 且 OPEN/IN_PROGRESS 的告警 → `occurrenceCount+1`、`lastOccurredAt=now`，不新建；原始 level/title/message 不覆盖；解决/关闭后再次触发则新建。

## 数据模型（Prisma 7）

- schema：`prisma/schema.prisma`；配置：`prisma7.config.ts`；迁移：`prisma/migrations/20261222034756_init/migration.sql`（初始 40 表）+ **`prisma/migrations/20261222130133_hardening/migration.sql`**（加固：`alert_record` 增 `resolvedByName/lastOccurredAt/closedAt/closedById/closedByName/closeNote`；`dispatch_task` 增 `previousDispatchKey/waitReasonCode/waitReasonDetail`、`dispatchKey` 唯一；`alert_record(dedupeKey,status)` 索引；`migrate diff` 无漂移）。
- **39 个共享实体 + 1 张支撑表 `role_permission`**（共 40 张表）：`app_user`、`app_role`、`permission`、`role_permission`、`project`、`project_member`、`lab_area`、`map_layout_version`、`device`、`device_capability`、`station`、`shared_region`、`maintenance_record`、`experiment_template`、`flow_version`、`experiment_application`、`experiment_run`、`step_record`、`field_event`、`interruption_record`、`resource_reservation`、`queue_entry`、`dispatch_task`、`baseline_record`、`scenario`、`sample`、`evaluation_rule`、`virtual_batch`、`virtual_run`、`algorithm_version`、`experiment_asset`、`asset_link`、`export_record`、`retention_record`、`audit_log`、`alert_record`、`notification`、`backup_record`、`upgrade_record`、`decommission_record`。
- 表名统一 `@@map("snake_case")`；列名 Prisma 默认 camelCase；状态列 `String` + 索引（值来自 shared 常量，不用 PG enum）；时间 `DateTime @db.Timestamptz(3)`。
- 编号：`EXP/RUN/INT/ALT/DSP/AST/MNT/ALG/RSV-YYYYMMDD-NNNN`（Asia/Shanghai 日期键；按当日已有编号取下一个未占用序号；P2002 自动重试）；设备 `DEV-{区字母}-{NN}`；模板/流程/样件/场景/规则/算法种子用短码。
- 种子：`prisma/seed.ts`（幂等；`SEED_RESET=true` 清库 + 清 `STORAGE_DIR/reports` 后重建；报告在 seed 时真实生成）。

## 真实归档（CR-11）

- `COMPLETE` 在 `STORAGE_DIR/reports/report-<runNo>.md` 写入 UTF-8 Markdown 报告，内容含：实验/项目/实验区/模板流程版本/算法版本/样件/申请人、运行与起止时间、全部步骤（状态/时间/结果/强制完成标记）、中断与现场事件、资料清单（含缺失标识）、参数与结果快照、结论、安全边界提示、强制完成清单。
- 真实计算 `sha256` 与字节数；`ExperimentAsset`：`assetType=RESULT`、`fileName=report-<runNo>.md`、`storageUri=file://<绝对路径>`、`status=AVAILABLE`、`requiredForArchive=true`、`captureAt`、`sourceSystem=PLATFORM`，并建 `AssetLink(targetType=EXPERIMENT_RUN, linkRole=REPORT)`。
- `archiveStatus/dataCompleteness` 基于真实必需资料：`requiredForArchive=true` 中 `MISSING` 计入缺失；完整率 = 可用/必需（两位小数）；有缺失 → `INCOMPLETE`。种子 `RUN-20261220-0001`（FAILED）为 3 项必需资料缺失 1 项 → 66.67% / INCOMPLETE。
- 强制完成：`COMPLETE` 时仍非 `COMPLETED` 的步骤全部记入 `forcedCompletedSteps`（`order/code/name/previousStatus`），写入审计摘要与 `details`、运行 `resultSummary`、报告正文（不静默）。
- 种子 COMPLETED/FAILED 的 4 个运行均生成真实报告文件（`report-RUN-20261218-0001.md` 等）；图像/日志过程资料仍为演示占位（`s3://lab-assets/...`/失败运行 MISSING），已在报告与 README 标明。`.gitignore`/`.dockerignore` 的 `apps/api/storage` 由 Lead/根配置同步（本目录 `storage/.gitignore` 已兜底忽略生成物）。
- **CR-25 报告定位与宿主/容器可移植**：测试与 `verify-api.mjs` 统一按 `STORAGE_DIR/reports/<fileName>` 解析报告文件（宿主 `apps/api/storage`；容器 `/app/apps/api/storage`），**不依赖 DB `storageUri` 的绝对路径**（其仅信息字段；容器 seed 后为 `file:///app/...`，宿主不可直接打开）。宿主运行测试前若 DB 由容器 seed，先同步报告：`docker cp lab-api:/app/apps/api/storage/reports/. apps/api/storage/reports/`（或 `docker compose cp api:/app/apps/api/storage/reports/. apps/api/storage/reports/`）；宿主 `SEED_RESET` 则自动在宿主生成。`verify-api.mjs` 结束（含失败/异常）自动清理「验证用-*」数据与本次报告（`--keep` 保留）；`smoke.mjs --mutate` 生成的报告不在 cleanup 范围，需手动删除或随后 `SEED_RESET`（宿主运行 smoke 时新报告写入宿主 `apps/api/storage/reports/`）。

## 测试

- `tests/unit/domain.test.ts`（39）：状态机（含禁止 RUNNING→FAILED、REJECT/取消流、新矩阵 `allowedExperimentActions`）、RBAC 新矩阵边界、`permissionsOfUser`（DB 权威/默认拒绝/过滤/排序）、算法适用范围（含 CR-23 词边界/否定语义）、告警严格迁移、中断类型推断、编号/时长、`parseFlowSteps`、虚拟批次统计、错误与 Prisma 错误映射、`isRetryableTxError`、环境安全（`validateJwtSecret`/`parseTrustProxyValue`）、报告渲染（`renderRunReport`）。
- `tests/integration/api.test.ts`（40）：`buildApp` + `app.inject` + 真实 DB；健康/OpenAPI、Cookie/Bearer/登出/401、**新矩阵 403 + 允许路径**、只读契约（仪表盘收敛/选项/模板/设备/孪生/种子实验真实报告/虚拟批次/用户/审计稳定排序）、设备新增+维护+占用保护、实验生命周期 A/B/C（创建校验、排期→开工无设备 PENDING→中断→告警严格状态机（含 **ALT-03 关闭 409**）→恢复新派发→关闭→异常结束；取消流；驳回；COMPLETE 真实报告+强制完成审计 + **FAIL/COMPLETE 终态队列收口 CANCELLED**）、算法提交/审批/驳回、登录限流、审计/错误信封/415/稳定排序。报告文件按 `STORAGE_DIR/reports/<fileName>` 解析（CR-25）。
- `tests/integration/hardening.test.ts`（19）：**CR-01 并发**（双 INTERRUPT、双 SCHEDULE/START、RESUME∥FAIL 两轮、双 REQUEST_CANCEL、APPROVE∥REJECT）、**CR-02/03/04**（派发/占用保护/无设备 PENDING/设备阻断与解除/RESUME 复用设备+previousDispatchKey/预约 HELD↔ACTIVE/RELEASED/释放不误伤种子资源/COMPLETE·FAIL 释放并收口队列）、**CR-05 IDOR 与 FIELD 区范围**、**CR-10 去重累计**、**CR-10/ALT-03**（种子 ALT-20261222-0002 关联 PENDING_VERIFY 中断：RESOLVED→CLOSED 409；种子 ALT-20261220-0001 关联 RESOLVED 中断：可关闭且不覆盖解决信息；无关联中断可正常关闭；用例后恢复种子告警与审计）、**CR-14 登录路径角色状态**（角色 INACTIVE → 登录/既有会话均 401，恢复后正常）、**CR-11 种子 FAILED/COMPLETED 报告真实校验**（按 STORAGE_DIR 定位）、**CR-18/CR-27 CSRF**（`CORS_ORIGIN` 各项放行、恶意 Origin 403）。
- `vitest.config.ts`：`fileParallelism: false`（共用 DB/存储目录，文件串行；集成用例仅创建并清理自己的 `自动化测试-` / `加固测试-` 记录；ALT-03 用例临时操作种子告警后在 `finally` 与 `afterAll` 按快照恢复并清理新增审计；CR-14 用例临时置 MANAGER 角色 INACTIVE 后恢复）。
- 运行：`pnpm --filter @lab/api test`（需先 `db:deploy` + `db:seed`；无 DB 时集成自动 skip、单元仍通过）。**宿主与容器内均可跑**（报告按 `STORAGE_DIR` 定位；宿主需先同步容器卷 4 份种子报告，或宿主自行 seed）。D8 V0.2 收尾实测：**宿主 98/98**（39 unit + 40 api + 19 hardening）；容器内同构（Lead 重建镜像后复验）。
- 冒烟（lead `scripts/smoke.mjs`，对新代码宿主 API 4100）：只读 **21/21**；`--mutate` **34/34**（新矩阵下实验人员创建→运营排期/开工/完成→现场中断/恢复；研发提交→运营审批；运营处理告警）；冒烟后产生的报告/数据已随最终 `SEED_RESET` 清理。
- `scripts/verify-api.mjs`：**84/84** 通过（新增 ALT-03 关闭前置 409/满足后可关闭、FAIL 自动解决告警、资源释放后再派发、CR-27 多 Origin；其余同前：新矩阵/403/CSRF/严格派发/告警严格状态机+去重+关闭留痕/IDOR/FIELD 区范围/算法审批/真实报告文件/415/稳定排序）；脚本**结束自动清理**「验证用-*」与本次报告（`cleanup-verify-artifacts.ts`；种子 4 份报告保留；`--keep` 可保留）；最终库：52 审计、24 资料含 4 真实报告、12 申请、10 设备、6 告警、8 运行、31 预约、12 队列（WAITING 2 / SCHEDULED 4 / CANCELLED 6）。
- 并发用例结果：双 INTERRUPT/双 SCHEDULE/双 START/双 REQUEST_CANCEL/APPROVE∥REJECT 均恰一个 200、另一个 409；RESUME∥FAIL 两轮均恰一个成功（失败方 409），最终状态与中断/告警/派发/设备/预约/审计一致、无 500/死锁。

## Docker

- `apps/api/Dockerfile`（Lead 维护）：多阶段（`node:24-alpine` + pnpm 11.25.0；builder 构建；runner 以 `node` 用户运行，移除镜像内 `.env*`）；`CMD` = `db:deploy && db:seed && start`；`EXPOSE 4000`；HEALTHCHECK `/health`。**本次未实际构建镜像**（由 Lead 统一验证）。
- 运行时由 compose 注入真实 `DATABASE_URL`/`JWT_SECRET`/`CORS_ORIGIN`/`COOKIE_SECURE`/`TRUST_PROXY`/`ENABLE_DOCS`/`SEED_ON_START`；`STORAGE_DIR` 缺省 `./storage` → 容器内 `/app/apps/api/storage`（`/app` 归属 node，可写）。**需 Lead 同步**：compose 为 `api` 增加 `STORAGE_DIR`（可选）与持久化卷（如 `api-storage:/app/apps/api/storage`）；`.dockerignore` 增加 `apps/api/storage`；根 `.gitignore` 增加 `apps/api/storage`（本目录 `storage/.gitignore` 已兜底）。
- **宿主/容器报告同步（CR-25）**：容器 seed（`SEED_RESET`）会把 4 份种子报告写入容器卷 `/app/apps/api/storage/reports/`，DB `storageUri` 记为 `file:///app/...`（仅信息字段）。宿主跑测试/verify 前同步到宿主：`docker cp lab-api:/app/apps/api/storage/reports/. apps/api/storage/reports/`（或 `docker compose cp api:/app/apps/api/storage/reports/. apps/api/storage/reports/`）；本仓库当前已同步（宿主 `apps/api/storage/reports/` 4 份，目录已 gitignore）。宿主自行 `SEED_RESET=true pnpm --filter @lab/api db:seed` 会在宿主重新生成报告（DB `storageUri` 变为宿主路径），二者对测试/verify 等价（均按 `STORAGE_DIR` 定位）。verify 运行需与“运行 API 的 STORAGE_DIR”一致：容器内 API（旧/新镜像）跑 verify 时报告在容器卷，建议用宿主 API 跑 verify（如 `API_PORT=4100 pnpm --filter @lab/api start` + `API_URL=http://127.0.0.1:4100 node apps/api/scripts/verify-api.mjs`），或先同步容器报告。
- 生产 compose 建议：`ENABLE_DOCS=false`、`TRUST_PROXY=false`、`COOKIE_SECURE=true`（HTTPS 时）、`SEED_ON_START=false`、强随机 `JWT_SECRET`。

## D8 加固对照（CR 状态）

| CR | 状态 | 落点 |
|---|---|---|
| CR-01 并发/行锁/错误映射 | ✅ 已修 | `experiments.ts` 动作事务 `FOR UPDATE` + 重试；`algorithm-versions.ts` 审核行锁；`alerts.ts` 行锁；`tx.ts`；`errors.ts`（P2034/P2028/40P01→409 retryable）；并发集成用例 |
| CR-02 pickDevice/占用/设备 PATCH | ✅ 已修 | `experiments.ts` `acquireAvailableDevice` 严格过滤 + 条件占用 + 无设备 PENDING+等待原因；`devices.ts` 活跃占用保护、禁止置 OCCUPIED、FIELD 区范围；`hardening.test.ts` |
| CR-03 RESUME 派发 | ✅ 已修 | 旧活跃派发→STOPPED；新派发 attemptNo+1 / 新 dispatchKey / `previousDispatchKey`；`dispatchKey` 唯一；schema+migration；测试 |
| CR-04 预约/队列/释放/种子 | ✅ 已修（V0.2 收尾） | START 建预约；SCHEDULE/START/REQUEST_CANCEL/CONFIRM_CANCEL/REJECT **及 FAIL/COMPLETE** 均收口 QueueEntry（终态无 SCHEDULED/WAITING；`details.closedQueueEntries`）；`freeResources` 只释放本申请资源、LOST 保持阻断；种子队列/预约/设备/工位/共享区自洽；测试（含 FAIL/COMPLETE 后队列 CANCELLED 断言） |
| CR-05 对象级授权/仪表盘 | ✅ 已修（读范围细化接受为 P2） | `access.ts`；EXPERIMENTER 仅本人；REQUEST_CANCEL 仅申请人/OPERATOR；FIELD 区范围；设备写范围；`dashboard.ts` 按权限收敛；IDOR/仪表盘测试；R2/R4/R5/R6 项目内可读全部申请/设备（无写越权）→ D7 明示为 P2 data_scope 细化 |
| CR-06/14 权限 DB 权威/角色状态 | ✅ 已修（V0.2 收尾） | `dto.ts` `permissionsOfUser` 仅 DB、默认拒绝；`lib/auth.ts` 请求路径 + **`routes/auth.ts` 登录路径**均校验 `role.status==='ACTIVE'`（登录 401 统一文案、不写 Cookie）；种子从新矩阵写入；单测/集成（含临时 INACTIVE → 401 → 恢复） |
| CR-10 告警留痕/去重/严格状态机 | ✅ 已修（V0.2 收尾 ALT-03） | `alerts.ts` 路由 + `lib/alerts.ts`；schema+migration；严格迁移、`note`→`resolutionNote/closeNote`、CLOSED 不覆盖解决信息、系统自动解决、dedupe 累计；**ALT-03 关闭前置**：关联中断非 RESOLVED/CLOSED → 409（`details.{interruptionCode,interruptionStatus,requiredInterruptionStatuses}`），不落库不写审计；种子/运行时/无关联中断测试；`×N` 在 P1 无触达路径（单测/数据结构覆盖，P2 现场事件接入后可演示） |
| CR-11 真实归档 | ✅ 已修 | `lib/report.ts`；COMPLETE 写真实文件/sha256/字节数/file:// URI、强制完成审计；种子 4 份真实报告；测试 |
| CR-16 P2034/415 等映射 | ✅ 已修 | `errors.ts`（P2034/P2028/40P01→409 retryable；P100x→503；415 保留；413）；`tx.ts`；测试 |
| CR-18 CSRF 纵深 | ✅ 已修（Lead 补充） | `app.ts` 全局 preHandler Origin 白名单（写请求；登录同规则；Bearer/无 Origin 放行）；`CORS_ORIGIN` 各项（localhost/127.0.0.1:3000）放行、恶意来源 403；`hardening.test.ts` |
| CR-25 报告路径可移植/验证清理 | ✅ 已修（V0.2） | 测试/verify 统一 `STORAGE_DIR/reports/<fileName>`（不依赖绝对 `storageUri`）；`verify-api.mjs` 结束自动清理「验证用-*」+ 本次报告（`--keep` 可保留；种子 4 份保留）；宿主/容器均可跑（同步容器报告或宿主 seed）；宿主实测 98/98 + verify 84/84；README 记录同步命令 |
| CR-27 CORS 默认多来源 | ✅ 已修（Lead 改 `.env`/compose） | 默认 `CORS_ORIGIN=http://localhost:3000,http://127.0.0.1:3000`；CSRF 白名单与测试循环覆盖两项 |
| CR-24 稳定排序 | ✅ 已修 | 各列表/详情审计统一 `createdAt desc, id desc`（设备/区域/模板等按业务码 asc + id asc）；测试 |
| CR-07/08 环境安全 | ✅ 已修 | `env.ts`：生产 JWT 强度/占位拒绝、COOKIE_SECURE/ENABLE_DOCS 默认、TRUST_PROXY、STORAGE_DIR、CORS 生产禁 `*`；`app.ts` trustProxy/ENABLE_DOCS；seed 生产不打印口令；单测 |
| CR-23（部分） | ◐ 部分 | 已修 `scope.ts` 英文词边界/否定语义；仍保留：REJECT/FAIL/INTERRUPT 原因后端非必填（前端已必填）、无幂等键、限流为单机内存、无真实设备接入；`×N` 联动在 P1 无触达路径（D7 改为单测/数据结构覆盖，P2 现场事件接入后可演示）。 |

## 与 shared 契约 / 文档的说明、一期未实现项（P2）

- **无 shared 偏差**：DTO 字段名/类型、`API_ROUTES`、`API_ERROR_CODES`、状态机、`ROLE_PERMISSIONS`、`SAFETY_BOUNDARY_NOTICE` 均直接引用 `@lab/shared`；未修改 shared/根配置（shared 由 Lead 更新；本目录仅消费）。
- 主要语义决策：
  - 创建实验的**业务校验失败**（模板/流程/算法/样件/实验区不满足）返回 400 `VALIDATION_ERROR`（`details` 为 `[{path, message}]`）；按 id 查找资源失败返回 404；动作接口不存在资源 404。
  - 参数 ID：`idParamSchema` 允许非 UUID 字符串；格式非 UUID 且不存在 → 404（非 400）。
  - `AuditLog.actorRole` 存中文角色名；`actorId` 关联用户。
  - 虚拟批次 `failedRuns = FAILED + CANCELLED`；`successRate = round(succeeded/total*1000)/10`。
  - 算法驳回（REJECT）置 `RETIRED`，`approvedBy/approvedAt` 保持空；审核意见写 `reviewComment`、追加 `description` 的 `【审核驳回】` 段并写审计。
  - 种子 `BaselineRecord` 按 `B-01~B-04` 拆为 4 条单指标记录。
  - 种子额外 `BATCH-20261222-0002`（QUEUED，0 runs）覆盖 total=0 → successRate=null。
  - 种子 `CAM-01` 为 `AVAILABLE` 以保证设备四态齐全；种子无可用移动机器人（AMR-01 占用 / AMR-02 失联 / AMR-03 占用 / AMR-04 停用），因此新申请 START 在 A/B 区均**无可用设备 → 派发 PENDING + 等待原因**（符合 CR-02）；需管理员/现场先登记可用设备才会自动派发（集成测试即如此验证）。
  - 种子 `RUN-20261222-0002`（A 区 RUNNING，当前步骤 2 交接确认 RUNNING）与 `RUN-20261222-0003`（B 区 RUNNING，当前步骤 2 抓取 RUNNING）分别占用 A/B 资源；`EXP-20261222-0002` 对应 A 区运行（AMR-01/ARM-01/ST-A1/SR-A1），`EXP-20261222-0003` 对应 B 区运行（AMR-03/ARM-03/ST-B1/SR-B1）。
  - 种子 `EXP-20261222-0004`（B 区 SCHEDULED）保留 RESERVED 预约（与 B 区当前运行占用并存：预约为未来窗口计划，非当前占用）；`EXP-20261222-0005`（CANCELLING）保留 CAM-02/ST-A3/SR-A2 占用与 HELD 预约，待 CONFIRM_CANCEL 释放。
  - `Role` 6 角色对应 shared `ROLE_CODES`；单角色 `User.roleId`；`ProjectMember.labAreaIds` 作为数据范围。
- 一期未实现（P2）：虚拟批次创建/取消/重跑、模板/流程版本创建/发布、通知列表/已读、导出/留存/备份/升级/停用管理接口、维护记录列表、用户管理、预约/队列管理接口、异步 outbox/WebSocket/真实设备接入、刷新令牌/SSO、幂等键、分布式限流、对象存储真实上传（图像/日志仍为演示占位）、部分唯一索引（单活跃派发/去重由行锁+应用逻辑保证）、REJECT/FAIL/INTERRUPT 原因后端强制必填（当前默认文案兜底）。
- 与 D7/根 README 需 Lead 同步的表述（D8 V0.2 后）：
  - 新权限矩阵与「ADMIN 只读+运维、OPERATOR 无设备写/确认取消、FIELD 仅 A 区」；R1 仅本人；**R2/R4/R5/R6 项目内可读全部申请/设备（P2 data_scope 细化）**；
  - 告警严格三步、关闭留痕/去重、**ALT-03 关闭前置（关联中断未核实 → 409）**；`×N` 在 P1 无触达路径（单测/数据结构覆盖，P2 现场事件接入后可演示）；
  - 真实报告归档（`STORAGE_DIR`、file://、强制完成审计）、**CR-25 报告按 `STORAGE_DIR` 定位 + verify 自动清理（D7「自动清理」现已成立；84 项断言；`--keep` 保留）；宿主/容器同步命令与 smoke `--mutate` 新报告需额外删除/重置**；
  - **FAIL/COMPLETE 终态队列收口 CANCELLED**（CR-04 完全关闭；种子终态仍 CANCELLED）；
  - **CR-14 登录路径角色状态校验**；**CR-27 CORS 默认 `http://localhost:3000,http://127.0.0.1:3000`**；
  - 新迁移 `20261222130133_hardening`；种子计数（审计 52 不变、24 资料含 4 真实报告、队列 12 条分布 WAITING 2/SCHEDULED 4/CANCELLED 6、预约 31 条分布、设备四态 1/7/1/1、6 告警状态）；`verify-api.mjs` **84 项断言**、`pnpm test` **98 用例**；根 README 第 53-54 行脚本说明；D7 中「表名/状态覆盖/HELD 联动/登录 data.token」等表述；`.gitignore`/`.dockerignore` 增加 `apps/api/storage`；compose 的 `STORAGE_DIR`/卷与生产变量建议；D8 评审报告 CR 状态以本表为准（剩余重要 0：CR-04/CR-25/CR-14/CR-10 ALT-03 均已收尾；CR-05 读范围接受 P2）。
