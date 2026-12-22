# Phase 1 Task Allocation & Tracking

| 项目 | 内容 |
|---|---|
| Document ID | `SPEC-P1-TASKS` |
| SDD Level | Tasks（任务分配与跟踪 / WHO & WHEN） |
| Version | 1.0 |
| Date | 2026-12-22 |
| Status | **Phase 1 任务全部完成（44/44）**；Phase 2+ 为计划（未开始） |
| Owner | 乙方开发组（lead 维护；backend-dev / frontend-dev / arch-writer / reviewer / code-reviewer 执行与复核） |
| 输入 | [01-requirements.md](./01-requirements.md)、[02-architecture.md](./02-architecture.md)、D4、D7 V0.2、D8 V0.3 |
| 使用方式 | 本文件是 Phase 1 的**执行台账**：任务 ID 稳定、可回链需求/架构/测试/评审；完成以证据为准，不以口头声明为准 |

---

## 1. 任务规则

| 规则 | 约定 |
|---|---|
| 任务 ID | `T<phase>-<nn>`（如 `T1-01`）；Phase 2 用 `T2-xx`；不重用、不删除，废弃标记 `[~]` 并说明 |
| 状态 | `[x]` Done（证据齐备）｜`[ ]` Planned｜`[~]` Deferred/Cancelled（写明原因与去向）｜`[!]` Blocked（写明阻塞项/责任方） |
| 依赖 | 任务开始前其 `Depends` 必须完成或有明确并行依据；跨人共享文件由 lead 协调写范围（本轮 backend/frontend/shared/root 分属不同 owner） |
| 验收/证据 | 每项任务必须有可复核证据：测试名/数量、脚本结果、文件/路径、评审编号（CR/RV）、或独立验证记录 |
| DoR（开始前） | 需求 ID 明确；验收可执行；依赖/契约/数据就绪；安全与权限影响已评估；测试策略明确 |
| DoD（完成时） | 实现 + 错误/权限/审计处理；自动化或独立验证；文档/SDD 同步；评审无未关闭的阻断/重要项；任务状态与证据更新 |
| 变更 | 新增任务写在本文件并回链需求；范围外需求先改 `01-requirements.md`；合同范围变化按合同变更条款；P2 事项只进入 §5 待办，不混入 Phase 1 完成项 |
| 证据不夸大 | 临时浏览器回归（脚本/截图在临时目录，未入库）必须标注"临时/未入库"；`verify-api`/`smoke` 写后需恢复种子（见 §4） |

---

## 2. 分期与当前状态

| 期 | 目标 | 任务范围 | 状态 |
|---|---|---|---|
| **Phase 1** | 工程底座与核心纵向切片 | `T1-01～T1-44`（本文件 §3） | **完成（44/44）**；D8 V0.3 无遗留重要项 |
| Phase 2 | 核心业务闭环与现场/虚拟集成 | `T2-xx`（§5 摘要） | 计划中（待 P0 确认 + Phase 1 收尾后启动） |
| Phase 3 | 多区规模化、历史回看与验收 | 里程碑 M3-x（§6） | 计划中 |
| Phase 4 | 质保运营与退出 | 里程碑 M4-x（§6） | 计划中 |

**Phase 1 完成定义**：44 项任务 Done；AC-P1-01～09 通过；D8 V0.3 无遗留重要项；D6 V1.5（RV-24～31 全关闭）；D7 V0.2；本 spec 与本文件回写；git 提交完成。**不等于**合同 P0/P2 验收或生产就绪（见 §4.2）。

---

## 3. Phase 1 任务清单（全部完成）

> 执行人：`lead`（架构/集成/文档/安全/最终验证）、`backend-dev`（`apps/api`）、`frontend-dev`（`apps/web`）、`arch-writer`（D0–D5 技术栈对齐）、`reviewer`（D6 复核）、`code-reviewer`（D8 独立评审）、`data-writer/req-writer/verify-writer/plan-writer`（前期 D1–D5）。任务状态为最终状态（2026-12-22）。

### 3.1 基础与交付底座

