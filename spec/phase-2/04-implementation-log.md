# Phase 2 Implementation Log

| 项目 | 内容 |
|---|---|
| Document ID | `SPEC-P2-IMPL-LOG` |
| Date | 2026-12-22 |
| Status | **进行中** — 仅记录已落地、可复跑的实现证据；`03-tasks.md` 的 `[ ]` 在完整验收证据齐备前不改为 `[x]` |
| 依据 | [01-requirements.md](./01-requirements.md)、[02-architecture.md](./02-architecture.md)、[03-tasks.md](./03-tasks.md) |

## 1. M2.0 Kickoff 与基线（已完成）

- 工作区基线：`git status` 干净；Phase 1 `pnpm typecheck` 通过；`pnpm --filter @lab/api test` **98/98** 通过；本地 `lab-db/lab-api/lab-web` healthy。
- 本轮只按授权改代码/迁移/测试/规格；未提交生产库操作，未 `push`。
- P0 B01–B17 未关闭：按 01 §3 默认假设实施（例如 B01 默认 `IF01_MODE=simulator`、B08 目标矩阵按默认、B14 单项目/项目成员范围按当前种子）。**没有宣称真实现场、QM、合同 P2 验收。**

## 2. 已落地增量（按提交）

| 提交 | 内容 | 验证证据 |
|---|---|---|
| `1c0fe95` | **T2-13 第一批**：迁移 `20261222191500_phase2_expand`；12 张支撑表、40→52 表、扩展字段、CHECK、7 个部分/空值安全唯一索引、含 `HELD` 的 GiST 排他约束；shared 契约 31 权限/8 角色/80 授权，seed 新增 R7 `DELIVERY_LEAD`、R8 `IMPLEMENTER` 及演示账号 | `tests/integration/phase2-foundation.test.ts`（5 项：矩阵/表/约束/HELD 排他/WAITING 唯一与 CHECK）；API 103 项通过 |
| `fbefc16` | 架构回写：活动派发唯一索引限定 `action='DISPATCH'`（`STOP` 任务不计入）；Prisma `migrate diff` 空 | 文档 diff |
| `8d70be2` | **T2-30 v1**：`data-scope.ts`（ALL/PROJECT/LAB_AREA/OWN/NONE、多角色并集、工单白名单）；认证上下文每请求求有效权限（主角色 + `user_role` + 活动工单）并解析 `project_member` 有效期；申请列表/详情/动作与 Dashboard 统一 scope | `tests/unit/data-scope.test.ts`（7）+ `tests/integration/phase2-scope.test.ts`（4）；API 114 项通过 |
| `814b765` | **T2-15/16/17 第一批**：`services/scheduler.ts`（实验区 advisory lock、优先级→plannedStartAt→enqueuedAt→id、严格设备选择、RESERVED 预约、等待原因、重复 tick 幂等）；`/scheduling/queue`、`POST /scheduling/tick`、优先级 PATCH、改期（释放历史→PENDING→WAITING）；`apps/worker` 周期 tick（默认 5s） | `tests/integration/phase2-scheduler.test.ts`（3）；`pnpm typecheck` 含 worker 通过；API 117 项通过 |
| `5295686` | **T2-15/16 修正**：`START` 优先承接排期阶段 `RESERVED` 设备预约并转 `ACTIVE`（不新建重叠预约）；无法承接的 RESERVED 释放 | `tests/integration/phase2-scheduler.test.ts` 新增用例（4/4）；API 118 项通过 |
| `9bd6ff9` | **T2-16 维护**：`/maintenance-records` 列表/创建/start/complete/cancel；FIELD 辖区校验、设备 `MAINTENANCE`/`dispatchBlocked` 联动、恢复确认、审计；START 排除活动维护设备并优先使用 RESERVED | `tests/integration/phase2-maintenance.test.ts`（2）；API 120 项通过 |
| `9700dd2` | **T2-38 起步**：`.github/workflows/ci.yml`（独立 PostgreSQL 16 service → migrate deploy → seed → typecheck → lint → API test）；`04-implementation-log.md` 与 docs 索引 | workflow 文件；本地未跑 GitHub runner |
| `a1ece64` | **T2-17 前端**：`/scheduling` 页面（队列/优先级/等待原因/预约卡片，优先级调整、改期、立即调度、15s 轮询、权限收敛）；scheduling API client；导航/面包屑 | `pnpm --filter @lab/web typecheck`、`pnpm --filter @lab/web build`（路由表含 `/scheduling`）通过；API 120 项通过 |
| `9565435` | **T2-30 扩面**：设备列表/详情、告警列表、孪生地图、Dashboard 设备/告警/虚拟/模板统计统一 data_scope；R1 设备/孪生作为参考数据保留可读；FIELD 跨区设备详情/孪生 403 | `phase2-scope.test.ts` 增至 6 项；更新 field Dashboard 断言；API 122 项通过 |
| `082ee63` | **T2-15 并发证据**：双 tick 同区/同申请并发 → 恰一次 SCHEDULED、仅一条 RESERVED；下一申请无资源只写等待原因不占位 | `tests/integration/phase2-scheduler-concurrency.test.ts`（1）；API 123 项通过 |
| `fc6ff45` | **T2-15/16 收口**：导出纯 `compareSchedulerCandidates` 排序口径并单测；无候选设备时区分 `DEVICE_MAINTENANCE`（带维护编号）与 `NO_AVAILABLE_DEVICE`；集成测试覆盖“维护阻断→完成恢复→tick 自动重排” | `tests/unit/scheduler-order.test.ts`（4）+ 扩展 `phase2-scheduler.test.ts`；API 127 项通过 |
| `e8beda5` | **T2-30 动态授权证据**：临时 IMPLEMENTER 用户初始仅 `ticket:request`；新增 `user_role(MANAGER)` 下一次请求即生效、撤销即失效；活动工单仅合并白名单业务权限（`user:manage` 被忽略）并授予项目范围；过期下一次请求即 403 | `tests/integration/phase2-authz-dynamic.test.ts`（3）；API 130 项通过 |
| `84512c7` | **T2-13/T2-15 空库验证**：`verify-empty-migrate.mjs` 新建临时数据库 → migrate deploy（init + hardening + phase2_expand）→ seed → 断言 52 表/8 角色/31 权限/80 授权/8 用户 → DROP DATABASE；CI 增加该步骤 | `pnpm --filter @lab/api verify:empty-migrate` PASS（临时 STORAGE_DIR，不触碰公共库与报告目录） |
| `21d4c78` | **T2-16 Outbox replan**：`enqueueOutbox` / `processSchedulingOutbox`（PENDING→PROCESSING→PUBLISHED 条件认领、dedupeKey、失败重试/DEAD_LETTER）；改期与维护完成同事务写 `scheduling.replan`；worker 每 tick 后消费；集成测试验证维护完成→Outbox→自动重排，改期→Outbox→PUBLISHED | API 130 项通过；`phase2-scheduler.test.ts` 断言事件状态与重排 |
| `b6ca654` | **规格回写**：D5 追加 §14 Phase 2 实施回写（权限/数据模型/调度与维护 API/Outbox/Worker/校验与未实现清单）；`03-tasks.md` 增加进展快照（任务仍保持 `[ ]`） | 文档 diff |
| `cef8b60` | **T2-16 slot 维度排他**：共享区同时段不同 `capacitySlot` 可并存，同 slot 重叠被 GiST 23P01 拒绝（事务回滚） | `phase2-foundation.test.ts` 6 项；API 131 项通过 |
| `15c5715` | **T2-20 起步（2B）**：`services/if01/simulator.ts` 确定性内存模拟器（Port 语义）：M04 派发 + dispatchKey 幂等、M05 受理/拒绝、M06 步骤反馈、M09 停止回执/UNCONFIRMED 故障注入、M01/M02/M12 入站事件；**模拟器仅内存态，未接业务表/IF-01 真实协议** | `tests/unit/if01-simulator.test.ts`（7）；API 138 项通过 |
| `0e2ba3e` | **T2-18 起步**：`ingestIf01Event` 将 M01/M02/M12 入站事件幂等写 `FieldEvent`（eventId 去重、payloadHash），并事务内投影 Device `lastSeenAt/lastHeartbeatAt/connectivity` 与 `FieldLink` UP/DOWN；心跳恢复不自动清 `dispatchBlocked`（须 R4）；M05/M06/M09 暂返回 UNSUPPORTED | `phase2-field-ingestion.test.ts`（4）；API 142 项通过 |
| `3847783` | **T2-18 入站 HTTP**：`POST /internal/if01/inbound`（不在 `/api/v1`、不走 Cookie/JWT）；`X-IF01-Token` 常量时间比对 `IF01_INBOUND_TOKEN`（未配置 503、无/错令牌 401）；`events[]` 批量 → `ingestIf01Event`；`.env.example` 增 token 说明 | 集成测试 5 项（含 401/400/200 与事件落库）；API 143 项通过 |
| `059142f` | **T2-19 起步**：`runLinkSweeper`（默认 15s 平台时钟；定向 deviceIds）→ 超时设备 connectivity=LOST、dispatchBlocked=true/blockReason=LOST、FieldLink DOWN、去重告警 `link_lost:<deviceId>`；心跳恢复仅回 ONLINE、不清阻断/告警（须 R4） | `phase2-link-sweeper.test.ts`（2）；API 145 项通过 |
| `b203f97` | **T2-19 领域投影**：LOST 设备属于 RUNNING 申请时（行锁）→ RUN/申请 INTERRUPTED、步骤 WAITING_CONFIRM、预约/工位/共享区 HELD、活动派发 verificationRequired、创建 `InterruptionRecord`(LINK_LOST/PENDING_VERIFY/系统失联检测)、告警关联 applicationId/interruptionId；其他占用设备阻断 INTERRUPTED；重复 sweep 不重复中断 | `phase2-scheduler.test.ts` 增至 5 项；API 146 项通过 |
| `224c547` | **T2-19 恢复闭环 + 修复**：心跳恢复 ONLINE（仍阻断）→ FIELD RESUME → RUNNING、中断/告警 RESOLVED、预约 ACTIVE、设备解除阻断；修复 RESUME 在存在改期历史时误选 RELEASED 旧预约重新激活导致的 GiST 500（优先当前 RESERVED/ACTIVE/HELD，RELEASED 仅兜底） | `phase2-scheduler.test.ts` 6 项；API 147 项通过 |
| `86863e2` | **T2-21 起步**：M05 `task_accept` 入站 → FieldEvent(TASK_ACCEPT, messageId 幂等)；accepted → DispatchTask DISPATCHED/PENDING→RUNNING + acceptedAt + ackStatus ACKED；rejected → FAILED/REJECTED/lastError；未知 dispatchKey IGNORED | `phase2-field-ingestion.test.ts` 6 项；API 148 项通过 |
| `8ad1629` | **T2-22/21 起步**：M06 `step_feedback` → FieldEvent(STEP_FEEDBACK) 幂等；STARTED/PROGRESS→任务/步骤 RUNNING；COMPLETED→COMPLETED+result/endedAt；FAILED→FAILED+verificationRequired（运行级 INTERRUPTED 待 T2-22）；终态迟到反馈只追加不改终态。M09 `stop_ack`：CONFIRMED→STOPPED；UNCONFIRMED→状态保持+verificationRequired；未知键 IGNORED | `phase2-field-ingestion.test.ts` 8 项；API 150 项通过 |
| `73903b8` | **T2-22 M07 交接确认**：模拟器 M07 `handover_confirm`（仅活动任务）；入站写 `HANDOVER_CONFIRM` FieldEvent（eventId 幂等）；活动任务投影 `StepRecord.handoverConfirmedAt/By/Result`，终态迟到确认只追加事件；未知键 IGNORED | 模拟器单测 8、字段入站集成 9；API 152 项通过 |
| `e15af61` | **T2-22 M08 人工接管**：模拟器 `manual_takeover` STARTED/ENDED（operator/controlMode/verification）；入站写 `MANUAL_TAKEOVER` FieldEvent（eventId 幂等）；STARTED → Device.manualTakeover/takeoverBy/takeoverAt + dispatchBlocked=MANUAL_TAKEOVER；ENDED+canContinue 仅解除自己造成的阻断 | 模拟器单测 9、字段入站集成 10；API 154 项通过 |
| `49fca3e` | **T2-22 M10 安全联锁**：模拟器 `safety_interlock`（scope=设备/实验区、code、TRIGGERED/RESET、severity）；入站写 `SAFETY_INTERLOCK` FieldEvent（messageId 幂等）；TRIGGERED 阻断设备或全区设备（blockReason=SAFETY_INTERLOCK）；RESET 只记事件不自动解除（须 R4 确认） | 模拟器单测 10、字段入站集成 11；API 156 项通过 |
| `17ba16a` | **T2-22 M06 FAILED 运行级投影**：抽取 `interruptRunningApplication` 共享事务（sweeper/M06 FAILED 复用）：申请/RUN INTERRUPTED、可选步骤 WAITING_CONFIRM、预约/工位/共享区 HELD、占用设备 INTERRUPTED 阻断、活动派发 verificationRequired、`InterruptionRecord` PENDING_VERIFY；M06 FAILED 创建 STEP_FAILED 中断 + SYSTEM 告警；集成测试覆盖 RESUME 后活动步骤失败 | `phase2-scheduler.test.ts` 7 项；API 157 项通过 |
| `547488f` | **T2-22 R4 恢复确认**：`POST /api/v1/devices/:id/recovery-confirm`（device:write + 辖区）：必须 `confirmation=true`，清除 `SAFETY_INTERLOCK`/`MANUAL_TAKEOVER` 阻断并写 `device.recovery_confirm` 审计；`manualTakeover=true` 中不可确认；普通 RESUME 不再隐式清除这两类安全阻断（LOST 仍须心跳后 RESUME） | `phase2-recovery-confirm.test.ts`（2）；API 159 项通过 |
| `b997220` | **T2-22 M10 运行级联动**：安全联锁 TRIGGERED 后，设备所属/所在区 RUNNING 申请经共享中断事务 → INTERRUPTED、资源 HELD、SAFETY_INTERLOCK 中断记录 + 告警；中断事务保留 SAFETY_INTERLOCK/MANUAL_TAKEOVER 设备阻断原因；集成测试覆盖 TRIGGERED→R4 recovery-confirm→RESUME 回 RUNNING | `phase2-scheduler.test.ts` 8 项；API 160 项通过 |
| `36ba408` | **T2-22 M11 状态快照**：模拟器 `state_snapshot`（snapshot_id/seq/capturedAt/deviceId/snapshot + SHA-256 checksum，口径 JSON.stringify(snapshot)）；入站写 `STATE_SNAPSHOT` FieldEvent（messageId 幂等）：合法 → PROCESSED + Device.lastSeenAt；篡改 checksum → processedStatus=REJECTED、返回 REJECTED、不改设备；不自动重建整机状态 | 模拟器单测 11、字段入站集成 12；API 162 项通过 |
| `4e765c7` | **T2-22 自动推进下一步骤**：M06 COMPLETED → 同 run 下一 PENDING/READY 步骤（order 更高且无既有 DISPATCH）→ `RUNNING` + startedAt + assignedDeviceId；新建 DISPATCH DispatchTask（有设备 DISPATCHED、无设备 PENDING）带 dispatchKey/previousDispatchKey/commandPayload；重复消息不重复新建 | `phase2-field-ingestion.test.ts` 13 项；API 163 项通过 |
| `65cf4f7` | **T2-21 M04 派发发送 Worker 起步**：`dispatchPendingTasks(db, port)` 认领 DISPATCHED/UNKNOWN 任务（`sendLeaseUntil` 租约 + `sendAttempts`），构造 M04 → Port → 消费 M05 → RUNNING/ACKED 或 FAILED；租约内不重发、过期后同 dispatchKey 重试；Worker 增 `WORKER_IF01_SIMULATOR=1` 可选模拟器发送路径（默认关闭） | `phase2-dispatch-sender.test.ts`（2）；API 165 项通过 |
| `904b833` | **T2-22 requiredConfirmation 门禁**：M06 COMPLETED 后下一步骤若 `requiredConfirmation=true` → 仅 `WAITING_CONFIRM`（不启动、不建 DISPATCH）；M07 交接确认（上一任务 COMPLETED + 下一 WAITING_CONFIRM）→ 下一步骤 `RUNNING` + handover 字段 + 新 DISPATCH（previousDispatchKey），eventId 幂等 | `phase2-field-ingestion.test.ts` 14 项；API 166 项通过 |
| `c08cc84` | **T2-21 发送重试上限**：`dispatchPendingTasks` `maxAttempts`（默认 5）；发送 `sendAttempts` 达上限且租约到期仍无 M05 → `verificationRequired=true`、`lastError=SEND_RETRY_EXHAUSTED`、一次去重 HIGH 告警（`dispatch_retry_exhausted:<taskId>`）；不重复告警；Worker 模拟器日志含 exhausted | `phase2-dispatch-sender.test.ts`（3）；API 167 项通过 |
| `188b92b` | **T2-33 起步**：登录写 `auth_session`（familyId=会话 id、refresh 占位哈希、tokenVersion、expiresAt），JWT 带 `sid/tv`；`authenticateRequest` 每请求校验会话存在/归属/未撤销/未过期/tokenVersion（fail-closed 401）；登出按 Bearer/Cookie 撤销当前会话；旧式无 sid/tv token 拒绝；api.test 登出后重新登录 operator 继续后续用例 | `phase2-sessions.test.ts`（3）；API 170 项通过 |
| `85cc6fd` | **T2-33 CSRF 双提交**：登录下发非 httpOnly `lab_csrf`；Cookie 认证写请求（POST/PATCH/PUT/DELETE）必须带匹配的 `X-CSRF-Token`，否则 403（Origin 白名单仍先行；Bearer 豁免）；登出清 `lab_csrf`；Web API 客户端读取 `lab_csrf` 并自动加 header；hardening cookie 用例补齐 token；新会话测试覆盖缺失/错误/匹配 token | `phase2-sessions.test.ts`（4）；API 171 项通过 |
| `123e250` | **T2-33 refresh 轮换**：登录下发 httpOnly `lab_refresh`（存 SHA-256 于 `auth_session.refreshTokenHash`，Path=/api/v1/auth）；新增 `POST /api/v1/auth/refresh`：旧会话 `ROTATED`、新会话同 familyId + `rotatedFromId` + tokenVersion+1、下发新 access/refresh/csrf；旧/撤销 refresh 重用 → 撤销整个 family 并 401；登出清 lab_refresh | `phase2-sessions.test.ts`（5）；API 172 项通过 |
| `cb41abd` | **T2-33 短 TTL 可配**：`ACCESS_TOKEN_TTL` 默认 `15m`、`REFRESH_TOKEN_TTL` 默认 `8h`；JWT 签发用 access TTL；`lab_session`/`lab_csrf` Max-Age=900、`lab_refresh`/auth_session.expiresAt=28800（登录与轮换一致）；api.test 与 sessions 测试断言更新；`.env.example` 增变量 | API 172 项通过 |
| `554c033` | **T2-35 幂等中间件起步**：全局 preHandler/onSend 对带 `Idempotency-Key` 的已认证写请求记录 `(actor,method,routeKey,key)` + 稳定请求哈希；成功响应快照；同键同哈希重放原 status/body + `idempotency-replayed:true`；同键异哈希/进行中 → 409 CONFLICT；失败可重试；过期可替换；无 header 旧客户端不变 | `phase2-idempotency.test.ts`（1）；API 173 项通过 |
| `be02df7` | **T2-33 改密撤销全会话**：新增 `POST /api/v1/auth/change-password`（authenticated）：校验当前密码/新密码不同→bcrypt→同事务更新 passwordHash 并将该用户全部 auth_session 撤销（`PASSWORD_CHANGED`）、清三类 Cookie；集成测试两会话均 401、旧密码 401、新密码可登录、错当前密码/相同密码 400 且不撤销 | `phase2-password-change.test.ts`（1）；API 174 项通过 |
| `97d5b15` | **T2-33/T2-29 起步**：`PATCH /api/v1/users/:id`（user:manage）：最小 isActive/roleId 更新；不得改自己；停用同步 `status=DISABLED` 并撤销全部会话 `USER_DISABLED`，改主角色撤销 `ROLE_CHANGED`；写 `user.update` 审计；新测试覆盖改角色旧 token 401→重登新角色、停用后 401/不能登录、自改 403 | `phase2-user-session-revocation.test.ts`（1）；API 175 项通过 |
| `8e9fa80` | **T2-33/T2-35 清理任务**：`purgeExpiredSessionArtifacts(db,{now,revokedRetentionMs})`：删除过期 auth_session 与撤销超过 7 天的 session，删除过期 idempotency_record；Worker tick 每轮调用并记录日志 | `phase2-session-cleanup.test.ts`（1）；API 176 项通过 |
| `dacee53` | **T2-33 空闲超时**：`SESSION_IDLE_TTL` 默认 `30m`；登录/refresh 写 `auth_session.idleExpiresAt`；`authenticateRequest` idle 过期 → 401，剩余不足半窗时滑动续期并写 `lastUsedAt`；sessions 测试覆盖过期 401 与续期 | `phase2-sessions.test.ts`（6）；API 177 项通过 |
| `aaa64dc` | **T2-36 审计覆盖起步**：新增 `auth.login.failed`（带 reason/outcome FAILURE）、`auth.login`（sessionId）、`auth.refresh`、`auth.logout`（撤销成功时）、`auth.password.change`（改密事务内）审计；带 requestId/ip/outcome/authMethod；写失败只记录日志不阻断认证；测试断言相关审计动作 | API 177 项通过 |
| `5fb424a` | **T2-36 403 审计**：错误处理器对已认证主体的 `FORBIDDEN`（403）写 `authz.forbidden` 审计（actor、method、url、reason）；审计写失败只记日志不改响应；测试用 operator PATCH device（无 device:write）触发 403 并断言审计；未认证 CSRF 403 暂不记审计 | API 177 项通过 |
| `be95719` | **T2-36 审计哈希链纯函数（未接线）**：`lib/audit-chain.ts` 规范化 details、sha256 `computeAuditEntryHash`、`buildAuditChain`、`verifyAuditChain`（seq 连续/prevHash 串联/entryHash 匹配）；单测覆盖有效链、篡改 summary/prevHash、缺条 gap、details 键序稳定；**尚未接 DB 触发器/历史回填/自动写入** | `audit-chain.test.ts`（3）；API 180 项通过 |
| `d7765a2` | **T2-29/T2-33 账号管理扩展**：`POST /api/v1/users`（user:manage）创建 LOCAL 账号（username/displayName/email/密码≥8/roleId，bcrypt，user.create 审计，重复用户名 409）；`POST /api/v1/users/:id/reset-password` 设置新密码、撤销目标全部 session（`PASSWORD_RESET`）、写 `user.reset_password` 审计；集成测试覆盖创建→登录→重置→旧 token/旧密码 401→新密码登录 | `phase2-user-admin.test.ts`（1）；API 181 项通过 |
| `21da4e6` | 修复时间敏感的 sweeper 测试夹具：改用 `new Date()` 相对当前时刻（原硬编码时间随真实时钟推进导致误失败）；无产品逻辑改动 | API 181 项通过 |
| `114c96a` | **T2-33 会话管理 API**：`GET /api/v1/auth/sessions` 返回当前用户未撤销/未到期会话（不返回 token 哈希，current 标记当前 sid）；`DELETE /api/v1/auth/sessions/:id` 仅可撤销自己的会话（`USER_REVOKED`），撤销当前会话清三类 Cookie；写 `auth.session.revoke` 审计；测试覆盖 current 标记、撤销另一会话其 token 401、撤销当前清 Cookie | `phase2-sessions.test.ts`（7）；API 182 项通过 |
| `2580fa8` | **T2-36 异步审计链 Worker**：`processAuditChain(db,{limit})` 在事务内 `pg_advisory_xact_lock` 串行追加；按 createdAt/id 取 `seq IS NULL` 的最早审计行，用 `lib/audit-chain` 的 canonical hash 计算并写 seq/prevHash/entryHash，更新 `audit_chain_head`；Worker 每 tick 调用（默认每批 200 条）并写日志；集成测试验证最老测试行被追加且 hash 匹配、链头更新 | `audit-chain-worker.test.ts`（1）；API 183 项通过 |
| `b0b97fa` | **T2-30/T2-29 角色/权限目录 API**：`GET /api/v1/roles`（user:read）返回 8 角色及合并后的权限码（来自 role_permission）；`GET /api/v1/permissions` 返回 31 项权限目录；集成测试断言 8/80/31、含 R7/R8 与未登录 401 | `phase2-role-catalog.test.ts`（1）；API 184 项通过 |
| `23062d6` | **T2-36 审计链校验/回填命令**：`verifyAuditChainInDb` 检查未链化行、seq/prevHash/entryHash 连续、链头 lastSeq/lastHash；`pnpm verify:audit-chain` / `pnpm backfill:audit-chain`；单测覆盖有效/未链化/篡改/链头不一致；实测开发库回填 1423 条后校验 `valid:true, checked:1423, headOk:true` | `audit-chain-verify.test.ts`（3）；API 187 项通过 |
| `3a71cda` | **T2-29/T2-30 附加角色**：`POST /users/:id/roles` 授予/重激活 GLOBAL user_role（重复活跃 409）；`DELETE /users/:id/roles/:roleId` 撤销附加角色（无活跃 404）；两者撤销目标全部会话（`ROLE_CHANGED`）并写 user.role.assign/revoke 审计；测试 operator→授予 FIELD→旧 token 401→新登录获得 device:write→撤销后回收 | `phase2-user-roles.test.ts`（1）；API 188 项通过 |
| `3a006ea` | **T2-29 防自提权/最后管理员**：`PATCH /users/:id` 停用或降级活动 ADMIN 主角色前检查是否仍有其他活动 ADMIN，否则 409；附加角色 grant/revoke 禁止修改自己（403）；全量 API 188 项通过（最后管理员路径未写并行集成测试，避免临时停用种子 admin 干扰其他测试） | API 188 项通过 |
| `cdab13f` | **T2-36 链校验 API + CI 验证步骤**：`GET /api/v1/audit-logs/chain/verify`（audit:read）返回 `verifyAuditChainInDb` 结果；role-catalog 测试断言未登录 401 与响应字段；CI 在 API tests 后执行 `pnpm backfill:audit-chain` + `pnpm verify:audit-chain`（未在 GitHub 实跑） | API 189 项通过 |
| `1100fe7` | **T2-29/T2-30 项目成员管理**：`GET/POST /projects/:id/members`、`DELETE /projects/:id/members/:userId`；POST upsert ProjectMember（userId、roleId、labAreaIds 必须属于该项目、validFrom/validTo、status ACTIVE）并写审计；DELETE status=REMOVED + validTo；测试临时 FIELD 用户未加入时同区设备 0→加入后下一请求可见→移除后立即 0（data_scope 动态）；无效实验区 400 | `phase2-project-members.test.ts`（1）；API 190 项通过 |
| `15833c7` | **T2-19 Worker 自动 sweeper**：Worker tick 默认调用 `runLinkSweeper(prisma)`（`WORKER_LINK_SWEEP=0` 可关闭），日志 markedLost/interruptedApps；`.env.example` 记录开关；类型检查通过；提醒：开启后种子库无心跳设备会被标 LOST，直到 M01 到达 | 既有 sweeper 集成测试 2 项 |
| `9303f3b` | **T2-35 重放前会话复核**：幂等中间件在重放 COMPLETED 快照前调用 `authenticateRequest`（会话撤销/过期/tokenVersion/用户状态均按当前权威），被撤销的旧 token 不再能重放已存响应；测试登出后同键重放 → 401；**路由级权限复核仍未实现** | `phase2-idempotency.test.ts`（1 扩展）；API 190 项通过 |
| `fdfc707` | **T2-36 审计 CSV 导出**：`GET /api/v1/audit-logs/export`（audit:export）：支持 entityType/entityId/search 过滤、最多 5000 条；CSV（id/seq/createdAt/actor/action/entity/summary/outcome/details）附件；导出动作写 `audit.export` 审计；测试校验 401、CSV 响应头、含 auth.login 与导出审计记录 | `phase2-role-catalog.test.ts`（3）；API 191 项通过 |
| `3e0c28f` | **T2-31/T2-33 工单到期清理**：`expireAccessTickets(db,{now,ticketIds})`：APPROVED/ACTIVE 且 expiresAt<now → status EXPIRED；写 system audit `access_ticket.expire`；撤销 requester 全部活跃 auth_session（`TICKET_EXPIRED`）；幂等；Worker tick 默认调用并记日志；测试到期工单→EXPIRED/审计/会话撤销/旧 token 401 | `phase2-ticket-expiry.test.ts`（1）；API 192 项通过 |
| `b226b63` | **T2-31 工单生命周期 API**：`POST /access-tickets`（ticket:request，白名单/项目/实验区/时间校验，PENDING，审计）；`POST /access-tickets/:id/approve|reject`（ticket:approve，仅 PENDING，非自审，审计）；`POST /access-tickets/:id/revoke`（审批人或 requester，撤销全部 requester session TICKET_REVOKED，审计）；新增日编号 TKT；测试申请→批准后 device:read 及受限设备可见→拒绝流→撤销后权限/会话回收 | `phase2-access-tickets.test.ts`（1）；API 193 项通过 |
| `b7f8272` | **T2-31 工单查询**：`GET /access-tickets`（ticket:approve 可看全部；其他登录用户仅 requester 本人；status/limit 过滤；含 grants）；`GET /access-tickets/:id`（审批人或 requester，其他 403）；扩展测试断言 PENDING 列表包含工单、管理员可读 APPROVED 详情 | API 193 项通过 |
| `97f1d12` | **T2-30/T2-29 项目列表/创建**：`GET /projects`（user:read）返回未删除项目及实验区；`POST /projects`（user:manage）创建 ACTIVE 项目（大写 code 唯一、name/description）、写 project.create 审计、重复 409；测试覆盖 401、列表、创建 201/审计、重复 409 | `phase2-projects.test.ts`（1）；API 194 项通过 |
| `3f5c3a9` | **T2-30 项目详情/更新**：`GET /projects/:id`（含未删除实验区）；`PATCH /projects/:id`（name/description/status ACTIVE|ARCHIVED、updatedBy、version+1、project.update 审计）；测试断言详情字段与更新/审计 | API 194 项通过 |
| `56c8fc7` | **T2-30 实验区列表/创建**：`GET /lab-areas`（user:read，未删除实验区含项目码/名）；`POST /projects/:id/lab-areas`（user:manage，大写 code 唯一、name/description、ACTIVE、lab_area.create 审计、重复 409）；集成测试覆盖 401、列表、新建、审计、重复 | `phase2-lab-areas.test.ts`（1）；API 195 项通过 |
| `ee69b6c` | **T2-30 实验区更新**：`PATCH /lab-areas/:id`（user:manage）更新 name/description、updatedBy、version+1、写 lab_area.update 审计；code/projectId 不可改；测试补充更新与审计断言 | API 195 项通过 |
| `ec1338e` | **数字孪生调度实时仿真（用户澄清的硬要求）**：`GET /twin/simulation?labAreaId&at` 纯函数虚拟时钟推演——取最新排期日生成窗口；推演申请 WAITING/SCHEDULED/RUNNING/INTERRUPTED/CANCELLING/COMPLETED/FAILED/CANCELLED、步骤进度、队列排序/等待原因、事件时间线；设备/工位/共享区排他占用（INTERRUPTED→HELD），指标/规则/边界；at 越界夹取；只读不写库。新增 `/twin/screen` 可视化大屏：区域切换、虚拟时钟、播放/暂停/重置/循环/60·300·900× 倍速/全屏、KPI、队列、TwinMapSvg 实时地图、时间轴、执行/事件面板、调度说明；1s tick 轮询。Shared DTO/schema/API_ROUTE/web client + nav（调度仿真大屏）；旧 `/twin` 标注为资源实况·15s 并链接大屏。测试：未登录 401、缺省 at=起点、非法 at 400、RUNNING 申请在开始时间后推演为 RUNNING、设备占用/队列变化、越界夹取 | `phase2-twin-simulation.test.ts`（2）；API 197 项通过；typecheck/lint/web build 通过 |

