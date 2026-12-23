# 具身智能实验室数字孪生调度平台

> 统一管理实验申请、设备与工位安排、现场进度和实验结果；支持数字孪生地图、虚拟实验与批量评测、算法版本与实验资料、运营管理。
>
> **当前状态：一期脚手架（Phase 1）** —— 前后端可运行底座 + 核心纵向切片（登录/RBAC、实验申请与状态流转、设备、2D 数字孪生地图、虚拟评测、算法审批、告警与审计）。开发前文档基线见 [`docs/README.md`](docs/README.md)，一期说明见 [`docs/07-一期脚手架与开发指南.md`](docs/07-一期脚手架与开发指南.md)。
>
> **开发范式：SDD（Spec-Driven Development）** —— 工程执行规格位于 [`spec/`](spec/)：需求分析 [01-requirements.md](spec/01-requirements.md)、架构设计 [02-architecture.md](spec/02-architecture.md)、任务分配 [03-tasks.md](spec/03-tasks.md)（英文文件名，正文中文）；规格先行、任务按验收证据关闭、变更回写。

## SDD 分期（Phase 1–4）

| 期 | 名称 | 对应合同阶段 | 状态 |
|---|---|---|---|
| **Phase 1** | 工程底座与核心纵向切片 | 支撑 P0/P1、预建 P2 前置 | **已完成（2026-12-22 技术基线；D8 V0.3 无遗留重要项）** |
| **Phase 2** | 核心业务闭环与现场/虚拟集成 | P2（软件开发与单区试验） | **进行中（部分实现，未验收）** — 规格见 [`spec/phase-2/`](spec/phase-2/)；现场接入暂缓，数字孪生已落地虚拟时钟实时仿真大屏 |
| **Phase 3** | 多区规模化、历史回看与验收 | P3 + P4 | 计划中 |
| **Phase 4** | 质保运营与退出 | P5 | 计划中 |

> 分期是 SDD 交付节奏，不替代合同 P0–P5 阶段门禁；合同 P0 需求确认仍待办，正式验收/付款/排期以 P0 与 D4 为准。详见 [spec/01-requirements.md §2](spec/01-requirements.md)。

**Phase 2（部分实现，未验收，P0/P1 仍待确认）**：[spec/phase-2/01-requirements.md](spec/phase-2/01-requirements.md)（含 §11 实施回写）、[spec/phase-2/02-architecture.md](spec/phase-2/02-architecture.md)（§16 as-built 对照）、[spec/phase-2/03-tasks.md](spec/phase-2/03-tasks.md)（§7 状态登记，任务仍保持 `[ ]`）、[spec/phase-2/04-implementation-log.md](spec/phase-2/04-implementation-log.md)（实现证据）。数字孪生大屏入口：`/twin/screen`。

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | **React 19 + TypeScript + Next.js 16（App Router）+ Tailwind CSS 4** + TanStack Query + React Hook Form + Zod + Radix UI + Recharts + lucide-react + sonner |
| 后端 | **Node.js 22+ + TypeScript + Fastify 5** + Zod 4 + `fastify-type-provider-zod` + OpenAPI/Swagger（`/docs`）+ JWT（httpOnly Cookie）+ RBAC + pino |
| 数据 | **PostgreSQL 16 + Prisma ORM 7**（`prisma-client` + `@prisma/adapter-pg`）+ Prisma Migrate + 幂等 seed |
| 接口 | RESTful API（`/api/v1`，`{data}` / `{data,meta}` / `{error}` 信封）；OpenAPI 3 |
| 工程 | **pnpm workspace** 单仓（`apps/api`、`apps/web`、`packages/shared`）+ tsx/tsup + Vitest + ESLint/Prettier + **Docker / Docker Compose** |

> 项目指定的 React / TypeScript / Next.js / Node.js / PostgreSQL / RESTful API / Docker 全部落地；缺失项补充了 ORM、校验、认证、OpenAPI、UI/图表、状态管理、测试、工作区与共享契约等，详见 [D7 §2](docs/07-一期脚手架与开发指南.md)。

