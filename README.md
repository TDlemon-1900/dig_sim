# 具身智能实验室数字孪生调度平台

面向具身智能实验室的 **实验全流程管理、资源调度与数字孪生可视化大屏**。统一承载实验申请、排期预约、现场/模拟执行、设备与实验区、算法版本、告警、审计与权限治理。

> **当前状态：Phase 1 已完成技术基线；Phase 2 部分实现、未验收。**
>
> 用户最新口径：**现场接入暂缓；数字孪生 = 可视化大屏 + 虚拟时钟驱动的实时仿真**。
>
> 本仓库是工程预览与开发仓库，不代表合同 P0/QM/真实现场验收。

![数字孪生调度实时仿真大屏](artifacts/twin-screen-e2e.png)

## 这个软件是干什么的

一句话：**这是一个给具身智能实验室用的“实验排期、资源调度和运行管理软件”。**

它管的是实验室层面的：一个实验申请，**什么时候做、在哪做、用什么做、谁来做、做到哪一步、出问题怎么办、结果怎么留痕**。例如多个实验同时申请，但机器人、工位、实验区数量有限，平台负责让它们有序排队、合理排期、占用资源不冲突、执行过程可跟踪、异常可处理、结果可追溯。

它**不是**设备控制软件，不替代现场急停、安全联锁和机器人底层控制；也不是脱离业务的 3D 展示。数字孪生大屏只是把调度过程“看得见”。详见 [业务全景与主流程](docs/09-业务全景与主流程.md)。

## 项目做什么

具身智能实验通常涉及机器人、实验设备、实验区、现场/实验人员和算法版本。本平台把这些要素收口到同一条业务闭环：

- **实验申请与排期**：申请、审批、优先级、队列、排期、改期、重排
- **资源预约与维护**：设备/工位预约排他、维护阻断与恢复、中断保留 `HELD`
- **执行与现场事件**：步骤反馈、交接确认、人工接管、停止回执、安全联锁、失联 sweeper、恢复确认
- **数字孪生大屏**：虚拟时钟驱动的实时调度推演、设备/工位/共享区占用、事件时间线与调度规则说明
- **权限与数据范围**：角色/权限矩阵、项目与实验区成员、动态 `data_scope`、临时权限工单、会话安全
- **治理与审计**：审计哈希链异步追加/校验/导出、幂等中间件、过期清理、安全审计事件
- **Phase 1 既有能力**：2D 数字孪生地图、虚拟评测、算法版本审批、设备台账、告警三步处理、运营与审计台账

## 数字孪生实时仿真大屏

入口：**`/twin/screen`**（登录后左侧菜单「调度仿真大屏」）。

- 纯函数虚拟时钟推演 API：`GET /api/v1/twin/simulation?labAreaId=&at=`
- 可选 SSE 实时推送：`GET /api/v1/twin/simulation/stream`
- 默认 1s tick 轮询；可切换「SSE 实时推送」，断线自动回落轮询
- 播放/暂停/回到起点/循环/60×、300×、900× 倍速/全屏/窗口范围滑块
- KPI、调度队列与等待原因、实时地图占用、申请时间轴、执行/即将开始面板、事件流、调度规则

**边界**：当前是**虚拟时钟调度推演**，输入为平台中的排期、预约、流程定义与布局，不读取现场遥测、不写回真实业务状态；`SCHEDULED/RUNNING` 超过计划结束时间显示为「仿真完成」。真实 IF-01 现场接入暂缓。

<details>
<summary>查看 390px 窄屏截图</summary>

![数字孪生调度实时仿真大屏 390px](artifacts/twin-screen-e2e-390.png)