| `995e29f` | **数字孪生仿真单测 + 平滑动画**：纯函数单测 3 项覆盖队列排序/等待原因、SCHEDULED→RUNNING→COMPLETED（步骤、占用、设备移动）、INTERRUPTED→HELD/进度冻结/预约结束后仍保留；TwinMapSvg 设备 SVG transform 增加 900ms 线性过渡，虚拟时钟每 tick 地图移动更平滑 | `twin-simulation.test.ts`（3）；API 200 项通过；typecheck/lint 通过 |
| `b711b80` | **数字孪生大屏虚拟时钟拖动**：时钟条新增窗口范围 range 控件（拖动即暂停并跳到所选虚拟时刻）；非循环播放到终点显示“已到终点”；typecheck/lint/web build 通过 | 以上 202 项 API 测试保持通过 |
| `db45e74` | **T2-15 Worker/调度积压可观测性**：新增 `GET /api/v1/ops/worker-status`（ops:read）：Outbox 各状态计数、最早 PENDING 年龄、最近发布、审计链 lastSeq/headUpdatedAt/未链化行、队列/申请/幂等记录状态计数、活跃会话数；只读、未引入 heartbeat 表；集成测试校验 401 与响应形状 | `phase2-worker-status.test.ts`（1）；API 201 项通过 |