## 快速开始

### 方式 A：Docker Compose（推荐）

```bash
node scripts/setup-env.mjs      # 首次：生成随机 JWT_SECRET / 数据库口令（不覆盖已有 .env）
docker compose up -d --build
# Web  http://localhost:3000
# API  http://localhost:4000/health   |   Swagger: http://localhost:4000/docs
```

`api` 容器启动时自动执行数据库迁移与幂等 seed。停止：`docker compose down`；清库重来：`docker compose down -v`。

> 安全默认：仅绑定 `127.0.0.1`（`BIND_HOST`）、随机密钥、生产模式拒绝弱 JWT 密钥、`TRUST_PROXY` 默认关闭。本地演示默认 `ENABLE_DOCS=true`、`SEED_ON_START=true`、`COOKIE_SECURE=false`；**生产必须**改为 `ENABLE_DOCS=false`、`SEED_ON_START=false`、`COOKIE_SECURE=true`（HTTPS）、独立强口令、不发布 DB 端口，并仅在受信代理后设置 `TRUST_PROXY`。

### 方式 B：本地开发（热更新）

```bash
pnpm install
pnpm setup                      # 生成 .env、构建 shared、prisma generate
pnpm docker:db                  # 启动本地 PostgreSQL（localhost:5432）
pnpm db:deploy && pnpm db:seed  # 迁移 + 演示数据
pnpm dev                        # API :4000 + Web :3000
```

> 前置：Node.js ≥ 22、pnpm 11、Docker（或自备 PostgreSQL 并改 `apps/api/.env` 的 `DATABASE_URL`）。

### 演示账号（本地/演示环境）

| 用户名 | 密码 | 角色 |
|---|---|---|
| `admin` | `Admin@12345` | 平台管理员（运营/账号/设备维护/告警/审计；不替代 R3/R4 业务动作） |
| `operator` | `Operator@12345` | 实验运营负责人（排期/开工/完成/驳回/算法审批/告警/审计；不做现场确认、不写设备） |
| `field` | `Field@12345` | 现场设备负责人（中断/恢复/异常结束/确认取消/设备维护；数据范围 A 区） |
| `researcher` | `Researcher@12345` | 研发人员（创建实验/提交算法/查看虚拟评测；不得自审） |
| `experimenter` | `Experimenter@12345` | 实验人员（创建实验/查看本人申请/申请取消） |
| `manager` | `Manager@12345` | 项目负责人（只读/审计） |

> 演示密码仅用于本地脚手架；正式环境务必改密、轮换 `JWT_SECRET`、启用 HTTPS 与 `COOKIE_SECURE=true`，并关闭演示 seed 与 Swagger。角色权限与职责分离见 [D7 §4.3/§5.1](docs/07-一期脚手架与开发指南.md)。

## 页面与功能

| 路由 | 说明 |
|---|---|
| `/login` | 登录（演示账号快捷填充、错误提示） |
| `/dashboard` | 概览：KPI、实验/设备状态分布、最近实验、待处理告警、运行中批次 |
| `/experiments` | 实验申请列表（状态/实验区/搜索/分页） |
| `/experiments/new` | 新建实验（模板→流程版本联动、已批准算法、样件、实验区、优先级） |
| `/experiments/[id]` | 详情与状态操作（排期/开工/中断/恢复/异常结束/完成/取消/驳回）、步骤时间线、现场事件、中断/派发/资料/审计 |
| `/devices` | 设备与工位：状态/连接/能力/维护责任人；新增、编辑、维护状态 |
| `/twin` | 2D 数字孪生地图：实验区切换、共享区/工位/设备状态、图例、选中详情、模式徽标 |
| `/virtual` | 虚拟批次：成功率、失败原因、runs 明细 |
| `/algorithms` | 算法版本：提交、批准/驳回（提交人≠批准人） |
| `/operations` | 运营：用户与角色、告警台账（处理）、审计日志 |