| ID | 任务 | 产出/关键路径 | 验收/证据 | 依赖 | 状态 |
|---|---|---|---|---|---|
| T1-01 | 技术选型与可行性验证 | 验证 Docker/Postgres16、Prisma 7（`prisma-client`+adapter-pg、`prisma7.config.ts`）、Next 16（App Router/Turbopack/Tailwind 4）、Fastify 5 组合；形成决策（D2/D7） | 探测记录；D7 §2/§3；最终栈可构建/运行 | — | [x] |
| T1-02 | 单仓与根配置 | `package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`、`.gitignore`/`.dockerignore`/`.gitattributes`/`.editorconfig`/`.prettierrc`、`.env.example`、`scripts/setup-env.mjs`；Git 基线 3 次提交 | `pnpm install` 成功；`pnpm typecheck/lint/build`；提交 `b6e4beb`/`02a5ee6`/`6850dce` | — | [x] |
| T1-03 | 共享契约 `@lab/shared` | `constants.ts`（角色/权限/枚举/能力）、`transitions.ts`、`dto.ts`、`schemas.ts`、`api.ts`；重建 dist | 前后端同源使用；权限 52 条；状态机/动作断言；`pnpm --filter @lab/shared build` | T1-02 | [x] |
| T1-04 | 技术栈对齐与 ADR 回写 | D0 V0.4、D1 V0.1.2、D2 V0.1.3（ADR-01/03/09 重写 + ADR-13/14，共 14 条）、D3/D4/D5 V0.1.2 | D6 V1.4 复核通过；旧栈残留仅变更记录；Mermaid/表格校验 | T1-01 | [x] |
| T1-05 | 容器与编排 | `apps/api/Dockerfile`、`apps/web/Dockerfile`、`docker-compose.yml`（db/api/web + `lab_pgdata`/`lab_assets`、健康检查、`BIND_HOST`、`STORAGE_DIR`）、`.dockerignore` 排除 `.env`/storage；`setup-env` 随机密钥/口令 | `docker compose build/up` 三服务 healthy；镜像无 `.env`；弱 JWT 拒绝；端口仅 127；报告卷 4 份；容器内测试 98/98；容器冒烟 21/21 | T1-02、T1-03、T1-08 | [x] |
| T1-06 | 文档体系与交付说明 | `README.md`、`docs/README.md`、D7 V0.2、D8 V0.3（评审/整改/收尾）、D6 V1.5 引用同步 | 文档导航/版本/计数一致（D6 1043、D7 412、D8 1115 行）；D6 RV-24～31 全关闭 | T1-04、T1-42、T1-43 | [x] |

### 3.2 数据层

| ID | 任务 | 产出/关键路径 | 验收/证据 | 依赖 | 状态 |
|---|---|---|---|---|---|
| T1-07 | Prisma 模型与初始迁移 | `prisma/schema.prisma`（39 共享实体 + `role_permission` = 40 表）；`prisma/migrations/20261222034756_init/migration.sql`；`prisma7.config.ts` | 空库 `migrate deploy` 成功；41 表（含 `_prisma_migrations`）；关系/唯一约束；`migrate status` | T1-03 | [x] |
| T1-08 | 种子数据（幂等） | `prisma/seed.ts`：6 用户/角色/权限；1 项目+2 区；10 设备/6 工位/5 共享区；3 模板/4 流程；5 算法；4 样件/3 场景/2 规则；12 申请/8 运行；4 批次/19 runs；6 告警；52 审计；31 预约；12 队列（2/4/6）；24 资料（4 真实报告）；FIELD 仅 A；`SEED_RESET` | 重复 seed 幂等；`SEED_RESET` 后计数 12/52/6/24/31/12/4 报告；生产不打印口令；布局坐标一致 | T1-07、T1-03 | [x] |
| T1-09 | hardening 迁移与约束 | `20261222130133_hardening`：`alert_record`（resolvedByName/lastOccurredAt/closedAt/closedById/closedByName/closeNote、`(dedupeKey,status)` 索引）；`dispatch_task`（previousDispatchKey/waitReasonCode/waitReasonDetail、`dispatchKey @unique`） | `migrate status` up-to-date；`migrate diff` 无漂移；字段/索引存在；告警/派发测试通过 | T1-07、T1-17、T1-19 | [x] |

### 3.3 后端核心