</details>

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | React 19 + TypeScript + Next.js 16 (App Router) + Tailwind CSS 4 + TanStack Query + React Hook Form + Zod + Radix UI |
| 后端 | Node.js 22+ + TypeScript + Fastify 5 + Zod 4 + OpenAPI/Swagger + JWT Cookie + RBAC + pino |
| 数据 | PostgreSQL 16 + Prisma ORM 7 + Prisma Migrate + 幂等 seed |
| Worker | `apps/worker`：Scheduler tick、Outbox、link sweeper、会话/幂等清理、工单到期、审计链 Worker、可选 IF-01 内存模拟器 |
| 工程 | pnpm workspace 单仓 + Vitest + Playwright-core（Chrome/Edge headless 冒烟） + ESLint/Prettier + Docker Compose |

## 仓库结构

```text
apps/api          Fastify API、Prisma schema/migrations、服务与单测/集成测试
apps/web          Next.js 前端（/scheduling、/twin/screen 等）
apps/worker       Scheduler / Outbox / sweeper / 审计链 Worker
packages/shared   角色、权限、状态机、DTO、Zod、API 路由共享契约
spec/             SDD 规格：Phase 1 与 phase-2/（requirements / architecture / tasks / implementation-log）
docs/             需求、架构、接口、评审、一期脚手架与开发指南
scripts/          setup-env、smoke 与 e2e-twin-simulation
artifacts/        E2E 截图等可复核证据
docker-compose.yml   PostgreSQL + API + Web
```

## 快速开始

### 方式 A：Docker Compose

```bash
node scripts/setup-env.mjs      # 首次：生成 .env（不覆盖已有 .env）
docker compose up -d --build
# Web:  http://localhost:3000
# API:  http://localhost:4000/health
# Docs: http://localhost:4000/docs
```

`api` 容器启动时执行数据库迁移与幂等 seed。停止：`docker compose down`；清库重来：`docker compose down -v`。

> 生产部署必须修改演示口令、轮换 `JWT_SECRET`、启用 HTTPS、设置 `COOKIE_SECURE=true`、`ENABLE_DOCS=false`、`SEED_ON_START=false`，并配置可信代理/来源白名单。

### 方式 B：本地开发

```bash
pnpm install
pnpm setup                      # 生成 .env、构建 shared、prisma generate
pnpm docker:db                  # 启动本地 PostgreSQL（localhost:5432）
pnpm db:deploy && pnpm db:seed  # 迁移 + 演示数据
pnpm dev                        # API :4000 + Web :3000
```

要求 Node.js ≥ 22、pnpm 11、Docker 或可用的 PostgreSQL 16。

查看数字孪生大屏：登录后访问 **http://localhost:3000/twin/screen**。

## 演示账号（仅本地/演示环境）

| 用户名 | 密码 | 角色 |
|---|---|---|
| `admin` | `Admin@12345` | 平台管理员（运营/账号/设备维护/告警/审计） |
| `operator` | `Operator@12345` | 实验运营负责人（排期/开工/完成/驳回/算法审批/告警/审计） |
| `field` | `Field@12345` | 现场设备负责人（中断/恢复/异常结束/确认取消/设备维护；A 区数据范围） |
| `researcher` | `Researcher@12345` | 研发人员（创建实验/提交算法/查看虚拟评测） |
| `experimenter` | `Experimenter@12345` | 实验人员（创建实验/查看本人申请/申请取消） |
| `manager` | `Manager@12345` | 项目负责人（只读/审计） |

> 演示密码仅用于本地开发与演示；公开部署前必须改密并轮换密钥。

## 验证

```bash
pnpm typecheck
pnpm lint
pnpm --filter @lab/api test          # 当前 212 项 API 测试 / 43 个测试文件
pnpm --filter @lab/web build
pnpm verify:empty-migrate            # 临时空库 migrate+seed PASS
pnpm b06:queue-cleanup -- --expect=0 # B-06 Phase 1 已执行；幂等预检应 0（apply 需 --apply --expect=N，见 docs/11）
pnpm b06:clear-shared-caches -- --expect=0 # B-06 Phase 3 已执行；旧缓存预检应 0（apply 需 --apply --expect=N，见 docs/10 §10）
pnpm e2e:twin                        # Chrome/Edge headless 大屏真实浏览器冒烟（需先启动 API/Web）
pnpm e2e:workbench                   # 角色工作台真实浏览器冒烟（需先启动 API/Web）
pnpm e2e:scheduling                  # 调度中心预约日历真实浏览器冒烟（需先启动 API/Web）
pnpm e2e:experiment                  # 实验执行工作台真实浏览器冒烟（需先启动 API/Web）
pnpm e2e:operations                  # 管理治理入口真实浏览器冒烟（需先启动 API/Web）
pnpm e2e:delivery                    # 生产交付文案巡检：登录页/概览/运营管理/工作台/排期/虚拟评测/孪生地图
```