| `45b3d36` | **数字孪生大屏真实浏览器冒烟 E2E**：新增 `playwright-core`（用已安装 Chrome/Edge，无浏览器下载）+ `scripts/e2e-twin-simulation.mjs` + `pnpm e2e:twin`；流程登录→/twin/screen→标题/地图/调度说明→虚拟时钟 tick（08:05→08:15）→暂停不推进→恢复→滑块跳转执行时段（09:40）→截图；同次验证 consoleErrors=[]、pageErrors=[]；增加 `data-testid=virtual-clock`；截图 `artifacts/twin-screen-e2e.png`（1680×1775）。验证环境：隔离 Web :3100（build 时 API_INTERNAL_URL=:4100）+ API dev :4100；注意默认 `e2e:twin` 复用 :3000 需先重建当前 Web 镜像或自行起新版服务 | `pnpm e2e:twin` PASS；typecheck/lint PASS |

| `71c798c` | **数字孪生大屏 390px 视口 E2E 检查**：E2E 脚本复用登录态创建 390×844 上下文，打开 `/twin/screen` 并等待标题/时钟/地图；断言 `documentElement.scrollWidth <= innerWidth+1`；保存整页截图 `artifacts/twin-screen-e2e-390.png`；再次跑桌面全部断言通过；结果 `scrollWidth=390, innerWidth=390, consoleErrors=[], pageErrors=[]` | `pnpm e2e:twin` PASS（隔离 :3100/:4100，Chrome headless） |