| ID | 任务 | 产出/关键路径 | 验收/证据 | 依赖 | 状态 |
|---|---|---|---|---|---|
| T1-10 | Fastify 应用骨架与可观测性 | `server.ts`、`app.ts`（插件顺序/CSRF hook/错误处理/requestId）、`config/env.ts`、`db/prisma.ts`、`plugins/{errors,auth}.ts`、`routes/health.ts`、OpenAPI（`/docs` 按 `ENABLE_DOCS`） | `/health`（含 503 降级）；`/docs` 21 paths/25 operations；错误信封/requestId；pino redact；生产默认（JWT/COOKIE_SECURE/ENABLE_DOCS/TRUST_PROXY）单测 | T1-02、T1-03、T1-07 | [x] |
| T1-11 | 认证与会话 | `routes/auth.ts`、`lib/auth.ts`、`lib/session`；登录/登出/me；JWT HS256 + Cookie `lab_session` + Bearer；登录 20/min、全局 300/min；登录角色 ACTIVE 校验（CR-14） | 6 账号登录；Cookie 属性；未登录 401；错误口令统一文案；非 ACTIVE 登录/旧 token 401；429；Bearer 兼容 | T1-10 | [x] |
| T1-12 | RBAC 新矩阵/DB 权威/职责分离 | `packages/shared` 新 `ROLE_PERMISSIONS`；`lib/dto.ts` 权限加载 fail-closed；`plugins/auth.ts`；种子角色权限 11/13/7/7/5/9（合计 52） | 清空 `role_permission` → 无权限；角色停用拒绝；admin 无排期/审批/建实验；operator 不写设备/不确认取消；field 告警只读；单测/集成/verify；CR-06/14 关闭 | T1-03、T1-11 | [x] |
| T1-13 | 对象级授权与数据范围 | `lib/access.ts`；实验列表/详情/统计、取消、FIELD 区范围、dashboard 收敛；`routes/dashboard.ts` | experimenter 他人详情/取消 403；列表仅本人（9/9）；FIELD B 区 403；无权限字段空/0；CR-05（写/取消/IDOR 关闭，读范围 P2 记录） | T1-12、T1-14、T1-15 | [x] |
| T1-14 | 实验申请创建/校验/选项 | `routes/experiments.ts`（POST）、`routes/lookups.ts`、`routes/experiment-templates`；校验模板/已发布流程/已批准算法/样件/区；`EXP-YYYYMMDD-NNNN`；PENDING；审计 | 创建成功/缺参 400/非法状态拒绝；编号唯一；`allowedActions`/`safetyNotice`；smoke --mutate 创建 | T1-07、T1-08、T1-10 | [x] |
| T1-15 | 状态机 9 动作与审计 | `shared/transitions.ts`；`routes/experiments.ts` 动作处理；`allowedActions`；事务内申请/运行/步骤/中断/派发/告警/资源/审计 | 主路径/失败/取消/驳回；`RUNNING→FAILED` 不存在；非法 409/越权 403；审计 6 条（smoke）；CR-01 并发 | T1-14、T1-17 | [x] |
| T1-16 | 并发控制与错误映射 | `lib/tx.ts`（行锁/有限重试）、`plugins/errors.ts`、稳定排序；`SELECT … FOR UPDATE`；P2034/40P01/P2028/P2002 映射；CR-16/24 | 双 INTERRUPT/双 SCHEDULE/双 START/RESUME∥FAIL 两轮/双取消/APPROVE∥REJECT 恰一成功其余 409、无 500/死锁；排序稳定；415；verify | T1-15 | [x] |
| T1-17 | 资源编排与派发/预约/队列 | `routes/experiments.ts`（START/INTERRUPT/RESUME/FAIL/COMPLETE/CANCEL/REJECT 副作用）、`ResourceReservation/QueueEntry/DispatchTask`；严格设备选择；`dispatchBlocked`/HELD；`previousDispatchKey`；`closeQueueEntries`；只释放本申请资源 | 无可用→PENDING+waitReason；占用保护；RESUME 旧派发 STOPPED+新派发；FAIL/COMPLETE 队列 CANCELLED；种子 31 预约/12 队列；CR-02/03/04 关闭 | T1-15、T1-16、T1-09 | [x] |
| T1-18 | 设备台账/维护保护/区范围 | `routes/devices.ts`；列表/详情/新增/PATCH；FIELD 区范围；禁止手动 OCCUPIED；活跃占用/在途派发改状态/区/类型 409；审计 | 占用设备 PATCH 409；field B 区 403；operator 只读；新增 DEV 编号；释放后恢复可用；CR-02/05 | T1-12、T1-13、T1-17 | [x] |
| T1-19 | 告警严格状态机与留痕/ALT-03/去重 | `routes/alerts.ts`、`lib/alerts.ts`；严格三步；`note`→`resolutionNote/closeNote`；不覆盖解决信息；ALT-03 关联中断校验；系统自动解决；dedupeKey/occurrenceCount（P1 单测）；审计；R3/R5 处理、R4 只读 | ALT-0002（PENDING_VERIFY）关闭 409；RESUME 后可关闭且保留解决信息；无关联中断可关闭；非法迁移 409；旧 token/角色测试；CR-10 关闭（×N/R4 口径为 P2） | T1-17、T1-09 | [x] |
| T1-20 | 算法版本提交与审批 | `routes/algorithm-versions.ts`；提交→PENDING_REVIEW；审批 APPROVE→APPROVED/REJECT→RETIRED；提交人≠批准人；行锁并发 | 自审 403；非待审 409；并发 APPROVE∥REJECT 恰一成功；approvedBy/审计一致；smoke --mutate | T1-10、T1-16 | [x] |
| T1-21 | 真实报告与归档 | `lib/report.ts`；`COMPLETE` 写 `STORAGE_DIR/reports/report-<runNo>.md`；真实 sha256/大小/`file://`；强制完成步骤入审计/resultSummary/报告；完整率；seed 4 报告；报告路径按 `STORAGE_DIR` 解析 + 清理 | 新报告 3970B/校验和一致；种子 4 报告哈希一致（宿主/容器）；FAILED 66.67%；强制完成审计；CR-11/25 关闭 | T1-15、T1-08 | [x] |
| T1-22 | 其他只读/派生 API | `routes/{twin,virtual-batches,ops,dashboard}.ts`；twin/map 坐标与当前任务；虚拟批次成功率/失败原因/runs；用户/审计查询；dashboard 收敛 | 21 paths 可访问；twin A/B 6/3/3 与 4/3/2；虚拟 4 批/19 runs/78.3%；用户 6/审计 52；`audit-logs` 稳定排序 | T1-08、T1-13 | [x] |
| T1-23 | 环境安全与 CSRF | `config/env.ts` 生产规则（JWT≥32/非常见占位/字符多样性、COOKIE_SECURE 默认 true、ENABLE_DOCS 默认 false、TRUST_PROXY 默认 false、CORS `*` 拒绝）；`app.ts` CSRF Origin 白名单（localhost/127）；seed 生产不打印口令；镜像无 `.env`；端口仅 127 | 弱 JWT 启动失败；evil Origin 403；两 Origin 200/201；XFF 伪造限流不绕过；镜像无 `.env`；CR-07/08/09/18 关闭 | T1-10、T1-11、T1-05 | [x] |

