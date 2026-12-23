# Phase 2 Architecture Design

| 项目 | 内容 |
|---|---|
| Document ID | `SPEC-P2-ARCH` |
| SDD Level | Architecture（目标架构设计 / HOW） |
| Version | 1.1-draft（实施回写，待审核） |
| Date | 2026-12-23 |
| Status | **Target + partial as-built（2026-12-23 实施回写待审核）**；Phase 2 未完成，不代表验收或真实 IF-01 就绪 |
| Owner | 乙方开发组（架构/后端/前端/测试/运维共同评审；Lead 维护） |
| 输入 | [01-requirements.md](./01-requirements.md)、Phase 1 三件套、D2（C01–C14/ADR/§10–§12）、D5（IF-01/状态机/数据字典）、D7、D8 V0.3、P2 只读代码核查 |
| 输出 | [03-tasks.md](./03-tasks.md)、`apps/worker`、`apps/api`/`apps/web`/`packages/shared`/`prisma`/Compose/部署脚本增量（实施现状与偏差见 §16） |
| 效力 | 合同/签认附件 > D0–D8（经 P0 签认后）> `spec/` > 代码；本文件不改变合同范围、验收或 Phase 1 已完成结论 |

> **As-built 基线（只读核查，2026-12-22）**：Fastify 5 + Prisma 7 + PostgreSQL 16 + Next.js 16；40 张业务表/2 迁移；21 paths/25 operations；全局 300/min、登录 20/min 限流；JWT 8h Cookie（登出不撤销）；行锁并发；严格设备选择；告警三步+ALT-03；真实本地报告；9 个业务页+登录；98 API 测试、84 verify、21/34 冒烟。**当时没有** Worker/自动调度、IF-01 适配、虚拟执行、MinIO、Redis/BullMQ、Outbox 实现、SSE/WS、会话表、幂等表、审计哈希链、D8 所列 CR-12/13/15/19/22/23/26/28 的整改。**2026-12-23 实施现状见 §16**；下文第三至十四章仍为目标设计，与现状不一致处以 §16 为评审依据。

---

## 1. 目标、原则与约束

**目标**：在不推翻 Phase 1 的前提下，把"状态机+人工动作"的演示基线演进为可验证的 Phase 2 闭环：调度/资源自动协同，现场适配与模拟器可切换，虚拟与实机隔离可证明，资料/报告/导出/留存可用，管理/权限/安全/审计可治理，测试/CI/运维可重复；为 Phase 3 多区规模化与正式验收留钩子，不把本版说成生产或合同 P2 验收。

| 原则 | 落地 |
|---|---|
| DB 为权威，约束优先 | 状态/资源/派发/审计/Outbox/幂等/会话/工单均落 PostgreSQL；Redis 仅可选缓存/限流，不作锁/队列权威 |
| 先安全侧失败 | 不确定就停派发、保留 HELD、转人工；动作最多一次有效；不自动重放/释放/恢复 |
| 端口/适配器隔离外部变化 | IF-01、IF-05、存储、通知、时钟/ID 生成均为 Port；领域层不出现外部协议字段 |
| 单一契约与追溯 | `@lab/shared` 管枚举/DTO/Zod/路由/权限；OpenAPI 面向外部；每个 P2-FR 对应 ADR/任务/测试 |
| 只做增量、可回退 | 保留现有 9 页/API/权限码；expand-contract 迁移；Phase 2 功能用 feature flag；旧页面/脚本默认不破 |
| 离线与最小运维 | 单节点 Compose 基线；PG 承载调度/Outbox；MinIO 必需；Redis/BullMQ 不是必需依赖 |
| 诚实可验证 | 模拟器结果标注为模拟；真实 IF-01/IF-05、QM、AC-06/07、合同验收不由本规格宣称 |

**约束**：单项目/单区试点优先；P0 未确认项以 01-requirements §3 默认假设推进且必须显式标注；无公网运行依赖；不新增付费/联网许可依赖；3D/移动端/STO/SSO 不纳入本版；不因"自动化"绕过 R4 现场确认与安全联锁边界（平台不执行急停/复位/联锁）。

---

## 2. 目标容器图与信任边界

```text
用户浏览器（内网）──HTTPS 443──► [nginx: edge profile] ──► web (Next.js standalone :3000)
                                      │ TLS 终止/HSTS/安全头/限流/上传大小/SSE 关闭缓冲
                                      └──/api/v1──► api (Fastify :4000)
                                                      │ DB(权威)   ┌─ MinIO :9000 (私有桶)
                                                      ├───────────►│  lab-assets / lab-exports
                                                      │             └─ 仅内网；预签名短时
                                                      ├─► PostgreSQL 16
                                                      │   业务表 + 支撑表 + Outbox/任务租约 + 审计链
                                                      │   LISTEN/NOTIFY ──► SSE Hub（api 内）
                                                      └─► SSE/HTTP（同源 Cookie；事件仅失效提示）
[worker: 通用] ──► PostgreSQL / MinIO / Outbox
   ├─ Scheduler tick（按实验区串行）
   ├─ IF-01 Adapter（Port；默认 Simulator；真实协议可按 P0 接 MQTT/REST 等）
   ├─ 通知/导出/留存提醒/备份钩子
   └─ 禁止：虚拟任务调用 IF-01

[worker-virtual: 虚拟专用] ──► PostgreSQL(虚拟队列) / MinIO / IF-05 Port(默认虚拟机模拟器)
   ├─ 独立进程、独立队列主题、独立 DB/IF 凭据（无 IF-01 凭据/无现场网路由）
   └─ 隔离校验通过后才执行 VirtualRun

[ops profile] Prometheus ──► api / worker / worker-virtual / postgres|minio exporters
                Grafana ──► 看板与规则告警（内部网）
[backup scripts/host] pg_dump + mc mirror + 配置/密钥引用 ──► 加密离线介质 + SHA-256 manifest
[IF-01 现场控制区] 现场控制系统/设备（急停/防护/联锁） ◄── 规范化 M01–M12（仅 worker 的 IF-01 Adapter）
[IF-05 虚拟区] 独立虚拟/仿真环境或内置模拟器 ◄── 独立通道（仅 worker-virtual）
```

**信任边界**：① 用户区 → Nginx（TLS、HSTS、CSP/CSRF、限流）；② Web → API 内网；③ API/Worker → DB/MinIO 数据区（不对外发布）；④ Worker → IF-01 现场区（受控出站、服务账号、动作白名单/消息上限；不暴露平台端口到现场网）；⑤ worker-virtual → 仅 DB/MinIO/IF-05 隔离网，无 IF-01 凭据/路由；⑥ 运维区（Prometheus/Grafana/备份/跳板）受控；`/docs` 生产默认关闭或仅管理网。**安全边界**：平台只派发/停止派发、记录、保留占用、提示；不发送急停/复位/联锁/旁路，不直连设备执行器；M10 仅只读事件→阻断新派发并告警，解除由现场与 R4 确认。

**新增/变更运行单元**：`apps/worker`（通用，新增）；`apps/worker-virtual` 或同镜像 `WORKER_ROLE=virtual`（独立进程/凭据，新增）；`minio`（新增）；`nginx`（`edge` profile）；`prometheus`/`grafana`（`ops` profile）；`redis`（可选 profile，非必需）；`test` 独立 DB/MinIO（测试 profile）。现有 `db`/`api`/`web`、端口与 `BIND_HOST` 默认保持；生产经 Nginx 只暴露 443/80，API/DB/MinIO 不直接发布。

---

## 3. 架构决策记录（ADR-P2）