后端接口见 Swagger `/docs`，或见 [D7 §5.5](docs/07-一期脚手架与开发指南.md) 的 API 一览。

## 仓库结构

```text
apps/api        Node.js 后端（Fastify + Prisma + PostgreSQL + OpenAPI + Vitest）
apps/web        Next.js 前端（React 19 + Tailwind 4 + TanStack Query）
packages/shared 前后端共享契约（角色/权限/状态机/DTO/Zod/API 路由）
scripts/        setup-env.mjs（生成 .env）、smoke.mjs（API 冒烟）
docs/           开发前文档 D0–D8、合同、项目说明书、评审报告
spec/           SDD 规格（英文文件名）：Phase 1 三件套；spec/phase-2/ 为 Phase 2 Draft 三件套
docker-compose.yml  db + api + web 一键启动
```

## 常用命令

```bash
pnpm dev            # 并行启动 shared watch + API + Web
pnpm dev:api        # 仅 API
pnpm dev:web        # 仅 Web
pnpm build          # shared + api + web 构建
pnpm typecheck      # 全仓类型检查
pnpm lint           # 全仓静态检查
pnpm test           # API 单测/集成（web 一期占位）
pnpm db:deploy      # 应用迁移
pnpm db:seed        # 幂等种子
pnpm db:reset       # 清库重建 + 种子
pnpm db:studio      # Prisma Studio
node scripts/smoke.mjs            # API 只读冒烟
node scripts/smoke.mjs --mutate   # 额外验证实验流转/算法审批/告警处理
```

## 验证

- **自动**：`pnpm typecheck && pnpm lint && pnpm test && pnpm build`（API 测试 **98 项**：39 单测 + 40 集成 + 19 加固；宿主与容器内均通过）；`node scripts/smoke.mjs`（只读 **21 项**）/ `--mutate`（**34 项**：实验流转、算法审批、告警处理）；`node apps/api/scripts/verify-api.mjs`（**84 项**：新权限矩阵/CSRF/IDOR/告警 ALT-03/真实报告等；结束自动清理；建议对宿主 API 运行或容器内运行——见 D7 §6.2）。
- **手工**：`experimenter` 新建实验 → `operator` 排期/开工 → `field`（A 区）中断/恢复或异常结束 → `operator` 完成；`experimenter` 申请取消 → `field` 确认取消；`researcher` 提交算法 → `operator` 批准；`operator` 处理告警（开始处理 → 标记已解决 → 关闭，前两步留痕）；查看数字孪生、虚拟批次、审计与用户。**种子无空闲移动机器人**：新实验开工首步派发为 `PENDING`+等待原因；先用 `admin` 在设备页新增一台 A 区可用移动机器人即可看到自动派发。`COMPLETE` 会在 `apps/api/storage/reports/` 生成真实 Markdown 报告（Docker 在 `lab_assets` 卷）。
- **评审与整改**：独立代码评审 D8 V0.1（0 阻断/11 重要/13 建议）→ V0.2 整改复核 → V0.3 收尾复核（**无遗留重要项**）见 [docs/08-一期脚手架代码评审报告.md](docs/08-一期脚手架代码评审报告.md)；文档复核见 D6 V1.4/V1.5。
- 详见 [D7 §6](docs/07-一期脚手架与开发指南.md)。

## 文档