| `6943ef4` | **数字孪生大屏基础无障碍冒烟**：E2E 读取 Playwright ariaSnapshot，断言 5 项可访问树内容（一级标题、暂停按钮、循环 checkbox、虚拟时钟 slider、数字孪生地图 group）；用聚焦 + Enter 键盘路径触发“暂停仿真”（替代鼠标点击），其余暂停/恢复/拖动/390px 断言全部保持通过；结果 `ariaChecks=5, keyboardPause=Enter`、`consoleErrors=[]`、`pageErrors=[]` | `pnpm e2e:twin` PASS（隔离 :3100/:4100，Chrome headless） |

| `1068e58` | **数字孪生 SSE 实时推送**：新增 `GET /api/v1/twin/simulation/stream`（device:read；text/event-stream）：立即首帧 snapshot，之后每 tickMs 按 `speed` 推进虚拟时钟推送 snapshot；loop=1 回起点、loop=0 终点关闭；客户端断开清理定时器；内部转发 cookie/authorization 调用快照；真实 HTTP 集成测试验证 401 与两帧时间差 3600s。大屏新增可选「SSE 实时推送」开关：开启且播放时关闭轮询/本地定时器，使用 EventSource；暂停/倍速/循环/重置/切换区域可断开重连；错误自动关闭并回落轮询；默认仍为轮询。E2E：09:40 暂停态开启 SSE→继续→SSE 推进到 09:50→暂停稳定，console/page error 0；原有 390px/aria/键盘断言通过 | `phase2-twin-simulation-stream.test.ts`（1）；API 202 项通过；typecheck/lint/web build PASS |