### 3.4 前端

| ID | 任务 | 产出/关键路径 | 验收/证据 | 依赖 | 状态 |
|---|---|---|---|---|---|
| T1-24 | 前端基础设施与设计系统 | `layout.tsx`、`providers.tsx`、`globals.css`（Tailwind 4 `@theme`）、`lib/{api,cn,format,status,nav,device-icons,use-debounced-value}`、UI 组件（Button/Badge/Card/Dialog/ConfirmDialog/Dropdown/Tabs/Input/Select/Textarea/Field/Table/Pagination/Empty/Error/Skeleton/PermissionDenied/PageHeader） | lint/typecheck/build；浏览器无 console error；1440/390 布局；无外部字体/CDN | T1-03 | [x] |
| T1-25 | 登录、会话守卫与 AppShell | `login/page.tsx` + `login-view.tsx`（演示账号快捷填充/职责说明）；`(app)/layout.tsx` 服务端守卫；`page.tsx` 重定向；`app-shell.tsx`（侧栏/顶栏/角色/退出/移动抽屉）；`SessionProvider` | 未登录 307→登录；已登录 /login→dashboard；6 账号登录；登出清 Cookie；角色徽标/导航过滤；401 事件→过期提示 | T1-11、T1-24 | [x] |
| T1-26 | 概览（Dashboard） | `(app)/dashboard/page.tsx`：KPI、实验状态分布、设备分布、最近实验、告警、批次；按权限/本人收敛（无权限显示"—"/隐藏） | 数值与 seed 一致（7/12、7/10、4、3）；experimenter 本人口径；admin/operator/manager 全量；empty/error/骨架 | T1-22、T1-24 | [x] |
| T1-27 | 实验管理列表 | `(app)/experiments/page.tsx`：状态筛选（9+全部/计数）、搜索防抖、实验区、URL 同步、表格、分页、空/错/骨架 | 12 条/分页/筛选/搜索/深链；experimenter 仅本人；行内"查看"不折行；无 console error | T1-22、T1-24 | [x] |
| T1-28 | 新建实验 | `(app)/experiments/new/page.tsx`：RHF+Zod；模板→已发布流程版本联动；仅 APPROVED 算法；样件/区/优先级/计划时间/备注；提交前检查；服务端字段错误映射 | 合法创建→详情；非法范围/状态被拒并显示；模板/流程/算法联动；步骤预览；取消返回 | T1-14、T1-24 | [x] |
| T1-29 | 实验详情与状态操作 | `(app)/experiments/[id]/page.tsx`：头部/信息卡/安全提示；`allowedActions` 动作 + 确认 Dialog + 备注；步骤时间线；运行/中断/事件/派发/资料/审计；403/404 态 | 6 角色按钮符合矩阵；REJECT/FAIL 备注必填；CANCELLING/INTERRUPTED 流程；409 错误展示；资料缺失标识；审计倒序 | T1-15、T1-17、T1-21 | [x] |
| T1-30 | 设备与工位 | `(app)/devices/page.tsx`、`components/devices/device-dialogs.tsx`：统计、筛选、卡片、详情/编辑/新增；占用锁定/提示；FIELD 越区提示；权限只读 | 占用设备状态锁定；field B 区 403 提示并刷新；operator/manager 只读；新增/编辑校验；twin 联动 | T1-18、T1-24 | [x] |
| T1-31 | 2D 数字孪生地图 | `(app)/twin/page.tsx`、`components/twin/twin-map-svg.tsx`：A/B 切换、1000×620 SVG、网格/刻度、共享区/工位/设备/状态/当前任务、图例、选中详情、模式徽标、15s 刷新、安全边界 | A 6/3/3、B 4/3/2；HELD/LOST/离线/占用视觉；选中联动/深链；15s 更新；无布局优雅提示；键盘可达 | T1-22、T1-24 | [x] |
| T1-32 | 虚拟评测 | `(app)/virtual/page.tsx`：KPI、批次列表（成功率/状态/算法）、默认选中/`?batch=`、详情指标、失败原因图、runs 明细 | 4 批次/19 runs/78.3%；失败原因 2 类；8 行明细列完整；空/错/骨架 | T1-22、T1-24 | [x] |
| T1-33 | 算法与资料 | `(app)/algorithms/page.tsx`、`components/algorithms/algorithm-dialogs.tsx`：状态 tabs/搜索/分页/卡片/提交 Dialog/批准驳回 Dialog/自审提示 | researcher 提交 → operator 批准/驳回；admin 无提交/审批按钮；自审不显示按钮；驳回必填意见；RETIRED 文案一致 | T1-20、T1-24 | [x] |
| T1-34 | 运营管理 | `(app)/operations/page.tsx` + `components/operations/{users,alerts,audit}-tab.tsx`：用户/告警/审计 tabs；权限显隐；告警严格三步+必填结论+留痕/×N 显示；审计筛查/分页 | 6 角色 tabs 显隐；告警三步/409 刷新；审计实体/搜索；manager 只读；field 仅告警只读 | T1-19、T1-22、T1-24 | [x] |
| T1-35 | 加固前端适配 | 权限/角色登录说明（CR-06）；告警重写（T1-34/CR-10）；设备占用锁定（T1-30/CR-02）；Dashboard 权限收敛（T1-26/CR-05）；安全头（CR-17）；aria/必填（CR-19）；顶栏本地日期（CR-20） | 六角色浏览器回归 57/57 + 26/26；CSP 无 violation；0 console error；390 无横向溢出；`/login` 安全头齐全 | T1-25～T1-34 | [x] |