| ID | 决策 | 理由 / 代价 / 备选 |
|---|---|---|
| **ADR-P2-01** | **DB-first 调度与任务**：Scheduler/Worker 用 PostgreSQL 行租约/`FOR UPDATE SKIP LOCKED` 与事务性 Outbox；Phase 2 不把 Redis/BullMQ 作为必需组件；Redis 仅可选（多实例限流/缓存），BullMQ 保留为经压测证明 DB 队列不足后的升级路径。 | 单节点/离线/小规模优先；队列随数据库备份、可对账、少运维组件；代价是 DB 写放大与轮询延迟，需指标/批量领取/索引；不采用 Redis 锁作正确性依据。Redis 在 Phase 3 多实例可正式启用。 |
| **ADR-P2-02** | **锁/约束为正确性基础**：申请行锁、设备/工位/资源行锁、按实验区 `pg_advisory_xact_lock` 串行调度 tick；DB CHECK/部分唯一/排他约束兜底；调度 tick 幂等，重复执行不叠加占用/通知。 | 与 P1 行锁一致，多实例也成立；避免 Redis 双写一致性；代价是需精心设计锁顺序与迁移约束；超卖=0 优先于极限吞吐。 |
| **ADR-P2-03** | **单活跃派发与步骤投影**：StepRecord 状态细化 `PENDING/READY/RUNNING/WAITING_CONFIRM/COMPLETED/FAILED/CANCELLED`；同一 step 仅一个活动 DispatchTask（部分唯一）；`dispatchKey/stopKey` 唯一；不新增顶层实验状态；自动推进仅在反馈+交接条件成立后生成新键。 | 可证明"无重复动作"；与 D5 状态兼容；代价是投影需事务内更新并处理迟到回执；旧阶段"START 立即建派发"改为"排期先预约、START 建 RUN+激活预约+首派发"。 |
| **ADR-P2-04** | **心跳/失联/过期以平台接收时钟判定**：原始 `FieldEvent` 只追加，`eventId` 去重；`FieldLink`/`Device.lastSeenAt/lastHeartbeatAt` 作租约；失联 sweeper 幂等生成 INTERRUPTED/HELD/告警；恢复心跳只恢复连接，不自动清阻断/不重派。 | 避免现场时钟偏差误判；迟到/重复可审计；代价是时钟偏差/缺口需告警与对账；默认 5s/15s 可配（B03）。 |
| **ADR-P2-05** | **IF-01 Port/Adapter + 模拟器先行**：`If01Port` 只暴露规范消息；Adapters（Simulator、REST/Webhook，MQTT/OPC UA 经边缘网关待 P0）；入站先落 FieldEvent 再由领域处理器驱动，出站由 Worker 命令器；默认 `IF01_MODE=simulator`，真实模式显式开启。 | 现场协议未定/离线联调窗口不确定；模拟器可做故障注入与 E2E；代价是需维护契约/映射；协议变化只改适配器；安全边界不因模拟器放宽。 |
| **ADR-P2-06** | **虚拟独立执行与隔离**：独立 `worker-virtual` 进程/队列主题/凭据/网络；`VirtualRunnerPort` 默认内置确定性模拟器；Batch `executionMode=VIRTUAL` 不可变；创建/执行前隔离校验；无 IF-01 客户端/凭据；虚拟不写实机表。 | 以可验证的进程/凭据/网络隔离替换仅逻辑标记（D2 ADR-12）；代价是多一个 Worker/镜像/监控；真实 IF-05 待 B13；模拟器结果必须标"模拟"，不作真实评测结论。 |
| **ADR-P2-07** | **MinIO 对象存储 + 上传意图/完成确认**：私有桶、预签名直传或后端代理、短时下载；服务端完成校验 SHA-256/大小/类型/魔数；版本链；报告/导出也走对象；DB 仅元数据。 | 大文件不阻塞 API/DB；离线可迁移/导出；`storageUri` 从 `file://` 平滑迁移、兼容读本地种子报告；代价是 MinIO 备份/容量/凭据；病毒扫描如要求另加（B05/B15）。 |
| **ADR-P2-08** | **Outbox + 至少一次 + SSE（非 WebSocket）**：业务表同事务写 Outbox；Worker 领取后分发通知/导出/投影/SSE；消费幂等（Inbox/业务唯一键）；实时用同源 SSE 失效提示 + 重连补拉，不保证事件回放；多实例经 PG LISTEN/NOTIFY 或可选 Redis Pub/Sub 扇出。 | 当前需求为单向状态/通知推送，SSE 更简单、可过 Nginx、无自定义协议；代价是连接数/代理缓冲/单向限制；WebSocket 留作双向扩展（D2 ADR-08 的 Phase 2 细化）。SSE 不替代 REST 权威。 |
| **ADR-P2-09** | **Idempotency-Key 以 DB 记录为边界**：`(actorId, method, routeKey, key)` 唯一；请求哈希不一致 409；同键同哈希返回首次状态/响应（含首次错误）；并发同键 409 可重试；重放前复核会话/权限；保留默认 30 天，可配/清理。 | 与 P1 行锁/状态机互补，解决超时重试/双击；代价是表增长、快照脱敏、失败/中断状态需 TTL；不替代 `dispatchKey/stopKey` 或外部 `eventId`。 |
| **ADR-P2-10** | **服务端会话 + 短 TTL + 轮换 refresh + CSRF 双重提交**：`auth_session` 保存哈希后的 refresh/家族；access 默认 15m，refresh 默认 8h 轮换；重用/撤销/停用/改密/角色/权限/工单到期即失效；旧 Bearer 仍受 session 校验；Cookie 写同时验 Origin + `X-CSRF-Token`（HMAC/会话绑定）。 | 弥补 P1 登出不撤销（D8 CR-12）；满足 D1 "登出即失效"；代价是刷新竞态/多标签页/时钟，需轮换容错与审计；不引入 Redis 作为会话权威；MFA/SSO/锁定待 B12。 |
| **ADR-P2-11** | **审计防篡改 + 低权账号**：`audit_log` 加 `seq/prevHash/entryHash` + 链头；DB 触发器/受限函数在事务内追加；应用 DB 角色仅 INSERT/SELECT，不能 UPDATE/DELETE；`lab_audit_ro` 只读审计；定期导出摘要/锚定；迁移回填并验证历史链。 | 防应用/普通管理员篡改；满足 D8 CR-13；代价是 DBA 需 provision 角色、触发器锁可能成为热点、迁移复杂；不是"绝对不可篡改"（DB owner/主机管理员仍可改），需外部锚定与流程。 |
| **ADR-P2-12** | **RBAC/data_scope 统一 resolver + R7/R8 工单**：`user_role`（角色/作用域/有效期）+ `project_member` + role_permission 计算有效权限；服务层 `data_scope` 同口径覆盖查询/下载/导出/SSE；R7 只读；R8 默认无数据权限，仅时间受限工单（审批非自审、白名单、到期撤销）；`user.roleId` 过渡保留。 | 支撑多项目/多区与最小权限，解决 CR-05；代价是每个查询必须走 scope、缓存/失效、迁移回填；不采用仅前端隐藏或只读接口特判；R5 业务读边界待 TBD-02-15。 |
| **ADR-P2-13** | **OpenAPI response/错误契约 + 契约测试**：以 Zod/shared schema 生成响应；所有业务 operation 声明 2xx/4xx/5xx（统一错误信封）；CI 比较运行时与 schema；契约测试覆盖主要端点。 | 关闭 CR-15；外部联调/客户端可依赖；代价是 Fastify/Zod schema 工作量；不改变错误码/信封；不采用 422；文档与代码同源，避免 hand-written 漂移。 |
| **ADR-P2-14** | **迁移采用 expand → backfill → constraints（必要时 contract）**：Phase 2 迁移批次按逻辑命名，保留旧列/旧路径一个兼容期；先加表/列与回填脚本，再校验加约束；破坏性变更分两版；Prisma 无自动 down，回退依赖演练过的反向迁移/备份/旧镜像；seed v2 幂等。 | 40 表/并发/历史数据不可停机重置；满足升级/回退；代价是发布步骤多、需预检/回滚演练；不直接 `migrate reset` 生产；不把回退承诺为无损。 |
| **ADR-P2-15** | **测试/CI 独立环境 + 证据入库**：独立 PostgreSQL/MinIO/Worker/模拟器；CI 起服务、迁移、seed、跑单测/集成/契约/Playwright/迁移/并发/越权；DB 不可用直接失败不跳过；Playwright 脚本/trace/截图/报告入库或制品；Web 单测用 Vitest+RTL，a11y 用 axe；压测用 k6/Locust。 | 关闭 CR-19/22/28 与"临时脚本不可复核"；代价是 CI 时长/维护/离线浏览器；本地可 `pnpm ci` 复跑；不以行覆盖率替代场景覆盖。 |
| **ADR-P2-16** | **运维基线：Nginx/TLS + 监控 profile + 备份/升级 runbook + 密钥文件 + SBOM**：Nginx 终止 TLS/加 HSTS/安全头/限流/SSE 配置；Prometheus/Grafana 可选 profile；备份含 PG+MinIO+配置/密钥引用并校验；升级维护模式/在途处理/回退；密钥只读文件挂载；生成 SBOM/许可/CVE 报告；单节点基线。 | 满足 P2 部署/可运维/离线/供应链；代价是新增组件与容量；RTO/RPO/证书域名待 B05/B11；不宣称 AC-07/QM-05/06 达标，多实例/HA 留 Phase 3。 |

> **与 D2 的偏差**：ADR-P2-01/08/10 用 PostgreSQL 队列/Outbox、SSE、服务端会话调整了 D2 ADR-05/08/09 的 Redis/BullMQ/WebSocket 的 Phase 2 选型（替代对应部分）；评审确认后回写 D2 §9.2 与变更记录。

---

## 4. 数据模型演进（Target；40 表 → 约 52 张业务表）

> 目标新增 12 张支撑表、扩展现有表；**不删除**现有业务表；实际迁移批次名、字段名与 Prisma 生成以实现评审为准。D5 未列的新表/字段须回写 D5 数据字典并补数据迁移说明；本文件不声称迁移已存在。

### 4.1 新增支撑表（12 张）

| 表（逻辑/物理） | 关键字段/约束 | 用途 |
|---|---|---|
| `auth_session` | `id`(sid)、`userId`、`familyId`、`refreshTokenHash`(唯一)、`accessJti`、`tokenVersion`、`issuedAt`、`expiresAt`、`idleExpiresAt`、`revokedAt`、`revokeReason`、`revokedById`、`rotatedFromId`、`lastUsedAt`、`ip`、`userAgentHash`；索引 user/expiry/revoked | 会话撤销/refresh 轮换/重用检测；access JWT 带 `sid/tv/jti` |
| `idempotency_record` | `actorId`、`method`、`routeKey`、`idempotencyKey`、`requestHash`、`status`(PROCESSING/COMPLETED/FAILED)、`httpStatus`、`responseSnapshot`、`resourceType/id`、`createdAt`、`completedAt`、`expiresAt`；唯一 `(actorId,method,routeKey,idempotencyKey)`；索引 expiresAt | 写接口幂等快照；保留默认 30 天；键不跨 actor |
| `outbox_event` | `aggregateType/Id`、`eventType/Version`、`payload`、`dedupeKey`、`status`(PENDING/PROCESSING/PUBLISHED/FAILED/DEAD_LETTER)、`attempts`、`availableAt`、`lockedAt/By`、`lastError`、`traceId`、`createdAt`；唯一 `(aggregateType,aggregateId,eventType,dedupeKey)`（非空）；索引 status/availableAt | 事务性事件/任务；至少一次；DLQ/重试；不承载动作命令本身 |
| `inbox_receipt` | `consumer`、`eventId`、`processedAt`、`result`；唯一 `(consumer,eventId)` | 消费幂等，防重复通知/重复汇总 |
| `user_role` | `userId`、`roleId`、`scopeType`(GLOBAL/PROJECT/LAB_AREA)、`scopeId?`、`validFrom/To`、`grantedBy`、`createdAt`、`revokedAt`；唯一 `(userId,roleId,scopeType,scopeId)`；索引 user/scope | 多角色/作用域/有效期；与 `project_member` 求交；旧 `app_user.roleId` 过渡保留 |
| `access_ticket` | `ticketNo`(唯一)、`requesterId`、`reason`、`status`(PENDING/APPROVED/REJECTED/ACTIVE/EXPIRED/REVOKED)、`requestedAt`、`approvedById/At`、`startsAt`、`expiresAt`、`revokedById/At`、`approvalNote`；索引 requester/status/expiry | R8 工单：原因/审批/时间窗/到期；不得自审 |
| `access_ticket_grant` | `ticketId`、`permissionCode`、`projectId`、`labAreaId?`；唯一 `(ticketId,permissionCode,projectId,labAreaId)` | 工单最小权限/范围；resolver 只在 ACTIVE+未过期时合并；排除管理权限 |
| `field_link` | `linkId`(唯一)、`labAreaId`、`adapterId`、`state`(UP/DOWN)、`lastSeenAt`、`lastSeq`、`lastSnapshotAt`、`metadata` | 链路级心跳/对账（M12）；设备可关联 `linkId` |
| `resource_hold` | `resourceType/Id`、`capacitySlot`、`applicationId`、`runId`、`holdReason`、`heldAt`、`releasedAt`、`releaseReason`、`releasedById`；部分唯一 `(resourceType,resourceId,capacitySlot) WHERE releasedAt IS NULL`；索引 active | HELD 的独立不变量载体；失联/接管/中断期间阻塞排期；与预约/设备/工位投影对账 |
| `alert_note` | `alertId`、`authorId/Name/Role`、`noteType`(COMMENT/ASSIGN/HANDOFF/CLOSURE_REVIEW)、`content`、`createdAt`；只追加，无 UPDATE/DELETE | 告警备注/指派历史；追加式留痕 |
| `retention_policy` | `policyCode`、`name`、`targetType`、`retentionDays`、`legalBasis`、`isDefault`、`status`、审计列 | 留存规则配置（D5 计划表）；默认不自动删除，期限待 B06 |
| `audit_chain_head` | `chainId`(单例)、`lastSeq`、`lastHash`、`updatedAt` | 审计哈希链头；触发器/受限函数用行锁推进；应用只读 |

### 4.2 现有表关键变更（不逐字段列全；实现时更新 D5 字典）