| `198311e` | **B-01 状态语义 + B-02 角色工作台**：B-01 `PENDING` UI 文案由“待开工”改为“待排期”，新增共享 `EXPERIMENT_STAGE_GUIDE`（每状态 owner/nextStep），同步 dashboard/新建实验/测试文案。B-02 新增 `GET /api/v1/workbench`（experiment:read；data_scope + labAreaId/limit）返回 5 个阶段分组：PENDING 待排期、SCHEDULED 已排期待开工、RUNNING 执行中、INTERRUPTED 中断待核对、CANCELLING 取消处理中；每项含 currentStep/stepsDone/stepsTotal、等待原因、owner/nextStep、allowedActions；新增 `/workbench` 页面（角色身份、阶段汇总卡、实验区过滤、待办卡片、允许动作）与导航「我的工作台」+ API client。测试：`phase2-workbench.test.ts`(2)+api 状态文案断言更新；`pnpm e2e:workbench` operator 登录 → 5 分组可见 → 截图 `artifacts/workbench-e2e.png`、console/page error 0 | API **204/204**（37 文件）；typecheck/lint/web build PASS |

| `460cc56` | **B-03 调度中心 2.0 预约日历**：新增 `GET /api/v1/scheduling/board`（experiment:read；data_scope + 可选 labAreaId）——以最新排期日窗口返回设备/工位/共享区预约（RESERVED/ACTIVE/HELD）、PLANNED/IN_PROGRESS 维护记录、维护-预约时间重叠冲突；与 twin simulation 共用申请 plannedStartAt/ResourceReservation/MaintenanceRecord 事实来源，只读。`/scheduling` 页面新增「资源预约日历」面板：时间轴刻度、按资源分行的甘特预约条、状态图例、维护斜纹、冲突提示、可点击跳转实验/仿真大屏。测试 `phase2-scheduling-board.test.ts`（2）+ `pnpm e2e:scheduling` operator Chrome headless：资源预约日历可见、18 个预约条、console/page error 0、截图 `artifacts/scheduling-board-e2e.png` | API **206/206**（38 文件）；typecheck/lint/web build PASS |