### 3.5 测试、评审与收尾

| ID | 任务 | 产出/关键路径 | 验收/证据 | 依赖 | 状态 |
|---|---|---|---|---|---|
| T1-36 | 单元与集成测试 | `tests/unit/domain.test.ts`（39）、`tests/integration/api.test.ts`（40）；状态机/RBAC/错误映射/编号/scope；主流程/权限/404/409/429/DB 503/OpenAPI | 测试 98/98 中 79 项；`fileParallelism:false`；自动清理；宿主/容器均通过 | T1-10～T1-22 | [x] |
| T1-37 | 加固测试（并发/越权/资源/告警/报告/CSRF/角色） | `tests/integration/hardening.test.ts`（19）：双 INTERRUPT/SCHEDULE/START、RESUME∥FAIL、双取消、APPROVE∥REJECT；IDOR；FIELD A/B；设备 PATCH；资源/队列；告警 ALT-03/去重；真实报告；CSRF；弱 JWT；登录角色；排序 | 98/98 中 19 项；无 500/死锁；CR-01/02/03/04/05/06/10/11/14/18 覆盖 | T1-23、T1-16、T1-17 | [x] |
| T1-38 | 冒烟脚本 | `scripts/smoke.mjs`：只读 21 / `--mutate` 34；实验流转/算法审批/告警/权限/文档 | 21/21、34/34（宿主与容器）；写后恢复种子并清报告 | T1-22、T1-15 | [x] |
| T1-39 | 加固校验与清理 | `apps/api/scripts/verify-api.mjs`（84 项）+ `cleanup-verify-artifacts.ts`；report 路径按 `STORAGE_DIR`；自动删除「验证用-*」与本次报告 | 84/84（宿主 API，自动清理）；容器内通过；种子报告 4 保留；CR-25 关闭 | T1-37、T1-21 | [x] |
| T1-40 | 前端浏览器回归与构建门禁 | 临时无头 Chrome/CDP 脚本（6 角色/告警/设备/权限/移动端/CSP）；`typecheck`/`lint`/`build` | 57/57 + 26/26；0 console error；CSP 无 violation；11 路由 build；E2E 入库为 P2（CR-22/28） | T1-24～T1-35 | [x] |
| T1-41 | Docker 重建与安全验证 | 重建 api/web；`down -v` → `up -d`；镜像检查；生产弱 JWT；CSRF；报告卷；host/container 报告同步 | 三服务 healthy；容器测试 98/98；冒烟 21/21；报告 4/4；宿主测试 98/98；CR-25/31 关闭 | T1-05、T1-21、T1-39 | [x] |
| T1-42 | 独立代码评审与整改闭环 | D8 V0.1（0 阻断/11 重要/13 建议）→ V0.2（8 重要关闭、CR-25 新增）→ V0.3（无遗留重要项；CR-04/10/14/25/27 关闭）→ 收尾更新（RV-30/31/D6 落盘） | 独立复跑/探针；无遗留重要项；D8 1115 行 | T1-36～T1-41 | [x] |
| T1-43 | 文档复核与同步 | D6 V1.4（技术栈/脚手架）→ V1.5（D8 收尾）；RV-24～31 全关闭；D7 V0.2；docs README/根 README；D0–D5 引用统一 | D6 1043 行；D7 412；RV 8/8 关闭；宿主报告 sha 一致；文档计数一致 | T1-04、T1-42 | [x] |
| T1-44 | 最终一致性验证与提交 | `typecheck/lint/test 98/build`；`smoke 21/34`；`verify 84`；`docker compose` healthy；干净种子/报告；git 提交 | `git log` 3 提交（`b6e4beb`、`02a5ee6`、`6850dce`）；工作区干净；本 spec 提交 | T1-36～T1-43 | [x] |