| 表 | 目标变更 |
|---|---|
| `app_user`/`app_role`/`role_permission` | 保留 `roleId`/现有权限码；seed 扩为 8 角色/31 权限/80 授权；增加会话撤销/停用/改角色时 tokenVersion/会话失效流程；`updatedBy` 等审计列补充。 |
| `device`/`station`/`shared_region` | `device.linkId`、`lastSeenAt`、`blockedAt/By`、`manualTakeover`/`takeoverBy`；`station/shared_region` `capacitySlot` 占用视图；软删除/审计列/version；共享区容量按 slot 计算。 |
| `resource_reservation` | 增 `capacitySlot`、`releaseReason`、`heldAt`、`createdBy`、`updatedBy`、`version`；状态 `RESERVED/ACTIVE/HELD/RELEASED/EXPIRED/CANCELLED`；排他约束见 §4.3；SCHEDULED 时即建 RESERVED（runId 可空、applicationId 必填），START 时绑 runId/转 ACTIVE。 |
| `queue_entry` | 增 `lastEvaluatedAt`、`plannedStartAt?`、审计列；WAITING 原因必填；部分唯一 `(applicationId) WHERE status='WAITING'`；排序索引。 |
| `experiment_application`/`experiment_run` | 沿用 9 状态；增 `version`/审计列（部分已有）；`configSnapshot` 固化；`run.lastEventAt` 继续用于响应；不改顶层状态。 |
| `step_record` | 增 `readyAt`、`attemptCount`、`conditionSnapshot`、`handoverConditions`、`lastFeedbackAt`、审计列；状态对齐 D5 的 7 态并约束合法值；`(runId,order)` 唯一保留。 |
| `field_event` | 增 `messageType`、`schemaVersion`、`sourceSeq`、`correlationId`、`idempotencyKey`、`lateFlag`、`duplicateFlag`、`signatureStatus`、`payloadHash`、`processingResult`；`eventId` 唯一保留；只追加；索引 (eventType,receivedAt)/(runId,occurredAt)。 |
| `dispatch_task` | 增 `stopKey`(唯一)、`acceptedAt`、`completedAt`、`failedAt`、`deadlineAt`、`lastError`、`retryCount`、`stopAttempts`、`stopAckStatus`、`stopLastSentAt`、`sendLeaseBy`、`sendLeaseUntil`、`sendAttempts`、`createdBy`、`version`；`dispatchKey` 唯一保留；部分唯一 `(stepRecordId) WHERE action='DISPATCH' AND status IN ('DISPATCHED','RUNNING')`（`STOP` 停止任务不计入活动执行派发）；`ackStatus`/`verificationRequired` 继续表达不确定。 |
| `interruption_record` | 增 `origin`(LOST/STEP_FAILED/TAKEOVER/SAFETY/OTHER)、`sourceEventId`、`takeoverBy/At`、`recoveryConfirmedBy/At`、`softwareRecoveryBy/At`、`alertDedupeKey`；现有 verify/resume/close 字段保留。 |
| `experiment_template`/`flow_version` | 增 `openScope`(TEAM/PROJECT)、`approvedBy/At`、`configHash`、`publishedBy/At`、`retiredBy/At`、软删除/审计列；部分唯一 `(templateId) WHERE status='PUBLISHED'`；旧版永久保留。 |
| `virtual_batch`/`virtual_run` | Batch 增 `executionMode`(固定 VIRTUAL)、`totalRuns`、`succeededRuns`、`failedRuns`、`cancelledRuns`、`cancelRequestedAt`、`configHash`；Run 增 `submissionKey`(唯一)、`failureStage`、`executorId`、`leaseUntil`；现有 `rerunOfRunId/attempt` 保留；重跑 `attempt+1` 新行。 |
| `experiment_asset`/`export_record`/`retention_record` | Asset 增 `storageProvider`、`bucket`、`objectKey`、`version`、`checksumVerifiedAt`、`uploadedById`、`replacedById`；`storageUri` 兼容 `file://`/`s3://`；导出增 `requestedById`、`manifest`、`errorCode`、`completedAt`；留存增 `policyId`、`legalHoldBy/At`、`requestedBy`、`firstApprovedBy/At`、`secondApprovedBy/At`、`dispositionEvidence`。 |
| `alert_record` | 增 `assigneeId/Name`、`assignedById/At`、`sourceEventId`、`lastEventSeq`、`closedById`(已有)；部分唯一 `(dedupeKey) WHERE status IN ('OPEN','IN_PROGRESS')`；`occurrenceCount/lastOccurredAt` 保留；关闭前校验中断。 |
| `notification` | 增 `dedupeKey`、`templateCode`、`payload`、`attempts`、`nextAttemptAt`、`lastError`；部分唯一 `(userId,channel,dedupeKey)`；站内信/邮件/Webhook 统一异步发送。 |
| `audit_log` | 增 `seq`(唯一)、`prevHash`、`entryHash`、`requestId`、`traceId`、`ip`、`userAgent`、`authMethod`、`outcome`、`reason`；应用角色只 INSERT；触发器/函数填链；历史行回填并校验。 |
| `maintenance_record`/`map_layout_version` | 维护登记/恢复确认/审计列/version；布局发布部分唯一 `(labAreaId) WHERE status='PUBLISHED' AND effectiveTo IS NULL`；历史回看依赖布局版本，不在发布时改写历史。 |
| 主数据（Project/LabArea/Device/DeviceCapability/Station/SharedRegion/ExperimentTemplate/Scenario/Sample/User/Role 等） | 软删除 `deletedAt/deletedBy/deleteReason`；唯一约束改部分唯一（`WHERE deletedAt IS NULL`）；审计列组 `createdBy/updatedBy/version` 回填；历史记录继续解析名称/编号。 |

### 4.3 约束与迁移策略
- **CHECK**：状态/优先级/角色枚举；`reservedFrom < reservedTo`；`capacitySlot >= 1`；`occurrenceCount >= 1`；`0 <= dataCompleteness <= 100`；`expiresAt > createdAt`（会话/幂等）；`retryCount/attempts >= 0`；`checksum` 格式（SHA-256 hex，非空时）；`stopKey` 与 `stopRequestedAt` 一致等。Prisma 未建模的用迁移 SQL/触发器。
- **部分唯一**：WAITING 队列/申请；活动派发/步骤；PUBLISHED 流程/布局；活动告警/`dedupeKey`；`idempotency_record` 键；`user_role` 分配；`resource_hold` 活动持有；`notification` 去重。**排他**：`btree_gist` 扩展 + `resource_reservation` 上 `EXCLUDE USING gist (resourceType WITH =, resourceId WITH =, capacitySlot WITH =, tstzrange(reservedFrom,reservedTo,'[)') WITH &&) WHERE (status IN ('RESERVED','ACTIVE','HELD'))`（HELD 保留期间同样占位）；共享区容量通过 `capacitySlot` 1..capacity 分配，禁止超 slot。**可空列唯一**：`user_role`（GLOBAL 时 `scopeId` 为空）与 `access_ticket_grant`（项目级时 `labAreaId` 为空）的复合唯一必须使用 `UNIQUE NULLS NOT DISTINCT`（PG16）或等价部分唯一/COALESCE 索引，否则同一分配可重复插入；`resource_hold` 的 `capacitySlot` 若可空亦同。
- **审计列/乐观锁**：可变业务表补 `createdBy/updatedBy/version`；已有 `version` 的启用 `UPDATE ... WHERE version=?` 或行锁前置校验；状态迁移 `statusUpdatedAt` 同事务写入。
- **迁移批次**：建议 `phase2_expand`（新表/可空列/索引/扩展）→ `phase2_backfill`（roleId→user_role、预约/run/资源对账、审计链、现有 `file://` 报告/种子资料→MinIO、旧 wait/step 状态归一）→ `phase2_constraints`（CHECK/部分唯一/排他/触发器/DB 角色与授权）；破坏性删列/旧字段移除推迟到兼容期后。每批有预检 SQL、行数/哈希/差异报告、回滚/恢复步骤；`prisma migrate diff` 目标无漂移。**Prisma 无 down**：回退以备份/旧镜像/反向 SQL 演练为准；回退后撤销旧 JWT（轮换 `JWT_SECRET`）防会话绕过。
- **seed v2**：保持幂等；新增 8 角色/31 权限/80 授权、R7/R8 合成演示账号（生产 seed off）、`field_link`/示例告警备注/可选工单/示例留存策略（默认 RETAIN）；保留 12 申请/6 告警/4 报告等演示数据并更新报告存储到 MinIO/兼容本地；生产不写演示账号。
- **数据治理**：PII 最小化（账号联系方式掩码）；日志/审计/导出脱敏；软删除只用于主数据；业务记录不可物理删除（留存流程例外）；数据质量指标与对账（见 §11）。

---

## 5. 调度、资源、心跳、失联与过期设计

### 5.1 排期/预约/开工（补齐 Phase 1 口径）
- **排期即预约**：`PENDING→SCHEDULED`（人工 SCHEDULE 或自动调度）在同一事务内选择具体设备/工位/共享区并创建 `RESERVED` 预约（`applicationId` 必填、`runId` 可空；`capacitySlot` 分配）；设备保持 AVAILABLE 但被预约占用；工位/共享区置 RESERVED。`START`（沿用现有 `experiment:schedule` 权限的 R3 系统入口；D1/D3 的 R4 "确认开工"以 R4 现场就绪核实记录/双重确认留痕，或在 B08/P0 确认后增加 `experiment:start` 由 R4 执行，不静默改变职责）创建/复用 RUN、预约转 ACTIVE、绑定 runId、设备 OCCUPIED、工位/共享区 OCCUPIED、首步派发。**保留 Phase 1 在 START 建 RUN 的口径**（不新造顶层状态，需回写 D5；预约窗口取 `plannedStartAt` + 预计时长/缓冲，缺省回退 2h，均 TBD/可配）。
- **自动调度候选**：按实验区锁定；仅取 `PENDING` 且有 WAITING 队列的申请；排序 `priority(P1>P2>P3)` → `plannedStartAt`(空视为最早) → `enqueuedAt` → `id`；过滤实验区/项目状态、维护、LOST/HELD、安全联锁、预约冲突、设备能力；资源不足则写 `waitReasonCode/detail`（`NO_CAPABLE_DEVICE`、`RESOURCE_OCCUPIED`、`DEVICE_MAINTENANCE`、`DEVICE_LOST`、`AREA_OFFLINE`、`WAITING_PREV_STEP`、`WAITING_HANDOFF_CONFIRM`、`WAITING_FIELD_CONFIRM`、`MANUAL_HOLD`、`NOT_YET_DUE`、`CAPACITY_QUOTA` 等，代码以 shared 为准），不占位、不派发。
- **自动开工**：默认关闭（`AUTO_START=false`），保留人工开工门；若 P0 选择开启，仅对已满足 R4 开工确认/条件齐备的 SCHEDULED 申请由系统执行 START 并审计；不得跳过安全联锁/接管/失联判定，也不得绕过 R4 职责。
- **改期/释放/重排**：`SCHEDULED→PENDING` 由 R1（本人）或 R3 触发；先释放原 RESERVED（保留历史 `CANCELLED/RELEASED` 记录），再入 WAITING，重新参与排序；终态/取消/维护/失联/恢复等事件提交 Outbox `scheduling.replan`，Worker 在事务内幂等重算；不得抢占 RUNNING/ACTIVE 预约。到期未开工**默认不自动取消**，标记 `START_OVERDUE`/等待原因并提示 R3（是否自动释放 TBD-01-12）。
- **维护/停用**：新增维护登记/恢复 API；生效时阻断新排期/派发、处理受影响预约/在途；在途按 R4 确认继续/暂停/结束；恢复需 R4 确认，审计。与 HELD 分开：维护停用是资源不可用，HELD 是中断/失联/接管保留。
- **幂等/并发**：Scheduler tick 先取 per-area advisory xact lock + 领取租约；行锁顺序固定（experiment_application → queue → reservation → device/station/shared → audit/outbox）；重复 tick 由状态/唯一约束/幂等键收口；失败重试有限，冲突映射 409/503 不静默。