- **SDD 规格（Phase 1，已完成）**：[spec/01-requirements.md](spec/01-requirements.md)（需求分析/分期/16 项 FR/10 项 NFR/9 项 AC）、[spec/02-architecture.md](spec/02-architecture.md)（架构/数据/状态机/安全/部署/测试）、[spec/03-tasks.md](spec/03-tasks.md)（44 项任务全部完成 + Phase 2 待办 + 追溯）
- **SDD 规格（Phase 2，Draft — 准备中/未实现）**：[spec/phase-2/01-requirements.md](spec/phase-2/01-requirements.md)、[spec/phase-2/02-architecture.md](spec/phase-2/02-architecture.md)、[spec/phase-2/03-tasks.md](spec/phase-2/03-tasks.md)（25 FR / 43 项 Planned 任务 / 2A–2D；新会话按 01 §1 的 Kickoff Prompt 启动）
- [docs/README.md](docs/README.md) —— 文档总入口（D0–D8 导航、核心基线、P0 事项）
- [docs/07-一期脚手架与开发指南.md](docs/07-一期脚手架与开发指南.md) —— 本文档套件的工程落地说明（技术选型、结构、API、页面、覆盖矩阵、限制）
- [docs/08-一期脚手架代码评审报告.md](docs/08-一期脚手架代码评审报告.md) —— 独立代码评审与验证记录
- [docs/02-架构设计文档.md](docs/02-架构设计文档.md) —— 逻辑架构、组件、ADR（已按本栈更新）
- 开发前文档：D0 总览、D1 需求分析、D3 验证与验收、D4 实施计划、D5 接口与数据设计、D6 评审报告；参考：合同、项目说明书 V3.1。

## 一期范围与后续

**已实现**：工程底座、认证与 RBAC（职责分离新矩阵、DB 权威默认拒绝、对象级授权/数据范围）、REST/OpenAPI、39 实体数据模型 + 2 个迁移/种子、实验申请与状态机（行锁并发控制；执行失败经 `INTERRUPTED` 核实后转 `FAILED`）、严格设备选择/占用/`dispatchBlocked`/预约-队列-派发收口、真实本地报告与归档完整性、2D 数字孪生、虚拟批次只读、算法提交/审批、告警严格三步+留痕+去重+ALT-03 关闭前置、用户/审计、Docker Compose + 报告持久化卷、安全加固（弱 JWT 拒绝/登录角色状态/安全头/CSRF Origin/镜像无 `.env`）、Vitest 98 + 冒烟 + `verify-api` 84。

**后续（P2/P3）**：调度引擎（自动排队/优先级/预约排他/失联检测/真实派发）、现场控制系统与现有系统接口（IF-01～07）、虚拟执行引擎与重跑、文件上传/下载与对象存储/导出/留存（MinIO/Redis/队列/WebSocket）、历史回看、模板/用户管理界面、会话撤销与 Idempotency-Key、OpenAPI response schema、审计加固、Playwright E2E/CI、压测与渗透。完整清单见 [D7 §7–§9](docs/07-一期脚手架与开发指南.md) 与 D8 V0.2。

## 安全与保密

- 本仓库含项目业务与技术资料，按合同第七条保密义务管理；未经许可不得向第三方披露或用于本项目以外目的。
- **本地/内网演示**：用 `node scripts/setup-env.mjs` 生成随机 `JWT_SECRET`/数据库口令；服务仅绑定 `127.0.0.1`（`BIND_HOST`）；演示账号口令仅用于本地脚手架，**不要暴露公网**。
- **生产部署**：必须使用独立强口令并轮换密钥、启用 HTTPS、`COOKIE_SECURE=true`、`ENABLE_DOCS=false`、`SEED_ON_START=false`、限制 `CORS_ORIGIN`，不发布 DB 端口，并通过反向代理（Nginx/Traefik 等）对外暴露 Web；仅在受信代理后才设置 `TRUST_PROXY`；`JWT` 当前 8h 有效，P2 应缩短并加会话撤销（见 D8 CR-12）。
- **现场边界**：现场急停、防护与安全联锁由甲方现场控制系统执行；平台仅负责实验安排、派发/停止派发、记录反馈与提示核实。
- **一期安全口径**：对象级授权已实现（EXPERIMENTER 仅本人申请、RESEARCHER 取消仅本人、FIELD 设备写/现场动作限所辖实验区）；状态流转用行锁串行化，并发重复动作返回 409；告警按 `OPEN→IN_PROGRESS→RESOLVED→CLOSED` 严格迁移并保留处理/关闭信息；未引入 Idempotency-Key/会话撤销/审计防篡改（P2）。