**统计**：Phase 1 任务 **44/44 Done**；其中后端 14（T1-10～T1-23）、前端 12（T1-24～T1-35）、基础/数据 9（T1-01～T1-09）、质量/收尾 9（T1-36～T1-44）；无 `[!]`/`[~]` 残留（P2 项在 §5，不混入本期）。

---

## 4. Phase 1 关闭检查（Gate）

### 4.1 技术关闭清单

| 检查项 | 结果 | 证据 |
|---|---|---|
| 需求/架构/任务三件套齐备并互相追溯 | [x] | 本目录三文件；§7 追溯 |
| 44 项任务 Done 且有证据 | [x] | §3 |
| `pnpm typecheck` / `lint` / `build` | [x] | 2026-12-22 本机执行 |
| API 测试 98/98（宿主 + 容器，39+40+19） | [x] | `pnpm --filter @lab/api test`；`docker compose exec api …` |
| `verify-api` 84/84（宿主 API，自动清理） | [x] | `apps/api/scripts/verify-api.mjs` |
| `smoke` 21/21、`--mutate` 34/34 | [x] | `scripts/smoke.mjs`（宿主/容器） |
| Docker 全栈 healthy、9 核心页 200、安全头、镜像无 `.env`、弱 JWT 拒绝、报告卷 4、绑定 127 | [x] | D7 §6.3；D8 V0.3 |
| 六角色浏览器回归（临时脚本）0 console error/CSP violation | [x] | 前端回归记录（脚本/截图在临时目录，未入库） |
| 独立评审 D8 V0.3 无遗留重要项 | [x] | D8 V0.3（1,115 行） |
| D6 V1.5 / RV-24～31 全关闭 / D7 V0.2 / README 同步 | [x] | D6 1043 行；D7 412 行 |
| 干净种子与报告：12 申请/52 审计/6 告警/24 资料/31 预约/12 队列/4 报告（宿主+容器） | [x] | DB/卷核对；`smoke` 21/21 |
| Git 提交与工作区干净 | [x] | 3 次提交；最终提交含本 spec |

### 4.2 不属于 Phase 1 关闭项（仍需后续）

| 事项 | 状态 | 说明 |
|---|---|---|
| 合同 P0 需求确认与四项书面确认 | [ ] 待办（甲方/项目） | T0/附件/排期/指标/设备接口等；不阻断 Phase 1 技术演示，但阻断正式验收/付款/排期 |
| 合同 P2–P4 验收（AC/QM/UAT/上线移交） | [ ] 未开始 | Phase 2/3 目标 |
| 生产加固（HTTPS/反代/密钥托管/监控/备份/SBOM） | [ ] 未开始 | D7 §9/D8 残余；Phase 1 非生产基线 |
| 浏览器 E2E 入库/CI、独立测试库、压测/渗透 | [ ] 未开始 | CR-19/22/28（P2） |
| D8 残余 P2：CR-12/13/15/19/22/23/26/28、×N、读范围、Idempotency-Key、会话撤销 | [ ] 未开始 | 见 §5；Phase 2 首批 |