### 5.2 心跳、失联、状态过期、恢复
- **入站**：IF-01 Adapter 校验信封/签名/大小/类型 → 写 `FieldEvent`（只追加，`eventId` 唯一）→ 领域处理器按 `messageType` 幂等更新 `field_link`/`device`/`step`/`dispatch`/`resource` 投影。M01 心跳（设备/链路）、M02 设备状态、M03 资源状态、M12 链路；事件时间与平台接收时间分列；`sourceSeq` 缺口语义告警；迟到/重复只落事件/审计，不复活终态。
- **失联 sweeper**：Worker 周期（默认 5s，可配）扫描 `lastHeartbeatAt/lastSeenAt < now - lostThreshold` 的 ONLINE 设备/链路；事务内加锁复核后：`connectivity=LOST`、`dispatchBlocked=true/blockReason=LOST`、关联 RUN `INTERRUPTED`、资源/预约 `HELD` + `resource_hold`、创建/合并中断与告警（dedupe key 含设备+episode）、停止新派发；**不自动释放/重排/FAIL**；重复 sweep 幂等。
- **状态过期**：读模型以 `now - lastSeenAt` 计算 `stale`（默认 15s，可配），不写业务状态；API 返回 `lastUpdatedAt/lastSeenAt/stale/responsible`；地图/看板/详情显示"状态过期+最后更新时间+负责人"；旧数据不伪装实时。时钟偏差按 D5（>±5s 告警、>60s 隔离）；超时一律用平台接收时钟。
- **恢复**：有效心跳/快照只恢复连接为 ONLINE；`dispatchBlocked` 保持，RUN 保持 INTERRUPTED，等待 R4 核实控制模式/位置/占用/样件（必要时 R5 软件恢复）；R4 确认后走现有 RESUME/FAIL/取消分支；RESUME 建新 attempt/新 dispatch_key，不重放旧命令。恢复后先 M11 快照对账，差异→告警/人工，不自动改现场。
- **人工接管**：M08/API 登记 STARTED/ENDED；开始即冻结该设备/关联 run 的新派发（blockReason=TAKEOVER），当前活动任务标 `verificationRequired`（如无法确认停止）；不自动 RESUME/解除；R4 核实确认结束/恢复；M08 的 operator 与平台授权 R4 映射校验，未知操作者告警/降级人工。
- **告警与 ×N**：失联/步骤失败/停止未确认等生成告警；活动告警同 `dedupeKey` 重复触发只 `occurrenceCount++/lastOccurredAt` 并记事件/审计；不新建重复告警。关闭仍按 ALT-03 + B07 规则；详见 §7.3。

---

## 6. IF-01 适配层设计

### 6.1 Port/Adapter 与处理链
- **端口**：`If01Port`（规范命令 `sendDispatch(DispatchCommand)`、`sendStop(StopCommand)`、`queryTask?`、`querySnapshot?`；入站 `onEnvelope(envelope)` 由 Adapter 调用）。领域 DTO 用内部名称，协议/字段映射只在 Adapter；命令状态存 `DispatchTask`，业务 Outbox 只触发"待发送/重试停止"，**动作命令不放进可无限重试的通用 Outbox**。
- **Adapter**：默认 `SimulatorIf01Adapter`（确定性状态机/故障注入）；P0 确认后可加 `RestWebhookIf01Adapter`、`MqttIf01Adapter`、`OpcUaBridgeAdapter`（仅经现场控制系统/边缘网关，不直连控制回路）；协议选择不改领域/消息语义。服务账号 + mTLS/HMAC；来源校验、重放窗口、消息大小 ≤1MB；Adapters 不直接改业务表，不拥有用户权限。
- **执行链**：Worker 以事务内条件更新领取待发送 DispatchTask（写 `sendLeaseBy/sendLeaseUntil/sendAttempts`，发送租约默认 10s、租约内单发送者）→ 加锁复核（step/资源/RUN/阻断/安全）→ 发送 M04 → 等 M05/回执；超时→`ackStatus=UNKNOWN`/`verificationRequired=true`，RUN→INTERRUPTED、HELD、中止/告警；**不自动重发**；发送中崩溃或租约到期的任务转待核实并对账，不自动重发。M06/M07/M08/M10/M11/M12 入站→FieldEvent→领域处理器（行锁/幂等）→状态/审计/Outbox。迟到/未知键只记录+对账。
- **对账**：M11 `state_snapshot` 在重连/启动/定期（默认 60s）触发；比较设备/工位/共享区/活动任务/最后事件序号/checksum；差异→对账告警、差异清单、人工处置；不自动重发动作；对账完成前不解除阻断/不重开放。
- **模拟器**：内置 `SimulatorIf01Adapter` 支持 M01–M12、设备/资源内存态、受理/拒绝/超时/重复/乱序/停止未确认/心跳丢失/安全联锁/快照差异/时钟偏差注入；测试/E2E 控制 API 仅 `test`/dev profile，带独立密钥、不对外、不接真实设备；仿真事件标注 `source=simulator`，不得写成真实联调证据。真实模式默认关闭；未配置 B01 时启动显示"现场未接入（模拟器）"。

### 6.2 D5 IF-01 12 类消息映射（目标）

| 消息 | 方向 | 平台处理/落库 | 幂等/超时与安全 |
|---|---|---|---|
| M01 `heartbeat` | 现场→平台 | FieldEvent；`FieldLink`/`Device.lastHeartbeatAt/lastSeenAt`、连接态 | `messageId` 去重；15s 无心跳→失联；只恢复连接，不解除阻断 |
| M02 `device_status` | 现场→平台 | 更新设备可用/连接/模式/位置/电量投影与事件；不在线/丢失不覆盖新状态 | `messageId`；乱序按 receivedAt+seq；人工不得手改 ONLINE |
| M03 `resource_status` | 现场→平台 | 工位/共享区占用投影、`occupant_count`/对账 | `messageId`；容量/占用冲突→差异告警，不直接抢占 |
| M04 `task_dispatch` | 平台→现场 | 生成/复用 `dispatchKey`；写发送时间、ack=UNKNOWN；绑定 step/device/run | **动作最多一次、不自动重发**；10s 未受理→待核实/INTERRUPTED/HELD |
| M05 `task_accept` | 现场→平台 | accepted→RUNNING/ack=ACKED；拒绝→DSP FAILED/中断核实；未知键→迟到/对账 | `dispatchKey` 唯一；不接受过期/旧 attempt；拒绝不自动重派 |
| M06 `step_feedback` | 现场→平台 | STARTED/PROGRESS/COMPLETED/FAILED→StepRecord/DispatchTask 投影；失败→INTERRUPTED/告警 | `eventId` 去重；迟到标 LATE；不 `RUNNING→FAILED` 直连 |
| M07 `handover_confirm` | 现场→平台 | 记录确认人/条件/时间；解锁 WAITING_CONFIRM 下一步派发 | `eventId`；条件不全/无权不推进；人工确认不可覆盖安全联锁 |
| M08 `manual_takeover` | 现场→平台 | 开始→冻结自动派发/阻断、记录接管；结束→记录核实，不自动恢复 | `eventId`；人工确认；operator 必须映射 R4；接管期间 HELD |
| M09 `task_stop` / `stop_ack` | 平台↔现场 | 停止请求/同键重试/确认；`stopKey`、stopConfirm；未确认→UNCONFIRMED/待核实 | 同 `stopKey` 5s×3；**不自动 FAILED**；不发送急停/复位；停止≠设备立即停 |
| M10 `safety_interlock` | 现场→平台 | 最高优先级：记录、阻断相关设备/区域新派发、停后续派发、告警、提示 R4；**不解除/不复位** | `messageId`；迟到的 RESET 不自动恢复；需现场+R4 确认；不绕过联锁 |
| M11 `state_snapshot` | 现场→平台 | 对账快照；差异清单/告警；更新链路最后快照时间 | `snapshotId` 唯一；checksum；窗口 60s；差异不自动重放动作 |
| M12 `link_status` | 现场→平台/平台判定 | `FieldLink` DOWN/UP、最后有效时间；DOWN 冻结该链路设备新派发 | `messageId`；UP 只恢复连接；失联由平台时钟判定 |

**安全边界**：M04/M09 只含步骤动作/停止参数，不含急停/安全联锁参数；M10 只读；平台不提供旁路/复位/联锁修改接口；任何越界字段/命令被 Schema 拒绝并告警。**契约/故障注入**：JSON Schema/Zod 契约测试、未知消息/未知字段/重复/乱序/迟到/缺口/超时/快照不匹配/签名失败；对应 D3 TC-I-001、TC-R-001/002/006/008/009、TC-S-009。

---

## 7. 虚拟、资料、告警、模板、用户、通知域设计

### 7.1 虚拟执行域
- **入口**：R2 `virtual:manage` 创建批次，校验算法 APPROVED、评测规则已批准/ACTIVE、场景/样件 ACTIVE、配额；展开 VirtualRun（默认上限/并发可配，参考 D3 100/批、≥20 并发但以 B04/P0 为准）；`configSnapshot/configHash` 冻结；`executionMode=VIRTUAL` 不可变；审计 `virtual.batch.create`。
- **执行**：独立 Worker/队列主题；`VirtualRunnerPort` 默认确定性模拟器（可配置失败率/超时/延迟，用于演示与 E2E），真实 IF-05 待 B13；按配额逐个领取、租约续期、提交/查询/回收/取消/重跑；仅虚拟结果与资料入虚拟命名空间；不写 `DispatchTask`/实机资源/实机告警。
- **状态/汇总**：Batch `QUEUED/RUNNING/COMPLETED/PARTIAL_FAILED/FAILED/CANCELLED`；Run `QUEUED/RUNNING/SUCCEEDED/FAILED/CANCELLED`；计数由子运行事务汇总并周期对账；成功率分母=已终态运行，total=0 则 null；失败原因码统一；部分失败保留明细；重跑仅 FAILED/CANCELLED，新建 `attempt+1`、`rerunOfRunId`、`submissionKey`，不覆盖原记录，默认留在原批次（新批次待 P0）；取消请求后停止未开始项、取消活动项，全部终态才 CANCELLED。
- **隔离**：应用路由白名单（虚拟任务不得调用 IF-01/现场资源）；独立 Worker 无 IF-01 凭据；独立队列/Worker/网络（虚拟区）；数据命名空间/`executionMode` 校验；出口再校验 mode/命令白名单；每次批次/关键运行写隔离校验审计；越界→阻断、告警、审计、S1 级缺陷流程。AC-04 证据需现场日志/DispatchTask/FCS 事件零对应。

### 7.2 资料、报告、导出、留存
- **上传**：`POST /assets/upload-intents`（asset:write，Idempotency-Key）→ 生成 Asset(PENDING/UPLOADING)+预签名 PUT（短时、限定 bucket/key/content-type/size）或后端代理；客户端上传后 `POST /assets/:id/complete`；Worker/服务端查对象、流式计算 SHA-256/大小/魔数（PDF/PNG/JPEG/JSON/LOG/ZIP/CSV 等 allowlist 可配）→ 匹配→AVAILABLE；失败→MISSING/CORRUPT+错误；不允许未校验就展示可下载。
- **版本/补录**：重传/补录生成新 Asset/版本（`replacedById/previousAssetId`），旧版保留/只读；缺失项清单与责任方；报告作为 RESULT/REPORT Asset 关联 run；`storageUri=s3://bucket/key`，迁移期读路径兼容 `file://`（本地种子报告），新写入统一 MinIO。**旧 20 条合成资料**：演示用途保留标注；真实资料以新上传为准，不把合成资料算作真实归档（D8 CR-11 残余）。
- **下载**：对象级 `data_scope` + 实验/虚拟读权限；短时预签名或代理流；`Content-Disposition` 安全文件名；每个下载写审计；不支持公共桶/永久 URL；报告下载复用资产，不新造本地副本。
- **导出**：`POST /exports`（export:create，Idempotency-Key）异步 Worker 生成 ZIP/CSV/JSON + manifest（文件清单、SHA-256、schema/版本、生成时间、范围、缺失项）；`ExportRecord` 状态流转；下载链接短时、可重生成；导出本身审计；导出包不设 DRM/到期失效/厂商工具依赖；大批量限流/分页/流式；失败可重试。范围不跨授权。
- **留存**：`retention_policy` 默认 RETAIN、不自动删除；到期提醒（Outbox/通知/ops 看板）→续存/延期/处置；处置需 4 眼（申请人/审批人分离，B06 确认）与合法保留检查；删除/返还先校验在途/备份/法务；成功后写 `RetentionRecord`+审计+证据清单；失败告警可重试；到期不自动删历史实验元数据。审计导出走 `audit:export` 并留痕。