| `c631cc5` | **B-04 实验执行工作台**：`ExperimentApplicationDetailDTO` 增加 `reservations`（id/code/resourceType/resourceId/resourceName/reservedFrom/reservedTo/status/capacitySlot）；`loadDetail` 查询该申请 ResourceReservation。详情页新增「执行工作台」卡片：当前阶段 + `EXPERIMENT_STAGE_GUIDE` owner/nextStep、步骤进度与当前步骤、有效资源预约、最近事件、当前账号 allowedActions 及后果说明；保留原流程进度/事件/派发/资料/审计。测试 `phase2-experiment-workbench.test.ts`（1）；`pnpm e2e:experiment` operator 从工作台选有预约实验 → 详情 5 个字段可见（reservations=3）→ 截图 `artifacts/experiment-workbench-e2e.png`、console/page error 0 | API **207/207**（39 文件）；typecheck/lint/web build PASS |

| `7575649` | **B-05 管理治理入口**：`/operations` 扩展为 6 个权限门控台账（用户与角色、项目与成员、权限工单、告警台账、Worker 状态、审计日志）。新增 `ProjectsTab`（项目/实验区/成员与 data_scope 范围只读）、`TicketsTab`（状态筛选；`ticket:approve` 可通过/拒绝/撤销，拒绝必填备注；`ticket:request` 只读本人）、`WorkerStatusTab`（`/ops/worker-status` 只读巡检：Outbox/审计链/队列/申请/会话/幂等，15s 自动刷新）；web API client 增加 tickets/projects/ops.workerStatus 类型与方法。E2E `pnpm e2e:operations`：implementer 通过 API 创建真实工单（带 CSRF）→ admin 在 UI 通过并撤销 → 项目与成员、Worker 状态可见；截图 `artifacts/operations-tickets-e2e.png`、`operations-projects-e2e.png`、`operations-worker-e2e.png`；console/page error 0 | 前端 typecheck/lint/web build PASS；API 207/207（39 文件）保持通过 |

| `8b12aab` | **B-06 单一事实来源设计评审 + 只读对账 + START 收敛**：新增 `GET /api/v1/ops/data-consistency`（ops:read；单事务只读）5 条规则：APPLICATION_QUEUE、WAIT_REASON、RESOURCE_POINTER、SHARED_REGION_DERIVED、RUN_RESERVATION_LIFECYCLE；返回 summary/rules/findings（ERROR/WARN/INFO）。新增 `/operations?tab=consistency` 对账页（摘要、规则/权威来源、漂移明细/建议、30s 刷新）。START 将活动 WAITING/SCHEDULED 队列项收敛为 CANCELLED（离开队列，不取消申请）；更新 api/hardening 旧 `closedQueueEntries=1` 断言并新增 START 队列收敛断言。新增 `phase2-consistency.test.ts`：临时 OCCUPIED 无预约设备被识别为 ERROR，测试后清理。文档 `docs/10-单一事实来源与数据一致性.md`：权威矩阵 + 当前基线 + 四阶段迁移计划（历史清理/字段删除未执行）。E2E `pnpm e2e:operations` 新增一致性 tab 校验与截图。实测基线：5 规则、检查 71 项、ERROR 0、WARN 0、INFO 3（历史队列残留）、4 规则一致 | API **208/208**（40 文件）；typecheck/lint/web build PASS |
| `d921b9c` | **B-06 Phase 1 历史队列清理（审批后执行）**：新增 `services/b06-queue-cleanup.ts` + `scripts/b06-phase1-queue-cleanup.ts`（CLI `b06:queue-cleanup`；dry-run 默认；`--apply` 必须带 `--expect=<n>`；可局部 `--application-id`）。在单事务将 `WAITING/SCHEDULED` 且申请状态非 `PENDING/SCHEDULED` 的旧队列项置 `CANCELLED` 并写 `audit_log`（action `ops.queue_cleanup`），可重入；新增 `phase2-b06-queue-cleanup.test.ts`（1）验证 expectedCount 防误改、审计与幂等。按 docs/11 执行：备份 dump（sha256 `2C6E...E3B6`）+ CSV（sha256 `4D5C...8D7`）→ dry-run 3 → apply `updated=3, auditInserted=3` → dry-run 0；3 个申请状态不变（0001 INTERRUPTED、0002/0003 RUNNING）；`/scheduling/queue` 仍 3 项。对账由 71 项/INFO 3/4 规则一致 → **68 项/ERROR 0/WARN 0/INFO 0/5 规则一致**。审计链 `backfill`/`verify` 通过（最终 total=5556、hashed=5556、unhashed=0、headOk=true；时点值）；E2E operations 截图更新为 5/5 一致 | API **209/209**（41 文件）；typecheck/lint PASS |