**签署/确认**：技术负责人（lead）✅ 2026-12-22；独立代码评审（code-reviewer）✅ D8 V0.3；文档评审（reviewer）✅ D6 V1.5；甲方业务确认（P0/验收）待 P0 会议与签认（不属 Phase 1 技术关闭）。

---

## 5. Phase 2 待办（Backlog，摘要；启动前再拆细）

> 来源：D7 §7/§9、D8 V0.3 残余、D1 未覆盖 FR。状态 `[ ]`；排期/优先级待 P0 与 D4 P2 窗口确认。

| ID | 任务（Phase 2 候选） | 对应需求/D8 | 优先级 | 备注/退出 |
|---|---|---|---|---|
| T2-01 | 自动调度引擎：排队/优先级/预约时段排他/自动重排/等待原因/资源互斥 | D1 FR-M2-03～05；D8 CR-23（约束） | P0（P2） | 与 `QueueEntry/ResourceReservation` 联动；原子占用/排他；并发/压测 |
| T2-02 | 心跳/失联检测/状态过期/现场事件摄取 | D1 FR-M3-02/03；D2 C04 | P0（P2） | 5s 心跳/15s 失联口径（待 P0）；设备 `dispatchBlocked`/告警联动 |
| T2-03 | IF-01 现场适配器/模拟器 + 真实派发/停止/确认/步骤反馈/交接确认 | D1 FR-M2-06～08、FR-M7；D5 IF-01；D8 CR-03 | P0（P2） | 幂等/重试/对账/超时；模拟器先行使；安全联锁边界 |
| T2-04 | 虚拟执行引擎、批次创建/取消、隔离校验、失败重跑、汇总 | D1 FR-M4；D5 §5.8 | P0（P2） | 与实机隔离；失败原因/重跑；算法版本冻结 |
| T2-05 | 资料上传/下载/校验/MinIO、报告下载、导出/留存/到期、缺失补录 | D1 FR-M5；D5 IF-03/§8；D8 CR-11 残余 | P0（P2） | 真实文件/对象存储；报告模板/签认；留存策略待 P0 |
| T2-06 | 模板/流程版本管理、发布/停用/克隆 | D1 FR-M1-01；D7 P2 | P1（P2） | 版本冻结/引用保护；管理 UI + 审计 |
| T2-07 | 用户/角色/项目/实验区/成员管理、data_scope 细化、R7/R8 独立角色 | D1 FR-M6-01～03；D8 CR-05 读范围 | P1（P2） | 权限变更审计/即时生效；项目×区×本人/团队；role 管理 |
| T2-08 | 通知/Outbox/BullMQ（Redis）/WebSocket/SSE、审计导出 | D1 FR-M6-08；D2 C10/C12；D7 P2 | P1（P2） | 站内信/邮件/Webhook；实时状态；去重/重试/DLQ |
| T2-09 | 安全治理：会话撤销/短 TTL/refresh、Idempotency-Key、登录与 403 审计、审计防篡改/低权账号、OpenAPI response、CSRF token | D8 CR-12/13/15/18 | P0（P2 安全） | tokenVersion/session/jti；幂等表；审计触发器/哈希链；response schema |
| T2-10 | 告警增强：×N 现场触发、指派/备注历史、R4 授权策略、告警通知/关闭规则 | D8 CR-10/26；D5 §5.7 | P1（P2） | 现场事件驱动重复计数；告警升级/通知；R4/R5 口径确认 |
| T2-11 | 测试与 CI：E2E（Playwright）入库、Web 单测、独立测试库、CI 强制 DB、并发/越权回归、压测/故障注入、可访问性 | D8 CR-19/22/23/28 | P1（P2） | CI 门禁；report/证据入库；性能/容量按 D3 QM |
| T2-12 | 运维与部署：Nginx/TLS/HSTS、监控（Prometheus/Grafana）、备份/恢复演练、升级/回退、密钥托管/SBOM、离线镜像验证 | D1 FR-M8；D4 P2/P4；D7 P2 | P1（P2） | 生产就绪清单；RTO/RPO 待 P0 |
| T2-13 | 数据治理：CHECK/部分唯一索引/软删除/审计列/outbox/user_role 等支撑表、约束与迁移 | D5 §6.9；D8 CR-23 | P1（P2 早期） | 与调度/幂等/审计改造同批；迁移演练 |
| T2-14 | 历史回看/时间轴/布局历史版本回放（可 Phase 2 末或 Phase 3） | D1 FR-M3-04；D2 C04 | P1（P2/P3） | 按事件时间取 `MapLayoutVersion`；回放/过期标识；3D 选做 |