### 7.3 告警增强
- 现场触发：M06 FAILED、M09 UNCONFIRMED、M10、失联、停止/受理超时、上传失败、备份失败等映射 `AlertRecord`；`dedupeKey` 带来源与事件 episode；活动期内重复只累加 `occurrenceCount/lastOccurredAt` 并记 FieldEvent/审计；关闭后再次触发新建（新 episode）。
- 指派/转派：`assigneeId/Name/assignedAt/By`，通知被指派人；不改变 R4 告警只读（B07）；指派/转派审计；可选 `alert_note` 的 ASSIGN/HANDOFF 记录。备注历史：追加式 `alert_note`，不可改删；显示作者/角色/时间；关闭时写 closeNote 不覆盖 `resolutionNote/resolved*`。
- 关闭：ALT-03 关联中断已处理；R5 复核/规则自动关闭；关闭后不再改；若现场结果与关闭矛盾，新建告警关联原记录，不重开旧记录（D5 ALT 规则）。R4 告警权限默认只读，若 B07 要求可写，仅限辖区/授权且单独变更矩阵。
- 通知：新告警/指派/升级/关闭通知到 R3/R4/R5/相关人（模板/偏好可配）；失败不影响主流程；去重/重试/DLQ；紧急告警可升级（阈值待 B07）。

### 7.4 模板/流程版本
- 生命周期 `DRAFT→PUBLISHED→RETIRED`（FlowVersion）；模板 `DRAFT/ACTIVE/RETIRED`；R2 `template:manage` 创建/编辑/克隆 DRAFT，R3 `template:publish` 发布/停用/团队开放批准；发布校验步骤顺序、资源/能力、通过/交接条件、确认点、必备资料、configHash；同模板单一 PUBLISHED；旧版永久保留；已发布不可改，修改=新 DRAFT（`previousVersionId`）；被申请/运行引用不可删；停用不回溯影响历史；配置快照写入申请/运行；审计。UI 支持版本 diff/预览/克隆/停用；R2 与 R3 分离。

### 7.5 用户、角色、项目、实验区、工单
- 用户：R5 `user:manage` 创建/编辑/停用/重置/角色分配；状态 `ACTIVE/DISABLED/LOCKED`；停用即时撤销会话；禁止自提权/自改角色；最后管理员保护；密码重置令牌一次性/短时；生产不 seed 演示账号；用户/角色变更审计。
- 角色：`role:manage` 配置权限（内置角色安全边界：ADMIN 不获得业务写、R7 只读、R8 工单）；变更即时影响 `permissions` 与失效会话；禁止给自己/自己角色增加权限；DB 权威；空权限拒绝。
- 项目/实验区/成员：R5 `project:manage`；项目状态 ACTIVE/PAUSED/CLOSED；实验区 ACTIVE/PAUSED/DISABLED；成员/有效期/区集合；禁用/关闭校验在途资源；R7 读范围按项目；R8 无默认。R5 读业务范围待 TBD-02-15。
- 工单：R8 `ticket:request`；R5/R7 `ticket:approve`；审批非自审、R7 不授管理权限；工单生效即时合并权限；到期/撤销立即失效并撤销受影响会话；工单申请页只显示项目/区名称与可申请权限，不泄业务数据；审计申请/审批/拒绝/使用/到期。角色/resolver 需缓存失效与每请求权威检查（DB）。

### 7.6 通知与实时
- 事件 → Outbox → Worker：模板渲染（站内信/可选 SMTP/Webhook）；去重键 `(事件+接收人+模板)`；指数退避（1s/5s/30s/2m/10m，上限 5）→DLQ+告警；站内信写 `Notification`；失败不阻断主流程；关键安全通知标记高优先级并监控；已读/未读 API；用户偏好（B07 确认范围）。
- SSE：`GET /realtime/stream` 同源 Cookie 鉴权 + `data_scope` 过滤（项目/区/用户）；事件仅 `{type, entityType, entityId, seq, updatedAt}` 失效提示，不含敏感正文；每连接订阅集合在连接时校验，权限撤销时服务端主动断/重验；心跳注释保活；`Last-Event-ID` 不保证回放，重连先全量重取；断线前端降级轮询并显示"状态可能过期"；Nginx `proxy_buffering off`/长超时/HTTP2；连接数上限/监控。多实例用 PG LISTEN/NOTIFY（或可选 Redis Pub/Sub）广播。WebSocket 不在本版交付；若未来需双向，另立 ADR。

---

## 8. API 与前端演进

### 8.1 API 约定/端点（新增或变更；未列端点保持兼容）
- 既有 `/api/v1`、错误信封、无 422、`requestId`、分页/稳定排序不变；下表路径均相对 `/api/v1`（除特别注明）；新增字段/端点走 OpenAPI 3 + Zod；新增错误码：`IDEMPOTENCY_KEY_REQUIRED`、`IDEMPOTENCY_CONFLICT`、`IDEMPOTENCY_IN_PROGRESS`、`CSRF_TOKEN_INVALID`、`SESSION_REVOKED`、`TICKET_EXPIRED`、`ISOLATION_VIOLATION`、`UPLOAD_CHECKSUM_MISMATCH`、`UNSUPPORTED_MEDIA_TYPE`（HTTP 状态按语义 400/403/409/415/401，不新增 422；最终以 shared 常量登记）；新错误码须同步 D5 §7.9 登记，并给出与已登记 `E-*` 业务码（如幂等冲突 `E-IDEMP-001`）的一一映射，避免两套命名并存。
- 幂等：新写端点**要求** `Idempotency-Key`；既有写端点（`/actions`、`/alerts/:id`、设备写等）Phase 2 起前端全部发送，Server 兼容无键（行锁/状态机兜底），下一版收紧；GET/HEAD 不需要；`POST /auth/login`、`/auth/refresh`、`/auth/logout` 不使用业务幂等键。CSRF：Cookie 写需 `X-CSRF-Token`；Bearer 请求豁免但会话撤销仍生效。所有新端点声明响应 schema（2xx/4xx/5xx）。

| 方法与路径（新增/变更） | 权限/范围 | 用途 / 关键约束 | 幂等 |
|---|---|---|---|
| `POST /auth/refresh`；`POST /auth/logout`；`GET /auth/sessions`；`DELETE /auth/sessions/:id` | Cookie 会话/CSRF；本人会话；管理员经 `user:manage` 撤销 | 轮换/撤销/重用检测；登出撤销当前会话；审计 | refresh 不自带业务键；轮换原子 |
| `GET /scheduling/queue`；`PATCH /experiment-applications/:id/priority`；`POST /experiment-applications/:id/reschedule` | `experiment:read`(范围)/`experiment:schedule`；改期申请人或 R3 | 队列/等待原因/预约视图；优先级调整审计不抢占；改期→PENDING | 写端点要求键；调整/改期审计 |
| `POST /experiment-applications/:id/actions`（既有，增强） | 9 动作权限+范围；RESUME/FAIL 携带核实/接管/软件恢复信息 | 保留 9 动作；自动派发/步骤/停止/拒绝/超时接入；幂等头可选兼容 | 既有兼容；前端必带；审计 |
| `GET/POST /maintenance-records`；`POST /maintenance-records/:id/{start,complete,cancel}` | `device:write`；R4 辖区/R5 | 维护/停用登记、影响在途/预约、恢复确认；审计 | 写端点要求键 |
| `POST /interruptions/:id/takeover` | `experiment:field`；辖区 | 接管 STARTED/ENDED，冻结自动派发；不自动恢复 | 要求键 |
| `POST /assets/upload-intents`；`POST /assets/:id/complete`；`POST /assets/:id/versions`；`GET /assets/:id/download` | `asset:write`（范围）；读需实验/虚拟读+对象范围 | 上传/校验/版本/补录/短时下载；审计下载；不暴露内部路径 | 写端点要求键；下载 GET |
| `POST /exports`；`GET /exports`；`GET /exports/:id`；`GET /exports/:id/download` | `export:create`（范围）；本人/范围读 | 异步导出/进度/短时下载；导出记录；不锁定 | 创建要求键；下载审计 |
| `GET/POST /retention-policies`；`GET /retention-records`；`POST /retention-records/:id/disposition` | `retention:manage`；`ops:read` 可读 | 策略/到期/4 眼处置；合法保留；不自动删除 | 处置要求键；4 眼分离 |
| `/experiment-templates` 写；`/experiment-templates/:id/flow-versions`；`/flow-versions/:id/{publish,retire,clone}` | 读 `template:read`；写 `template:manage`；发布/停用 `template:publish` | DRAFT/发布不可变/单一 PUBLISHED/旧版保留；团队开放审批 | 写端点要求键 |
| `/users`、`/users/:id/{disable,reset-password,roles}`；`/roles`、`/permissions`；`/projects`、`/lab-areas`、`/projects/:id/members` | `user:read/manage`、`role:manage`、`project:manage`；读按范围 | 生命周期/角色/项目区成员；禁止自提权/最后管理员保护；即时撤销会话 | 写端点要求键 |
| `POST /access-tickets`；`GET /access-tickets`；`POST /access-tickets/:id/{approve,reject,revoke}` | `ticket:request`（R8 本人）；`ticket:approve`（R5/R7） | 工单全生命周期；非自审；白名单/TTL；到期撤销；审计 | 写端点要求键 |
| `/alerts` 读；`PATCH /alerts/:id`；`POST /alerts/:id/{assign,notes}`；`GET /alerts/:id` | `alerts:read` / `alerts:manage`；R4 只读（B07） | 指派/备注历史/关闭前置；×N 展示；通知 | 写端点要求键；备注追加 |
| `GET /notifications`；`POST /notifications/:id/read`；`POST /notifications/read-all`；`GET /realtime/stream` | 已登录本人；SSE 范围过滤 | Outbox 通知/未读；SSE 失效提示；断线降级 | 已读幂等（同态 200）；SSE GET |
| `POST /virtual-batches`；`GET /virtual-batches/:id`；`POST /virtual-batches/:id/{cancel,reruns}` | `virtual:read` / `virtual:manage`（R2） | 批次/重跑/取消/隔离校验；不产生实机派发；模拟器标识 | 写端点要求键 |
| `GET /audit-logs`；`GET /audit-logs/verify`；`POST /audit-exports`；`GET /audit-exports/:id` | `audit:read`；导出 `audit:export` | 审计查询（details 脱敏）、链校验、导出留痕 | 导出要求键 |
| `/ops/backups`；`/ops/upgrades`；`/ops/maintenance`；`GET /metrics`(内部) | `ops:read/manage`；metrics 内网/令牌 | 备份/升级/维护模式/指标；破坏性操作二次确认+理由；不公开外网 | 写端点要求键 |

> **IF-01 入站不在此表**：`POST /internal/if01/inbound`（若采用 REST profile）仅内网/服务账号/签名校验，不是用户 API；MQTT 同理。模拟器控制 API 仅 test/dev profile。API 端点最终以 OpenAPI 与 `packages/shared/src/api.ts` 登记为准。