当前验证快照：

- API 测试 **212/212**（43 个测试文件）
- `pnpm typecheck`、`pnpm lint`、`pnpm --filter @lab/web build` 通过
- `pnpm verify:empty-migrate`：**PASS**（52 表 / 8 角色 / 31 权限 / 80 授权 / 8 用户）
- `pnpm e2e:twin`：Chrome headless **PASS**
  - 虚拟时钟推进 / 暂停 / 恢复 / 窗口滑块
  - SSE 推送：09:40 → 09:50 后暂停稳定
  - 390×844 视口无横向溢出
  - `ariaSnapshot` 5 项可访问性断言 + Enter 键盘暂停
  - `consoleErrors=[]`、`pageErrors=[]`
- `pnpm e2e:workbench`：operator 登录 → `/workbench` → 5 个阶段分组可见、console/page errors 0（截图 `artifacts/workbench-e2e.png`）
- `pnpm e2e:scheduling`：operator 登录 → `/scheduling` → 资源预约日历可见、预约条 18 个、console/page errors 0（截图 `artifacts/scheduling-board-e2e.png`）
- `pnpm e2e:experiment`：operator 从 `/workbench` 选有预约实验 → 详情页执行工作台 5 个字段可见、reservations=3、console/page errors 0（截图 `artifacts/experiment-workbench-e2e.png`）
- `pnpm e2e:operations`：implementer 创建真实临时权限工单 → admin 在 `/operations?tab=tickets` 通过并撤销 → 项目与成员、后台任务、数据一致性对账可见（5 规则 / ERROR 0 / WARN 0 / INFO 0 / 5 规则一致）、console/page errors 0（截图 `artifacts/operations-tickets-e2e.png`、`operations-projects-e2e.png`、`operations-worker-e2e.png`、`operations-consistency-e2e.png`）
- `pnpm e2e:delivery`：登录页、概览、后台任务、数据对账、工作台、排期、虚拟评测、孪生地图、实验列表与 404 页均未检出脚手架/演示/内部文档/API/数据库术语；登录页不再展示演示账号或快捷填充；console/page errors 0（截图 `artifacts/delivery-login.png`、`delivery-dashboard.png`、`delivery-workbench.png`、`delivery-virtual.png`、`delivery-operations-worker.png`、`delivery-operations-consistency.png`）
- 截图证据：[桌面端](artifacts/twin-screen-e2e.png) · [390px 窄屏](artifacts/twin-screen-e2e-390.png)

> E2E 默认使用已安装的 Chrome/Edge（`E2E_CHROME` 可指定路径），不需要下载浏览器。`pnpm e2e:twin` 默认访问 `http://127.0.0.1:3000`；隔离端口可用 `E2E_BASE_URL`。

## 规格与文档

- [Phase 2 需求分析（实施回写）](spec/phase-2/01-requirements.md)
- [Phase 2 架构设计（Target + partial as-built）](spec/phase-2/02-architecture.md)
- [Phase 2 任务清单（进展见 §7，任务仍为 `[ ]`）](spec/phase-2/03-tasks.md)
- [Phase 2 实现日志与验证证据](spec/phase-2/04-implementation-log.md)
- [Phase 1 需求](spec/01-requirements.md) · [架构](spec/02-architecture.md) · [任务](spec/03-tasks.md)
- [业务全景与主流程（工作稿）](docs/09-业务全景与主流程.md)
- [单一事实来源与数据一致性（B-06 设计评审/对账 + Phase 2/3 执行 + 交付文案清理记录）](docs/10-单一事实来源与数据一致性.md)
- [B-06 Phase 1 历史队列清理迁移实施方案（已执行，含执行记录）](docs/11-B-06-Phase-1-历史队列清理迁移实施方案.md)
- [一期脚手架与开发指南](docs/07-一期脚手架与开发指南.md)
- [文档总入口](docs/README.md) · [接口与数据设计](docs/05-接口与数据设计.md)