### 当前验证快照（2026-12-23，数字孪生实时仿真增量）

- `pnpm typecheck`：shared/api/web/worker 全部通过。
- `pnpm lint`：全 workspace 通过（api tsc + web eslint）。
- `pnpm --filter @lab/api test`：**209/209** 通过（41 个测试文件）。
- `pnpm --filter @lab/web build`：Next.js 生产构建通过（含 `/scheduling`、`/twin/screen`、`/workbench` 路由）。
- `pnpm e2e:twin`（隔离 Web :3100 + API :4100，Chrome headless）：**PASS** —— clock 08:05→08:15、pause 稳定、resume 08:10、滑块 09:40 执行时段、SSE 可选推送 09:40→09:50 后暂停稳定；aria 5 项与 Enter 键盘暂停、390×844 无横向溢出；console/page error 0；截图 `artifacts/twin-screen-e2e.png` 与 `-390.png`。
- `pnpm e2e:workbench`（operator 登录 → `/workbench`，Chrome headless）：**PASS** —— 待排期/已排期/执行中/中断待核对/取消处理中 5 个分组可见，角色显示“实验运营负责人”，console/page error 0；截图 `artifacts/workbench-e2e.png`。
- `pnpm e2e:scheduling`（operator 登录 → `/scheduling`，Chrome headless）：**PASS** —— 资源预约日历可见、预约条 18 个、console/page error 0；截图 `artifacts/scheduling-board-e2e.png`。
- `pnpm e2e:experiment`（operator 从 `/workbench` 选有预约实验 → `/experiments/:id`，Chrome headless）：**PASS** —— 执行工作台 5 个字段（当前阶段/步骤进度/资源预约/最近事件/当前账号允许动作）可见，reservations=3，console/page error 0；截图 `artifacts/experiment-workbench-e2e.png`。
- `pnpm e2e:operations`（admin + implementer，Chrome headless）：**PASS** —— implementer 创建真实工单 → admin 在 `/operations?tab=tickets` 通过并撤销 → 项目与成员、Worker 状态、一致性对账（清理后 5 规则/检查 68/ERROR 0/WARN 0/INFO 0/5 规则一致）可见；console/page error 0；截图 `artifacts/operations-tickets-e2e.png`、`operations-projects-e2e.png`、`operations-worker-e2e.png`、`operations-consistency-e2e.png`。
- 2026-12-23：B-06 设计审批通过并产出 docs/11；随后用户确认“ok，审核通过，直接下一步，继续编码”，按 docs/11 **执行 Phase 1**：3 条旧活动队列项（EXP-20261222-0001/0002/0003）→ CANCELLED、3 条 `ops.queue_cleanup` 审计；备份 dump/CSV 与 sha256 记录见 docs/11 §8；预检 3 → 更新 3 → 后验 0；对账 **5 规则/检查 68/ERROR 0/WARN 0/INFO 0/5 规则一致**；`/scheduling/queue` 仍 3 项、申请状态未变；审计链最终 `verify`：`valid=true,total=5556,hashed=5556,unhashed=0,checked=5556,headOk=true`（时点值）。**Phase 2～4 未执行**。
- `pnpm verify:empty-migrate`：临时空库 migrations+seed PASS（52 表/31 权限/80 授权）。
- `prisma migrate status`：3 个迁移全部 applied；`migrate diff` 空。
- DB 已按 `SEED_RESET=true` 重建为 8 角色/31 权限/80 授权的种子 v1。

> **状态结论（B-01～B-06 第一版 + Phase 1 清理后，未完成）**：Phase 2 技术退出条件尚未满足。2A 基础增量与 2B/2C 的部分增量已落地并有 209 项 API 测试 / typecheck / lint / web build / 空库迁移验证证据；任务复选框仍保持 `[ ]`，不得宣称 Phase 2 完成、P0/合同验收或真实现场联调。**用户最新口径：现场接入暂缓；数字孪生 = 可视化大屏 + 虚拟时钟驱动的实时仿真；按 SDD 推进业务主线收口。** 已落地 `/twin/screen` + `/twin/simulation` + 可选 SSE，以及 B-01 状态语义、B-02 `/workbench`、B-03 `/scheduling` 资源预约日历、B-04 实验执行工作台、B-05 `/operations` 管理治理入口、B-06 一致性对账第一版与 Phase 1 历史队列清理（209 测试、twin/workbench/scheduling/experiment/operations E2E 通过；清理后 5/5 规则一致、0 ERROR/0 WARN/0 INFO；审计链最终 valid、unhashed=0）；仍缺 B-06 Phase 2～4（读路径全量切换/去双写/字段删除）与 capacity 自动分配、完整调度 E2E/视觉回归、更多仿真场景/历史回放、worker 真实 heartbeat、T2-35 强制幂等/路由权限复核、T2-36 审计链 DB 级限制/校验回填，以及资料/虚拟/模板/通知/运维等未开始任务。

### 业务主线反馈记录（2026-12-23，待评审）

用户反馈“业务逻辑混乱、功能过于简单”。已将业务定位与主线写入 [docs/09-业务全景与主流程.md](../../docs/09-业务全景与主流程.md)，并在 SDD 01 §2.0/§11、02 §16.3、03 §8 登记“单一事实来源/工作台/调度中心/执行工作台/管理入口”的候选工作项。当前只是梳理与优先级建议，未改变既有 T2 编号、任务状态或验收口径；后续按 Lead 评审拆任务。

## 3. 任务状态（保守口径）