### 8.2 前端页面与改造
- **新页面**：`/scheduling`（排队/优先级/预约/维护，R3 主用，R5/R6 读）；`/field`（R4 现场工作台：心跳/失联设备、步骤交接确认、接管、待核实/停止确认）；`/assets`（资料上传/下载/缺失补录/导出/留存）；`/templates`（模板/流程版本）；`/admin`（用户/角色/项目/实验区/成员/工单）；`/ops`（备份/升级/维护/监控入口）；`/history`（可选，历史回看；feature flag）。通知用顶栏抽屉+通知列表（不强制新页面）。
- **既有页面增强（不改路由、不回归）**：`/experiments/[id]`：步骤/现场反馈/派发/接管/停止确认/状态过期/资料下载/隔离标识；`/twin`：SSE 更新+降级轮询、过期/负责人、历史入口（若启用）；`/virtual`：创建/取消/重跑/隔离徽标/模拟器标识；`/operations`：告警指派/备注/×N、审计 details/校验/导出（用户只读保留/链接到 admin）；`/algorithms`：规则/算法关联与冻结提示（如适用）；`/dashboard`：排队/失联/待处理/导出等新 KPI 按权限收敛；`/devices`：维护入口/停用/恢复。
- **状态与权限**：前端仅 UX；后端强制；`data_scope` 加载失败/权限变化后重新拉取；SSE 失效提示→Query invalidate；断线降级轮询并提示"可能过期"；重连不发旧数据为权威；`allowedActions` 扩展新动作/自动推进不提供越权按钮；R4 接管/恢复需明确确认与理由；错误统一映射（409/403/429/503/幂等冲突）。
- **可访问性**：新表格/表单 label、`aria-describedby`、键盘焦点、告警/步骤时间线语义、颜色+文字双编码、对比度、390 布局、读屏测试；新页面纳入 axe E2E；既有页面回归 1440/390、0 console/CSP error；CSP nonce 改造需验证无 inline violation。
- **兼容**：现有 9 业务页+登录保持 200；`/operations` 旧 tabs/深链不破；旧 API 响应兼容（新增字段可忽略）；feature flag 未启用时导航不显示新入口；旧演示账号/权限仍可登录（新 role 允许）。

---

## 9. 安全增量

| 控制/威胁 | Phase 2 目标措施 | 验证/边界 |
|---|---|---|
| 会话/令牌（CR-12） | access 15m + refresh 8h 轮换/重用检测；`auth_session`/tokenVersion；登出/停用/改密/角色/权限/工单到期撤销；旧 Bearer 同样校验；JWT secret 轮换使全部会话失效；Cookie HttpOnly/Secure/SameSite；CSRF token 绑定会话（Origin+Header） | 会话重放/撤销/CSRF/多标签/时钟；MFA/SSO/锁定待 B12 |
| 越权/数据范围（CR-05） | DB 权威+有效 `user_role`/`project_member`/ticket 求交；`data_scope` 在查询、下载、导出、统计、SSE、审计统一；R7 只读、R8 无工单无数据；禁止自提权；票据权限白名单；跨项目/跨区 403+审计 | 8 角色矩阵、IDOR、跨项目、过期/撤销工单；R5 读边界 TBD |
| CSRF/浏览器（CR-18/17） | 双重提交 token+Origin+SameSite；Bearer 豁免；CSP nonce（脚本；样式 unsafe-inline 逐步收敛）；HSTS 仅 TLS、XFO/nosniff/Referrer/Permissions；Nginx 安全头；`/docs` 生产关闭/受限 | Cookie 写无 token 403、合法通过；CSP 0 violation；不宣称通过渗透 |
| 审计（CR-13） | 登录成功/失败/刷新/登出/403/导出/下载/角色/工单/幂等重放等入审计；hash 链+seq+DB 触发器/函数；`lab_app` 只 INSERT/SELECT；`lab_audit_ro` 只读；外部摘要/导出锚定；审计导出审计；PII 脱敏 | 篡改探针、链校验、失败回滚；DB owner/主机管理员仍可改——非绝对；DBA 角色开通为前置 |
| 幂等/重放 | DB `idempotency_record`；键 scoped actor；哈希不符 409；并发 409；重放前权限复核；30 天 TTL 清理；动作/派发使用业务键不混用 | 重放/并发/越权/过期；与行锁/状态机互补 |
| 文件/上传/MinIO | 私有桶、无匿名访问；短时预签名/服务端代理；对象 key 随机化/防路径穿越；类型/大小/魔数校验；SHA-256；上传/下载/补录审计；ZIP 打包防炸弹/限大小；病毒扫描视 B05 加 ClamAV 或接受风险 | 篡改/伪类型/超大/越权下载；MinIO 凭据独立 |
| SSE/Web | 同源 Cookie+连接时/事件时 data_scope 过滤；不推送敏感正文；撤销/过期断开；连接数/超时/心跳；代理不缓冲；CSP connect-src 'self'；不把 SSE 当授权通道 | 越权订阅/跨用户事件/断线重连；与轮询一致性 |
| Redis/队列 | 可选 Redis 仅内网/密码/ACL/禁危险命令/非权威；不可用时 DB 旁路/限流降级/重登；多实例限流启用 Redis 或 Nginx 边缘限流（`TRUST_PROXY` 仅受信代理）；登录按 IP+账号双限，无失败锁定待 B12 | 故障注入：Redis down 不影响主流程；限流不绕过 |
| 密钥/供应链 | `.env` 不入镜像/Git；`secrets/` 只读文件 600；JWT/DB/MinIO/SMTP/Webhook/备份/TLS 分离；90 天或事件轮换；SBOM（CycloneDX）/许可/CVE 扫描；离线镜像 tar+SHA-256；非 root/最小镜像/只读文件系统（可行时） | 镜像扫描/密钥轮换演练；漏洞扫描工具链待 B05 |
| 导出/隐私 | 导出按范围+审计；导出包清单/校验和；PII 字段默认掩码（联系方式等），原始导出需 `audit:export`/审批与审计；不限制合法导出、不设 DRM/到期失效；备份加密；数据不训练/不外发 | 导出探针/脱敏审核；合同 6.3/6.4 边界 |

**安全残余/诚实声明**：不承诺通过等保/密评、渗透测试、WAF、BGP/HA；哈希链/DB 角色降低篡改面，但 DB owner/主机管理员/云平台仍可能修改，需外部锚定+流程；真实 IF-01 的 mTLS/HMAC/网络 ACL 需现场联调验证。

---

## 10. 部署、运维与容量

- **Compose 目标服务**：`db`、`api`、`web`、`worker`、`worker-virtual`、`minio` 为 Phase 2 core（本地开发可仅 API/Web/DB，Worker 单独 `pnpm dev:worker`）；`nginx`（`edge` profile，生产/测试 TLS 反代）；`prometheus`/`grafana`（`ops` profile）；`redis`（可选）；`test` 独立 PG/MinIO。容器非 root、资源限额、健康检查；`depends_on` 健康顺序；`BIND_HOST` 默认 127，生产只发布 Nginx 443/80；MinIO/Prometheus 不对外。数据卷：`lab_pgdata`、`lab_assets`（迁移期只读兼容）、`lab_minio_data`、`lab_prom_data`、`lab_grafana_data`；备份介质异机/离线。
- **Nginx/TLS**：TLS 1.2+/1.3，80→443，HSTS 仅 HTTPS（含子域策略待 B05），CSP（Next nonce/兼容）、XFO/nosniff/Referrer/Permissions；`/api/v1` 反代 API、其余 Web；`/realtime/stream` 关闭缓冲/长超时；上传 `client_max_body_size`/超时；登录/全局边缘限流；`/docs` 生产关闭/仅管理网；`/metrics` 内网；`TRUST_PROXY` 限 Nginx 跳数；`COOKIE_SECURE=true`、CORS 精确域名。本地无域名可用自签证书/HTTP 演示，但不得宣称生产 TLS。
- **监控**：Prometheus 抓 `/metrics`（API/Worker/Worker-Virtual/DB exporter/MinIO/Node 可选）；Grafana 看板（调度 tick/队列等待、Outbox lag、DLQ、派发超时/停止未确认、失联设备、心跳 age、状态过期、作业耗时/失败、MinIO/DB/磁盘、SSE 连接、备份状态）；规则告警（scheduler 不 tick、outbox lag、DLQ>0、lost>0、stop unconfirmed、backup failed、MinIO/DB down、磁盘>85%）；告警送 R5/值班（B07/B11）；监控自身 down 由外部/人工巡检/`/health` 兜底。pino 结构化日志 + requestId/traceId；日志保留待 B11；可接 Loki 但非必需。
- **备份/恢复**：对象=PG（`pg_dump -Fc` 或物理+WAL，待 B11）+ MinIO（`mc mirror`/版本快照+清单）+ 配置/Compose/迁移文件/镜像 tag/密钥引用（密钥独立保管）；每日+变更前；加密（age/GPG/openssl，工具链 B05）+ SHA-256 manifest；`BackupRecord` 状态/校验/失败告警。恢复：进入维护/停写→停 Worker/入口→校验备份→恢复 PG（核对迁移版本）→恢复 MinIO→恢复配置→启动→对账（记录数/对象哈希/事件/在途/审计链）→R4/R5/R6 确认→重开；**不重放动作命令**；恢复失败保持停写/回退；每季度/上线前演练，初版 P2 只做内部演练不宣称 AC-07/QM-05/06。
- **升级/回退**：维护窗口通知→备份→验证环境演练→expand 迁移→部署新镜像→冒烟/抽查（历史/资料/在途）→开放；旧镜像/旧配置/备份保留；回退按演练脚本/反向迁移/备份恢复，恢复后核对；`UpgradeRecord`；破坏性迁移延迟一版；回退到 Phase 1 认证镜像时须轮换 JWT secret 使已撤销 token 全部失效，不能把旧 8h JWT 重新放行。
- **密钥/供应链**：`.env` 仅本地演示/不入库；生产 Docker secrets/只读文件（600）注入；密钥清单/轮换/泄露应急 runbook；`setup-env` 扩展生成 MinIO/DB 角色/备份密钥（不打印、不提交）；SBOM（pnpm CycloneDX/镜像清单）、许可、CVE 扫描、离线镜像 tar+sha256；无付费/联网许可；依赖锁定 pnpm-lock。
- **多实例/容量**：Phase 2 基线单节点；API 尽量无状态（会话 DB，SSE 可多实例经 PG NOTIFY/可选 Redis）；Scheduler 用 per-area advisory lock；Worker 租约/`SKIP LOCKED`；若需多 API 实例，启用 Redis 限流/缓存并做 SSE 扇出压测；队列/DB 连接/磁盘/MinIO 容量指标；压测前备份；扩容须评估 QM，不把单机演示当容量承诺；HA/读副本/分区留 Phase 3。

---

## 11. 测试、CI 与 D3 映射

| 层 | 工具/范围 | 门禁/证据 |
|---|---|---|
| 单元 | Vitest：状态机/调度排序/权限 resolver/data_scope/幂等哈希/审计链/模拟器状态机/加密/导出 manifest | 每次 CI；关键分支覆盖；不依赖 DB |
| API 集成 | 真实独立 PG + MinIO + Worker/模拟器；`app.inject`；并发/越权/回滚/约束 | 必须起 DB；DB 不可用=失败（关闭 CR-22 跳过）；迁移后运行 |
| 契约 | IF-01 12 类消息 JSON Schema/Zod、OpenAPI 响应/错误、前端 DTO；未知字段/重复/乱序 | 契约测试必过；schema diff 报告 |
| 模拟器/故障注入 | 断网/心跳丢失/重复/迟到/受理超时/拒绝/停止未确认/安全联锁/快照差异/时钟偏差；虚拟失败/超时/取消 | TC-R-001/002/006/008/009、AC-04；无重复动作 |
| 迁移 | 新库 deploy+seed；P1 快照→P2 升级；回填校验、约束失败/回滚/恢复 | `migrate diff` 无漂移；差异/回滚报告 |
| E2E（Playwright） | 6 角色关键路径 + R7/R8 工单；调度→派发→步骤/交接→完成/取消；告警×N/备注；资料/导出；虚拟/重跑；历史（启用时）；1440/390、0 console/CSP；截图/trace | 脚本/trace/截图入库或 CI 制品；不靠临时脚本（CR-28） |
| Web 单测 | Vitest+RTL：权限/表单/状态映射/SSE 降级/错误映射/可访问性组件 | 每次 CI；关键交互覆盖 |
| 安全 | 会话撤销/重放/CSRF/IDOR/跨项目/工单过期/审计篡改/上传越权/OpenAPI/SSE 订阅；无密钥泄露 | 探针与 CI；渗透/等保不在本版 |
| 性能/容量 | k6/Locust（或等价）：调度争用/重复 tick、队列等待、派发/停止超时、虚拟并发、导出、SSE 连接；阶梯/稳定 | 报告 + 监控；目标用 B04，不称 QM 达标 |
| 可访问性 | axe-core/Playwright + 键盘/读屏/对比度/缩放/390；人工抽查 | 新/改页面 serious/critical=0；既有页面不回归（CR-19） |