## 当前状态与边界

**已形成证据的 Phase 2 工程增量**：

- **2A / 调度**：迁移与约束、31 权限×8 角色×80 授权、Scheduler/Worker、优先级队列、预约排他（RESERVED/ACTIVE/HELD）、改期重排、维护生命周期、Outbox、`/scheduling` 页面、`data_scope` 与动态授权
- **数字孪生**：`/twin/screen` 可视化大屏、`/twin/simulation` 虚拟时钟推演 API、可选 SSE 流、真实浏览器冒烟 E2E、390px 与基础无障碍检查
- **2B / IF-01（模拟器）**：内存模拟器、`/internal/if01/inbound`、FieldEvent 幂等、M05–M12 主要投影、M06/M10 自动中断、心跳 sweeper、R4 recovery-confirm/RESUME、M04 发送租约/重试
- **2C / 治理**：auth_session/refresh 轮换/TTL/CSRF/idle、用户/角色/项目/实验区/成员/工单管理 API、工单到期清理、审计哈希链 Worker/校验/CSV 导出、可选 Idempotency-Key、Worker/调度积压只读状态
- **业务主线第一版（B-01～B-06）**：`PENDING` UI 语义统一为“待排期”、共享阶段责任人/下一步元数据；`/workbench` 角色工作台；`/scheduling` 资源预约日历；实验详情「执行工作台」；`/operations` 管理治理入口（项目与成员、权限工单审批/拒绝/撤销、Worker 状态）；B-06 一致性对账（5 规则只读巡检 + START 队列收敛 + **Phase 1 历史队列清理已执行**，对账 5/5 一致）；**Phase 2 第一切面已切换读路径**（`resource-occupancy` 权威读模型：`/twin/map`、设备 PATCH 占用保护、失联 sweeper、M10 安全联锁、调度候选）；**Phase 3 已执行**（剩余写路径切预约权威；停写并清理共享区 `occupantCount/currentRunIds` 旧缓存 4 条 + 4 条审计；`b06:clear-shared-caches`、seed 与对账规则同步；兼容 `current*` 投影保留，Phase 4 删列待后续）
- **测试/CI**：独立 PostgreSQL 的 CI 步骤、空库验证、审计链回填校验步骤、Chrome headless E2E 冒烟

**仍未完成（不得当作验收）**：

- 真实 IF-01 Adapter 与现场联调（按用户口径暂缓）、现场工作台 `/field`
- 共享区 `capacity` 自动分配 / 满额触发
- Worker 真实 heartbeat / 存活告警；完整管理 UI、工单/会话 UI、完整 E2E/a11y
- 幂等强制化与重放前路由级权限复核
- 审计链 DB 触发器/数据库角色级防篡改、历史导出/下载/重放审计全覆盖
- 虚拟执行、资料/导出/留存、模板、通知、运维基线等

**数字孪生当前是仿真，不是现场实况**：真实遥测、现场急停/联锁不由本平台替代。任务复选框仍保持 `[ ]`，P0 未确认项仍按默认假设记录。

## 安全与保密

- 仓库包含项目业务与技术资料，按合同保密条款管理；未经许可不得向第三方披露或用于本项目以外目的。
- 本地演示仅绑定 `127.0.0.1`；演示账号及密码不要用于公网。
- 现场安全边界：现场急停、防护与安全联锁由甲方现场控制系统执行；平台只负责实验安排、派发/停止派发、记录反馈并提示核实。

## 许可 / 使用

本仓库为项目内部开发与评审用仓库；未另行授予开源许可，默认保留所有权利。
