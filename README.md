# 具身智能实验室数字孪生调度平台

> 统一管理实验申请、设备与工位安排、现场进度和实验结果；支持数字孪生地图、虚拟实验与批量评测、算法版本与实验资料、运营管理。
>
> **当前状态：一期脚手架（Phase 1）** —— 前后端可运行底座 + 核心纵向切片（登录/RBAC、实验申请与状态流转、设备、2D 数字孪生地图、虚拟评测、算法审批、告警与审计）。开发前文档基线见 [`docs/README.md`](docs/README.md)，一期说明见 [`docs/07-一期脚手架与开发指南.md`](docs/07-一期脚手架与开发指南.md)。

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
cp .env.example .env            # 首次；生产请修改 JWT_SECRET 与数据库密码
docker compose up -d --build
# Web  http://localhost:3000
# API  http://localhost:4000/health   |   Swagger: http://localhost:4000/docs
```

`api` 容器启动时自动执行数据库迁移与幂等 seed。停止：`docker compose down`；清库重来：`docker compose down -v`。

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
| `admin` | `Admin@12345` | 平台管理员（全部权限） |
| `operator` | `Operator@12345` | 实验运营负责人（排期/开工/完成/驳回/算法审批/告警） |
| `field` | `Field@12345` | 现场设备负责人（中断/恢复/异常结束/设备维护） |
| `researcher` | `Researcher@12345` | 研发人员（创建实验/提交算法） |
| `experimenter` | `Experimenter@12345` | 实验人员（创建实验/申请取消） |
| `manager` | `Manager@12345` | 项目负责人（只读/审计） |

> 演示密码仅用于本地脚手架；正式环境务必改密、轮换 `JWT_SECRET`、启用 HTTPS 与 `COOKIE_SECURE=true`。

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

- **自动**：`pnpm typecheck && pnpm lint && pnpm test && pnpm build`；`node scripts/smoke.mjs --mutate`。
- **手工**：登录 → 新建实验 → 切换 `operator` 排期/开工 → `field` 中断/恢复/异常结束 → `operator` 完成；查看告警、审计、数字孪生地图、虚拟批次、算法审批。
- 详见 [D7 §6](docs/07-一期脚手架与开发指南.md) 与 `docs/08-一期脚手架代码评审报告.md`。

## 文档

- [docs/README.md](docs/README.md) —— 文档总入口（D0–D8 导航、核心基线、P0 事项）
- [docs/07-一期脚手架与开发指南.md](docs/07-一期脚手架与开发指南.md) —— 本文档套件的工程落地说明（技术选型、结构、API、页面、覆盖矩阵、限制）
- [docs/08-一期脚手架代码评审报告.md](docs/08-一期脚手架代码评审报告.md) —— 独立代码评审与验证记录
- [docs/02-架构设计文档.md](docs/02-架构设计文档.md) —— 逻辑架构、组件、ADR（已按本栈更新）
- 开发前文档：D0 总览、D1 需求分析、D3 验证与验收、D4 实施计划、D5 接口与数据设计、D6 评审报告；参考：合同、项目说明书 V3.1。

## 一期范围与后续

**已实现**：工程底座、认证与 RBAC、REST/OpenAPI、39 实体数据模型 + 迁移/种子、实验申请与状态机（含执行失败经 `INTERRUPTED` 核实后转 `FAILED`）、设备管理、2D 数字孪生、虚拟批次只读、算法提交/审批、告警/用户/审计、Docker Compose、Vitest + 冒烟。

**后续（P2/P3）**：调度引擎（排队/优先级/资源占用/失联检测/派发）、现场控制系统与现有系统接口（IF-01～07）、虚拟执行引擎与重跑、文件存储/导出/留存（MinIO/Redis/队列/WebSocket）、历史回看、模板/用户管理界面、Playwright E2E、压测与安全加固。完整清单见 [D7 §7–§9](docs/07-一期脚手架与开发指南.md)。

## 安全与保密

- 本仓库含项目业务与技术资料，按合同第七条保密义务管理；未经许可不得向第三方披露或用于本项目以外目的。
- 生产部署：必须更换 `JWT_SECRET` 与数据库口令、启用 HTTPS、`COOKIE_SECURE=true`、限制 `CORS_ORIGIN`，并通过反向代理（Nginx/Traefik 等）对外暴露 Web；不要直接暴露数据库端口。
- 现场急停、防护与安全联锁由甲方现场控制系统执行；平台仅负责实验安排、派发/停止派发、记录反馈与提示核实。