**CI 目标流程**：`install --frozen-lockfile` → shared build/typecheck/lint → 起独立 PG/MinIO/Worker/Virtual Worker/Simulator → `migrate deploy` + seed v2 → API 单测/集成/契约/并发/迁移/安全 → Web 单测 → Playwright E2E（含 a11y）→ 构建镜像/离线包/SBOM → 归档证据。CI 可用 GitHub Actions 或自托管 runner；离线交付另提供 `pnpm ci`/容器内等价命令。测试数据隔离：每 run 独立 DB/桶/前缀或事务回滚；并行时独立 schema；测试结束清理并校验无残留；不得连生产。证据：JUnit/HTML 报告、Playwright trace/screenshot、性能/axe/迁移/备份报告统一存 `artifacts/` 或 CI 制品并在验收材料索引。

**D3 QM / AC 对应（预演，不等于合同验收）**：`P2-AC-01→AC-02/QM-01/02 部分`；`P2-AC-02→AC-03/TC-R-001/002/008/009/QM-03`；`P2-AC-03→AC-01/TC-A-01-01～03`（模拟器预演，真实待 B01）；`P2-AC-04→AC-04/TC-A-04-01/02/TC-S-008`；`P2-AC-05→AC-05/TC-R-005/TC-I-009`；`P2-AC-06→TC-S-001～004/TC-F 用户/权限`；`P2-AC-07→TC-F 告警/TC-S 越权`；`P2-AC-08→TC-S-001～007`；`P2-AC-10→TC-P-002/003/004/005（内部目标）、TC-R-001～009、TC-S-008/009`；`P2-AC-11→TC-R-010/011/012、TC-U-004 初版`。**QM-01/02/04/05/06/07 正式达标及 AC-06/07 完整验收留 P3/P4**；P2 只提供 D3 §6.3 要求的单区预演证据与差距清单。

---

## 12. 2A–2D 依赖与实施顺序

```text
M2.0 就绪：规格/P0默认接受、迁移方案、测试环境、DB角色/MinIO/自签TLS、Phase1 回归基线
   │
2A：数据约束/迁移基线 ──► Scheduler/Worker ──► 预约/维护/改期/重排 ──► 调度 API/UI
   │                         └──────────────┬──────────────┘
   ▼                                        ▼
2B：心跳/事件 ──► 失联/HELD/过期 ──► IF-01 Port/模拟器 ──► 派发/停止/步骤/交接/接管
   ├─ 并行：虚拟 Worker/隔离/重跑（独立队列，依赖数据/约束）──► 虚拟 API/UI
   └─ 并行：MinIO 上传/校验 ──► 报告/导出/留存
   │
2C：模板/流程 ──► 用户/角色/项目区/data_scope ──► R7/R8 工单
   ├─ 会话/CSRF ──► 幂等/审计链/OpenAPI ──► 告警增强/通知/SSE
   └─ Nginx/TLS/监控 ──► 备份/升级/密钥/SBOM（可与安全并行）
   │
2D：独立测试库/CI + 单测/契约/故障注入 + Playwright + Web 单测/a11y/压测 + 迁移/备份演练 + P2 验收材料
   └─ G 可选：历史回看（仅在 IF-01 事件/布局/审计记录完整且 2D 核心门禁通过后；否则顺延 Phase 3）
```

依赖规则：2B 的派发/步骤依赖 2A 的预约/资源/单活跃；2B 虚拟/资料可与现场并行；2C 的权限/会话是 R7/R8、工单、审计导出、SSE 的前置；2D 从 2A 起持续建设，不等到最后；`T2-13` 数据基线与 `T2-38` 测试环境先行；P0 阻塞项不阻止模拟器/离线/单机开发，但阻塞相应验收声明；历史回看不阻塞 M2.1–M2.4 核心。详见 03-tasks §3 门禁。

---

## 13. 风险、技术债与回退

| 风险/债 | 影响 | 缓解/回退 |
|---|---|---|
| 范围过大（25 FR/43 任务） | 2B 阻塞、质量下降 | 2A→2D 增量；P1 分批/顺延书面化；模拟器先行；历史可选；不承诺日期/人日 |
| P0 未确认（B01–B17） | 真实集成/验收返工 | 默认假设显式标注；Port/Adapter；真实模式默认关；P0 变更走 SDD/合同变更 |
| 真实 IF-01/设备不可用 | AC-01/03/04 真实验收无法完成 | 模拟器+契约+故障注入；真实验收另设门禁；不伪造真实证据 |
| DB 约束/回填/审计链/DB 角色迁移失败 | 升级阻断/回滚复杂 | expand-contract、预检/备份、迁移测试/演练、角色 provision 清单；无自动 down，回退按备份/反向 SQL；回退轮换 JWT |
| 调度并发/HELD/预约边界 | 超卖/误释放/重复动作 | DB 约束+行锁+advisory lock+部分唯一+状态机；并发/故障注入；HELD 独立 `resource_hold`；对账 |
| MinIO/Worker/Nginx/监控增加运维面 | 交付/备份/排障复杂 | 单节点基线；profile 分启；健康/指标/runbook；备份含 MinIO；Redis/BullMQ 非必需；不宣称 HA |
| SSE 连接/多实例/Nginx 缓冲 | 延迟、漏推送、连接耗尽 | 失效提示+REST 补拉+轮询降级；Nginx 配置；连接上限/监控；PG NOTIFY/可选 Redis；不承诺事件回放 |
| 短 TTL/刷新竞态 | 用户被登出/重试风暴 | 轮换容错/短暂重叠（按 P0）、前端单飞刷新、审计/告警；旧 Bearer 兼容期说明；回退风险见上 |
| R7/R8/工单矩阵未定 | 越权或流程不可用 | 默认最小（R7 只读、R8 无数据），白名单/TTL/非自审；待 B08；不把目标矩阵当已批准 |
| 虚拟/实机隔离疏漏 | S1 安全/合同风险 | 独立进程/凭据/队列/网络、无 IF-01 客户端、出口校验、隔离审计、专项测试；越界=阻断+告警 |
| 审计"绝对防篡改"误解 | 合规表述风险 | 明确 tamper-evident 非绝对；应用角色不可改、哈希链+外部摘要+低权只读；DB owner/主机风险披露 |
| 历史回看依赖/时点 | 2D 尾延期 | 独立可选任务；前置事件/布局/审计；若不满足顺延 Phase 3，不阻塞核心 |
| 文档/契约漂移 | 验收争议 | 先改规格/ADR/D5/D7/D8 再实现；OpenAPI/shared 契约测试；评审回写 |

**回退原则**：新功能开关默认关/可关；迁移保留旧列/旧读路径；本地 `file://` 报告兼容读保留一个兼容期；Redis/监控/SSE 故障可降级；回退镜像需验证旧 Prisma schema 兼容（expand 阶段可回退，contract 后需恢复备份）；回退后撤销旧会话（轮换 JWT secret）、重新基线冒烟、核对在途与资料哈希、记录 UpgradeRecord/Incident；不自动重放动作；回退不意味着已交付验收。

---

## 14. 追溯（FR → 架构/ADR → 任务/验证）

下表 `FR-xx` 均指 `P2-FR-xx`；完整验收/不变量见 01-requirements §5–§8。

| 需求组 | 架构落位 | 任务（03） | 主要验证 |
|---|---|---|---|
| FR-01/02/03/22 | §4、§5.1、ADR-P2-01/02/03/14 | T2-01/13/15/16/17 | 并发争用、排他约束、重排/维护、迁移 |
| FR-04/05/06/07 | §5.2、§6、ADR-P2-03/04/05 | T2-02/03/18–23 | 模拟器故障注入、回执/停止/交接/接管、E2E |
| FR-08/09 | §7.1、ADR-P2-06 | T2-04/24/25 | 虚拟批次/隔离/重跑、越权探针 |
| FR-10/11 | §7.2、ADR-P2-07/14 | T2-05/26/27 | MinIO 上传/校验/下载、导出/留存演练 |
| FR-12/13/14/15 | §7.4/7.5、ADR-P2-11/12 | T2-06/07/28–31 | 模板发布、8 角色/范围/工单、会话撤销 |
| FR-16/17 | §7.3/7.6、ADR-P2-08 | T2-08/10/32/34 | Outbox/DLQ/SSE、×N/指派/备注/关闭 |
| FR-18/19/20/21 | §9、ADR-P2-09/10/11/13 | T2-09/33/35/36/37/42 | 会话/幂等/审计篡改/CSRF/OpenAPI 契约、CSP/HSTS |
| FR-23 | §4、§7.2、ADR-P2-14 | T2-14（可选） | 只读回放/布局版本/缺数据；未达门禁顺延 |
| FR-24 | §11、ADR-P2-15 | T2-11/38–41 | CI/独立库/契约/E2E/Web/a11y/压测 |
| FR-25 | §10、ADR-P2-16 | T2-12/42/43 | Nginx/TLS/监控/备份恢复/升级/SBOM |

> 每个 P2-FR 的完整 AC/INV 见 01-requirements §5–§8；任务与证据见 03-tasks §2/§5；D3 映射见 §11 与 01-requirements §9。

---

## 15. 变更记录

| 版本 | 日期 | 修订人 | 内容 | 状态 |
|---|---|---|---|---|
| 1.1-draft（实施回写，待审核） | 2026-12-23 | 实施回写（待 Lead 审核） | 新增 §16 实施对照（as-built 组件、目标偏差、当前验证）；更新抬头状态/日期与基线说明；不改变 FR/ADR/验收口径 | 待审核 — 部分实现，未完成 |
| 1.1-draft | 2026-12-22 | 乙方开发组（Lead 评审修订） | 评审修订：HELD 纳入预约排他谓词；明确可空列唯一索引（NULLS NOT DISTINCT）；补 DispatchTask 发送租约/崩溃对账；修正 StepRecord 7 态；错误码与 D2 ADR 偏差/回写说明；不改变范围/ADR 数/表数 | **Draft — Target Architecture；未实现** |
| 1.0-draft | 2026-12-22 | 乙方开发组（Phase 2 SDD 规格准备） | 目标架构：2A–2D 容器/边界；16 ADR；12 新表+现有表演进/约束/迁移；调度/心跳/IF-01 12 消息/虚拟/资料/告警/用户/通知；API/前端；安全/部署/测试/依赖/风险/回退/追溯；明确未实现与 P0 待确认 | **Draft — Target Architecture；未实现** |

> 实现前须经架构评审并关闭/接受 P0 阻塞；实现中若偏离本文件（协议、表、队列、SSE、权限矩阵等），先补 ADR 与 01/03 回写，再改代码；禁止以 Draft 规格作为"已实现"证据。

---

## 16. 实施对照回写（as-built，2026-12-23，待审核）

> 仅登记实际实现与目标架构的差异，供 Lead 评审；不改变 01 的验收口径，详细提交与证据见 [04-implementation-log.md](./04-implementation-log.md)。