| 任务 | 当前状态 | 已完成 | 未完成（不得勾 Done） |
|---|---|---|---|
| T2-13 | 进行中 | phase2_expand 迁移/约束/矩阵/seed、5 项约束测试 | 全量 CHECK/软删除/剩余列治理、backfill 预检/回滚演练、D5 数据字典回写、`migrate diff` 与完整验收清单 |
| T2-30 | 进行中 | data-scope 引擎、effective roles/工单/成员范围；申请/设备/告警/孪生/Dashboard 同口径；user_role 即时生效/工单白名单/过期集成证据 | 导出/SSE/审计入口统一 scope、用户/角色/项目/成员管理 API/UI、工单申请/审批 API/UI |
| T2-15 | 进行中 | Scheduler 服务、tick 幂等、worker 启动与轮询、排序口径单测/集成、双 tick 并发专项、维护等待原因、空库迁移+seed 验证 | worker 健康/指标、失败重试/告警、性能 |
| T2-16 | 进行中 | 预约排他（含 HELD）迁移约束、slot 维度排他证据、改期释放历史→WAITING→再排期、维护生命周期与设备阻断、START 承接 RESERVED、维护恢复后 Outbox→自动重排、worker 消费/认领/失败重试字段 | 自动按 shared_region.capacity 分配 slot + 容量上限触发、rollback/故障注入专项、维护在途 RUN 的完整现场确认分支、Outbox 完整 DLQ/重试测试 |
| T2-17 | 进行中 | 队列/预约视图 API、优先级 API、改期 API、tick API、`/scheduling` 页面、导航与 API client | 浏览器 E2E/390/键盘/a11y、全等待原因枚举与 UI 文案、UI 单测、真实 API 联调截图 |
| T2-38 | 进行中 | `.github/workflows/ci.yml`：独立 PostgreSQL service、migrate deploy（DB 不可用即失败）、seed、typecheck/lint/test | MinIO/Worker/模拟器、契约/E2E/迁移/并发套件、制品归档、`pnpm ci` 本地一键等价 |
| T2-33 | 进行中（2C 起步） | auth_session 登录登记（sid/tv）、每请求会话校验（撤销/过期/tokenVersion/归属）、登出撤销、旧 token 拒绝；CSRF 双提交 Cookie/Header + Web 客户端自动携带；refresh 轮换/重用检测/family 撤销；access 15m / refresh 8h 可配 TTL；改密/改角色/停用撤销全部会话；过期/超保留撤销 session 清理（worker tick）；idleExpiresAt 30m 滑动超时；会话列表/撤销 API；工单到期 EXPIRED + 会话撤销 | 审计事件全覆盖/E2E 登录、Web 会话管理 UI、工单完整申请/审批流程 |
| T2-31 | 进行中（2C 起步） | 工单到期自动清理；申请/审批/拒绝/撤销 API；`GET /access-tickets` 列表与详情（审批人全部/其他本人）；白名单/非自审/PENDING-only/审计；动态权限与撤销会话测试 | 工单 UI、严格状态机与审批人规则细化、R7/R8 完整流程/E2E |
| T2-29 | 进行中（2C 起步） | `PATCH /users/:id`（isActive/roleId、自改禁止、会话即时撤销、审计、最后活动管理员保护）；`POST /users` 创建 LOCAL 账号；`POST /users/:id/reset-password` 重置并撤销会话；`POST/DELETE /users/:id/roles` GLOBAL 附加角色；项目列表/创建/成员管理 API | 最后管理员路径测试/管理员 UI/E2E；附加角色作用域与有效期管理，成员管理 UI |
| T2-35 | 进行中（2C 起步） | opt-in `Idempotency-Key` 中间件：按 actor+method+route+key 唯一记录/请求哈希；成功响应快照重放、异哈希/进行中 409、失败可重试、过期替换；无 header 兼容；过期记录清理任务（worker tick）；重放前会话复核（撤销 token 401） | 新写端点强制发送键、重放前沿当前路由权限的复核、并发同键测试、跨用户/权限变化/过期测试、审计 DUPLICATE、Web 客户端发送键 |
| T2-36 | 进行中（2C 起步） | 登录成功/失败、刷新、登出、改密审计事件；403 拒绝审计；已有业务操作审计；审计哈希链纯函数；异步审计链 Worker 追加/历史回填；`verify:audit-chain` / `backfill:audit-chain` CLI 与 `/audit-logs/chain/verify` API；审计 CSV 导出（audit:export，写 audit.export） | 审计链 DB 防篡改触发器/DB 角色限制、下载/幂等重放审计、低权 DB 只读账号、审计导出/校验 |
| T2-20 | 进行中（2B 起步） | IF-01 内存模拟器（派发/受理/步骤反馈/停止/心跳/设备/链路事件；故障注入：收受理禁用、停机未确认、离线设备） | Port/Adapter 接口与真实协议适配、入站事件落 FieldEvent/领域处理器、模拟器控制 API（test/dev）、12 类消息契约/故障注入集成 |
| T2-18 | 进行中（2B 起步） | M01/M02/M12 入站 → FieldEvent 幂等 + Device/FieldLink 投影；心跳不自动清阻断；`POST /internal/if01/inbound` + 服务令牌鉴权 | M03/M04–M12 其余消息处理、过期 sweeper、事件驱动领域状态机、FieldLink 失联告警 |
| T2-19 | 进行中（2B 起步） | 心跳超时 sweeper（设备 LOST/阻断/去重告警/FieldLink DOWN；心跳恢复不自动解阻断）；LOST→RUNNING 申请 INTERRUPTED、资源 HELD、中断 PENDING_VERIFY、告警关联；心跳恢复→R4 RESUME 恢复闭环（含改期历史预约修复）；Worker tick 自动调用 sweeper（可关闭） | 手动接管/自动告警升级、阈值配置 B03、R4 核实细化 API 如果需要、真实心跳接入 |
| T2-21 | 进行中（2B 起步） | M05/M06/M09 入站投影；M04 发送器：租约认领、dispatchKey 重试、模拟器 Port 联调、Worker 可选启用；同键不重发 | 真实 IF-01 Adapter/传输、超时重试上限/告警、发送失败对账、`requiredConfirmation` 门禁、worker 与外部模拟器服务联调 |
| T2-22 | 进行中（2B 起步） | M06 步骤反馈入站投影（STARTED/PROGRESS/COMPLETED/FAILED 任务+步骤；终态迟到保护）；M07 交接确认（FieldEvent + StepRecord）；M08 人工接管；M10 安全联锁；M06 FAILED → 共享中断事务 INTERRUPTED/HELD/STEP_FAILED + 告警 | 自动推进下一步（交接后的下一派发）、超时提示/告警、E2E 步骤↔动作对应、真实现场协议验收 |

其余任务 `[ ]` 未开始；以上未把 Draft/Planned 写成完成，也不宣称 P0 验收。

## 4. 对规格的实现修正（已回写或待回写）

- `dispatch_task` 部分唯一索引必须限定 `action='DISPATCH'`（架构 §4.2 已回写）：否则 `STOP` 任务与在途执行任务同步骤会产生误冲突（seed 中存在 `action='STOP'` 的 DISPATCHED 任务）。
- **待回写**：`/scheduling/tick` 与队列/优先级/改期端点为 Phase 2 新增端点，需同步 D5 与 OpenAPI 文档目录；`T2-13` 迁移的额外 CHECK/索引约束需回写 D5 数据字典。