---

## 6. Phase 3 / Phase 4 里程碑（概要，不展开任务）

| 期 | 里程碑 | 主要内容 | 退出条件 |
|---|---|---|---|
| Phase 3 | M3-1 多区与批量 | 多区隔离、多区资源/权限、批量虚拟评测、跨区归属 | P3 验收 + QM 适用项 |
| Phase 3 | M3-2 历史回看与 3D（可选） | 历史地图/时间线/布局版本回放；3D 按 P0 确认（可选） | 需求确认/可选验收 |
| Phase 3 | M3-3 验证与验收 | 性能/可靠性/安全/备份恢复验证、培训/演练、UAT、上线/移交 | P4 验收/移交签认 |
| Phase 4 | M4-1 质保运营 | 12 个月质保、监控/运维、升级/回退、数据导出/移交 | 质保 SLO/记录 |
| Phase 4 | M4-2 退出 | 停用/权限回收/数据返还或删除、存续使用权、最终移交 | P5/退出签认（如有） |

---

## 7. 追溯矩阵（需求 → 任务 → 验证）

| 需求 | 任务 | 验证/证据 |
|---|---|---|
| P1-FR-01 | T1-11、T1-23、T1-25 | 集成/加固（登录/角色/429/401）、verify、浏览器登录 |
| P1-FR-02 | T1-03、T1-12、T1-35 | 单测权限矩阵、清空权限 fail-closed、角色停用、D8 CR-06/14 |
| P1-FR-03 | T1-13、T1-18、T1-26、T1-35 | IDOR/FIELD 区 403、dashboard 收敛、verify、D8 CR-05 |
| P1-FR-04 | T1-14、T1-28 | 创建校验/编号、smoke --mutate、浏览器新建 |
| P1-FR-05 | T1-15、T1-16、T1-29 | 状态机/并发测试、smoke、CR-01 |
| P1-FR-06 | T1-17、T1-18、T1-30、T1-31 | 资源/队列/派发测试、verify、CR-02/03/04 |
| P1-FR-07 | T1-19、T1-34、T1-35 | ALT-03/告警测试、verify、浏览器三步、CR-10 |
| P1-FR-08 | T1-20、T1-33 | 自审/并发测试、smoke、CR-01/06 |
| P1-FR-09 | T1-21、T1-08 | 报告哈希/种子/强制完成、CR-11/25 |
| P1-FR-10 | T1-18、T1-30 | 设备 PATCH 保护、FIELD 区、verify、CR-02/05 |
| P1-FR-11 | T1-22、T1-31 | twin API/浏览器 A/B、CR-17/19 |
| P1-FR-12 | T1-22、T1-32 | 虚拟批次/明细、浏览器 |
| P1-FR-13 | T1-22、T1-34 | 用户/告警/审计、稳定排序、CR-24 |
| P1-FR-14 | T1-24、T1-25、T1-26～T1-35 | lint/typecheck/build、浏览器回归、CSP、CR-17/19/20 |
| P1-FR-15 | T1-01～T1-05、T1-23、T1-41 | build、compose、容器测试/冒烟、镜像/密钥、CR-07/08/09/25 |
| P1-FR-16 | T1-10、T1-16、T1-23、T1-39 | 错误信封/requestId/CSRF/排序、verify、OpenAPI、CR-15/16/18/24 |
| AC-P1-01～09 | T1-36～T1-44 | 测试 98、verify 84、smoke 21/34、Docker、D8、D6、D7、git |

---

## 8. 变更记录

| 版本 | 日期 | 修订人 | 内容 | 状态 |
|---|---|---|---|---|
| 1.0 | 2026-12-22 | 乙方开发组（lead 汇总） | 首版 Phase 1 任务分配：44 项任务（基础 6 + 数据 3 + 后端 14 + 前端 12 + 质量/收尾 9）全部完成；关闭检查；P2 待办（14 项）；Phase 3/4 里程碑；追溯矩阵 | 完成（技术基线） |

> Phase 2 启动时：复制本文件为 `spec/` 下 Phase 2 任务文件（英文文件名，如 `spec/phase-2/03-tasks.md`）或在本目录新增，按 T2-xx 拆细；启动前需 P0 确认与 Phase 1 关闭项复核。