### 16.1 已存在的实际组件
- **迁移/数据**：`20261222191500_phase2_expand` 后共 52 张业务表、8 角色、31 权限、80 授权；资源预约 GiST 排他（RESERVED/ACTIVE/HELD）、dispatch 活动唯一限定 `action='DISPATCH'`、Outbox/幂等/会话/工单/成员等支撑表；`verify:empty-migrate` PASS。
- **调度/Worker**：`services/scheduler.ts`（优先级→plannedStartAt→enqueuedAt→id；advisory lock；RESERVED 设备预约；等待原因）；`lib/outbox.ts`（PENDING→PROCESSING→PUBLISHED、retry、DEAD_LETTER）；`apps/worker/src/main.ts` 每 tick 调 scheduler、Outbox、link sweeper、session/idempotency cleanup、ticket expiry、audit chain worker；`WORKER_IF01_SIMULATOR=1` 时可启用内存模拟器派发。
- **维护/改期/中断**：`/scheduling/queue|tick`、优先级、reschedule、`/maintenance-records`；`services/experiment-interruption.ts` 共享中断事务（申请/RUN INTERRUPTED、资源 HELD、InterruptionRecord、verificationRequired）；`services/link-sweeper.ts`；`experiment-recovery-confirm` API；M06 FAILED 与 M10 TRIGGERED 自动中断；RUNNING 恢复链路包含 R4 recovery-confirm → RESUME。
- **IF-01**：`services/if01/simulator.ts` 内存模拟器；`routes/if01-internal.ts` `/internal/if01/inbound` 服务令牌；`services/field-ingestion.ts` 幂等 FieldEvent 与 M01/M02/M05–M12 投影；`services/dispatch-sender.ts` M04 发送租约/重试上限；`services/experiment-interruption.ts` 联动。
- **权限/数据范围**：`lib/data-scope.ts`（ALL/PROJECT/LAB_AREA/OWN/NONE；user_role/工单/项目成员有效期求交）；申请/设备/告警/孪生/Dashboard scope；用户/角色/项目/实验区/成员/工单管理 API；工单到期清理。
- **安全/审计**：`auth_session`+refresh 轮换/TTL/idle、CSRF 双提交、登出/改密/改角色/停用撤销、会话列表/撤销 API；`lib/audit-chain.ts`+`services/audit-chain-worker.ts`+verify/backfill CLI/API/CSV 导出；`plugins/idempotency.ts`（opt-in Idempotency-Key，成功快照重放、相异/进行中 409、重放前会话复核）；`services/session-cleanup.ts`、`ticket-expiry.ts`。
- **数字孪生实时仿真（2026-12-23 新增，用户硬要求）**：`services/twin-simulation.ts` 纯函数虚拟时钟推演（只读、不写库）：取最新排期日、推演申请状态/步骤进度、队列排序与等待原因、事件时间线、设备/工位/共享区排他占用（INTERRUPTED→HELD）与指标/调度规则/边界；`GET /api/v1/twin/simulation?labAreaId&at`（device:read + canReadLabArea，at 越界夹取）；`/twin/screen` 可视化大屏（区域切换、虚拟时钟、播放/暂停/重置/循环/60·300·900×倍速/全屏、KPI、队列、`TwinMapSvg`、时间轴、执行/事件面板、调度说明）；默认 1s tick 客户端轮询，**可选 SSE 实时推送** `GET /api/v1/twin/simulation/stream`（text/event-stream：首帧立即推送，之后每 tick 按 speed 推送 snapshot；loop/断开清理；大屏开关启用后 EventSource 替代轮询，失败回落轮询）；旧 `/twin` 标注为资源实况·15s 并链接大屏。
- **前端/CI**：新增 `/scheduling` 页面与 `/twin/screen`；`web/src/lib/api.ts` 自动携带 CSRF；CI 有独立 PostgreSQL、migrate/seed/typecheck/lint/test、空库验证、审计链回填/校验步骤（GitHub 上未实跑）。
- **当前验证**：API 测试 **212/212**（43 个测试文件）；`pnpm typecheck`、`pnpm lint`、`pnpm --filter @lab/web build`（含 `/twin/screen`、`/workbench`、`/scheduling`、`/experiments/[id]`、`/operations`）、`pnpm verify:empty-migrate` 通过；`pnpm e2e:twin`（Chrome headless，隔离 Web :3100 + API :4100）通过：虚拟时钟 tick / pause / 拖动滑块 / resume、SSE、390×844 视口 `scrollWidth=390` 无横向溢出、`ariaSnapshot` 5 项可访问性断言与 Enter 键盘暂停通过、console/page error 均为 0、截图 `artifacts/twin-screen-e2e.png` 与 `artifacts/twin-screen-e2e-390.png`；`pnpm e2e:workbench`、`pnpm e2e:scheduling`、`pnpm e2e:experiment`（operator，Chrome headless）通过；`pnpm e2e:operations`（admin+implementer，Chrome headless）通过：真实工单创建→UI 通过→撤销，项目与成员/后台任务/数据一致性对账（5 规则/检查 68/ERROR 0/WARN 0/INFO 0/5 规则一致）可见、console/page error 0、截图 artifacts/operations-tickets/projects/worker/consistency-e2e.png；`pnpm e2e:delivery`（生产交付文案巡检）PASS：登录页/概览/后台任务/数据对账/工作台/排期/虚拟评测/孪生地图/实验列表/404 未检出脚手架、演示、内部文档、API 或数据库术语，登录页无演示账号或快捷填充，console/page error 0；Phase 2 读路径后新增 `phase2-resource-read-model.test.ts`（2）通过；Phase 3 后新增 `phase2-b06-shared-cache-cleanup.test.ts`（1）通过、`verify:empty-migrate` 在 seed 更新后 PASS；Phase 1/2/3 后审计链 `backfill:audit-chain`/`verify:audit-chain` 通过（最终时点 total=6458、hashed=6458、unhashed=0、headOk=true）；开发库审计链曾回填 1423 条并 verify valid（测试清理审计行后需重新 `backfill:audit-chain`）。

### 16.2 与目标架构的偏差 / 未完成（待评审）
- **真实 IF-01 不存在**：模拟器为进程内内存实现，无真实协议/传输/独立模拟器服务；`WORKER_IF01_SIMULATOR` 默认关闭；M03 等消息未实现；不能声称现场联调。
- **审计链为异步追加而非 DB 触发器**：未实现 DB 角色级防篡改/低权只读账号/历史回填强制校验；Worker 追加有 advisory lock，测试或删除审计行可导致链断裂，需 `backfill:audit-chain` 重建。
- **幂等为 opt-in**：无 `Idempotency-Key` 的旧客户端仍放行；重放前已做会话校验但未做路由级权限复核；无 Web 发送键、无并发/跨用户/过期完整专项。
- **管理 UI/E2E 未实现**：`/field` 现场工作台、`/admin`、会话管理 UI、工单审批 UI 均未建立；仅有 twin/screen Chrome headless 冒烟 E2E（含 390×844 无横向溢出检查），无完整调度 E2E/a11y 证据；现有 T2-17 `/scheduling` 页也缺 E2E/a11y。
- **数字孪生仿真边界**：当前为**虚拟时钟调度推演**，输入为平台排期/预约/流程/布局，不是现场遥测镜像；`SCHEDULED/RUNNING` 超过计划结束按“仿真完成”显示，不写回真实状态；默认 1s 客户端轮询，可选 SSE 推送经真实 HTTP 集成测试与浏览器 E2E 验证（09:40→09:50 后暂停稳定），未实现 WebSocket；已通过 Chrome headless 冒烟 E2E（含 390px 无横向溢出、ariaSnapshot 5 项与 Enter 键盘暂停；console/page error 均为 0，截图 `artifacts/twin-screen-e2e.png` / `-390.png`），仍无完整视觉回归/读屏全流程、历史回放、故障/多场景注入；真实 IF-01 现场接入按用户口径暂缓。
- **2A 缺口**：按 `shared_region.capacity` 自动分配 slot/满额触发、worker 真实 heartbeat/存活告警（已提供只读 `GET /ops/worker-status` 积压指标，但未引入 heartbeat 表）、完整 D5 字段字典、回滚演练未做。
- **2D 缺口**：MinIO、资料/导出/留存、虚拟执行、模板/通知/告警增强/运维基线未实现；CI 未包含 E2E/契约/并发/性能套件与制品。

### 16.3 业务主线收口建议（2026-12-23 用户反馈，待评审）

> 用户反馈“业务逻辑混乱、功能过于简单”。业务语言说明见 [业务全景与主流程（工作稿）](../../docs/09-业务全景与主流程.md)。

- **单一主线**：`申请草稿 → 提交待排期 → 运营排期/预约资源 → 已排期待开工 → 执行中（步骤推进/交接/异常） → 完成/异常中断/取消 → 报告归档`。`PENDING` 在 UI 文案应理解为“待排期”，`SCHEDULED` 才是“已排期待开工”。
- **单一事实来源**：申请状态以 `ExperimentApplication.status` 为权威；队列/排序/等待原因是 `PENDING` 申请的读模型；资源时间占用以 `ResourceReservation` 为权威；步骤以 `StepRecord` 为权威；数字孪生大屏读取同一调度读模型；接口返回允许动作，前端不自行猜状态。
- **当前体验问题**：状态语义混用；设备/工位/共享区状态、预约表、队列记录多源并存；Phase 1 手工状态动作与 Phase 2 自动排期/改排未在 UI 解释“谁在什么时候做什么”；用户/项目/成员/工单等能力多为 API 未露出；实验详情缺步骤化工作台与资源预约日历。
- **建议优先级（未改变现有 T2 编号/验收口径）**：统一状态语义 → 角色工作台（我的待办）→ 调度中心/资源预约日历（与数字孪生大屏同源）→ 实验执行工作台 → 管理页面。
- **定性**：这是产品/UI 重构方向，待评审后拆任务；不宣称已经完成业务收口。

**第一版进展（2026-12-23，`198311e` / `460cc56` / `c631cc5` / `7575649` / `8b12aab` / `d921b9c` / `d9b8a7f` / `f015075` / `4dbf0f6`）**：B-01 已落地 `PENDING=待排期` 文案与 `EXPERIMENT_STAGE_GUIDE`；B-02 已落地 `/workbench` 角色工作台；B-03 已落地 `/scheduling` 资源预约日历；B-04 已落地实验执行工作台；B-05 已落地 `/operations` 管理治理入口第一版；B-06 已落地第一版：权威矩阵与分阶段迁移计划（`docs/10`）、`GET /api/v1/ops/data-consistency`、`/operations?tab=consistency`、START 队列收敛；Phase 1 历史队列清理已执行（3 条 → CANCELLED + 3 条审计，对账 5/5 一致；`docs/11` §8/§9）；Phase 2 第一切面（读路径）已落地（`docs/10` §9）；**Phase 3 已执行**：剩余写路径/占用保护/维护判定切到 ACTIVE/HELD 预约权威，`START`/`freeResources` 停写 `occupantCount/currentRunIds`，seed 同步，旧缓存 4 条清零 + 4 条审计；`phase2-b06-shared-cache-cleanup.test.ts` 通过（`docs/10` §10）；Phase 4 字段/列删除与 capacity 自动分配仍未执行。

**评审待确认的架构决策**：接受"异步审计链 Worker"作为 T2-36 现状还是必须补 DB 触发器；是否将幂等强制化并补权限复核；是否把 `WORKER_LINK_SWEEP` 默认开启（会把无心跳种子设备标 LOST）写入运行手册；是否接受内存模拟器作为 2B 当前唯一联调实现直至真实 Adapter；数字孪生仿真默认虚拟时钟 1s 轮询 + 可选 SSE（是否将 SSE 设为默认、WebSocket/真实遥测后续再定）。
