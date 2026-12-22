# Phase 1 Architecture Design

| 项目 | 内容 |
|---|---|
| Document ID | `SPEC-P1-ARCH` |
| SDD Level | Architecture（架构设计 / HOW） |
| Version | 1.0 |
| Date | 2026-12-22 |
| Status | As-built architecture for Phase 1（已实现、已加固、已评审）；P2 演进钩子见 §14 |
| Owner | 乙方开发组（lead 维护；backend-dev / frontend-dev 实现；reviewer / code-reviewer 评审） |
| 输入 | [01-requirements.md](./01-requirements.md)、D2 V0.1.3（ADR-01～14）、D5 V0.1.2、D7 V0.2、D8 V0.3 |
| 输出 | [03-tasks.md](./03-tasks.md)、`apps/api`、`apps/web`、`packages/shared`、`docker-compose.yml`、`scripts/` |
| 效力 | 与合同/签认文档冲突时以合同/签认文档为准；架构变更须同步更新本文件与 D7/D8 |

---

## 1. 目标、原则与约束

**目标**：在无公网、可离线复制的约束下，交付一个"可运行、可演示、可评审、可演进"的一期全栈系统：Next.js 工作台 + Fastify REST API + PostgreSQL/Prisma + 共享契约 + Docker Compose，并用测试/评审证据支撑其正确性。

| 原则 | 落地 |
|---|---|
| 模块化单体优先 | 一个 API 服务 + 清晰模块/路由边界（C01–C14 逻辑组件映射到路由/库/页面），P2 再按需拆 Worker/适配器 |
| 契约单一事实源 | 角色/权限/状态机/DTO/Zod/API 路由集中在 `packages/shared`；后端校验与前端表单/类型同源 |
| 安全默认（fail-closed） | 生产拒绝弱 JWT；RBAC DB 权威默认拒绝；权限不足 403；对象级授权；CSRF Origin；默认仅本机绑定；镜像不含 `.env` |
| 状态与资源一致 | 状态迁移、资源占用/释放、队列/预约、告警、审计同事务；行锁串行化；条件更新 |
| 可离线/可复制 | 无 Google 字体/CDN；Compose 预载镜像即可运行；报告本地卷；环境变量注入；`setup-env` 生成随机密钥 |
| 可验证/可追溯 | SDD 需求 ID → 架构设计 → 任务 → 测试/评审证据；D6/D7/D8 与代码同步 |
| 诚实边界 | 无 MinIO/Redis/MQTT/WS/真实现场接入；Phase 1 报告为本地文件、虚拟只读；不宣称生产/验收基线 |

**约束**：技术栈项目指定 React/TypeScript/Next.js/Node.js/PostgreSQL/REST/Docker；Node ≥22（镜像 `node:24-alpine`）；PostgreSQL 16；单项目/单角色/2 实验区（Phase 1 简化）；无公网；合同 P0 未签认；报告/资料不能在 P1 上传到对象存储。

---

## 2. 系统上下文与容器视图

```text
┌────────────────────────────────────────────── 甲方内网 / 本机（离线可复制） ──────────────────────────────────────────────┐
│                                                                                                                          │
│   ┌──────────────┐   HTTPS/HTTP :3000   ┌───────────────────────────┐   /api/v1 代理（rewrites）   ┌───────────────────┐  │
│   │ 浏览器        │ ───────────────────► │  web  (Next.js 16)        │ ───────────────────────────► │ api (Fastify 5)    │  │
│   │ 6 角色用户     │ ◄─────────────────── │  App Router + React 19    │ ◄─────────────────────────── │ Node 24 + TS       │  │
│   └──────────────┘   httpOnly Cookie     │  9 页面 + 登录/守卫       │   JSON 信封                  │ REST + OpenAPI     │  │
│                                          └───────────────────────────┘                              └─────────┬─────────┘  │
│                                                                                                             │ Prisma 7    │
│                                                                                                             ▼             │
│                                                                                                  ┌───────────────────┐  │
│                                                                                                  │ db (PostgreSQL 16)│  │
│                                                                                                  │ 40 业务表 / 2 迁移│  │
│                                                                                                  └───────────────────┘  │
│                                                                                                             │             │
│                                                                                                  ┌──────────▼──────────┐  │
│                                                                                                  │ lab_assets 卷       │  │
│                                                                                                  │ storage/reports/*.md│  │
│                                                                                                  └─────────────────────┘  │
│                                                                                                                          │
└──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘

P2+（虚线，当前未接入）：IF-01 现场控制系统、IF-02～05 预约/存储/训练/虚拟环境、MQTT/OPC UA、Redis/BullMQ、MinIO、
WebSocket/SSE、Nginx/TLS、Prometheus/Grafana、真实导出/备份/运维管理。适配层位置与接口规范已在 D2/D5 预留。
```

**信任边界**：浏览器 ↔ Web 为同源（Cookie 会话）；Web ↔ API 为内网 Compose 网络（`API_INTERNAL_URL=http://api:4000`），也可直连 API（CORS + Bearer/Cookie + Origin 校验）；API ↔ DB 为内网；现场控制系统/甲方系统为 P2 外部边界（平台不替代急停/防护/联锁）。

---

## 3. 技术栈与关键架构决策

| 层 | 选型 | 版本 | 说明 |
|---|---|---|---|
| 前端 | React + TypeScript + Next.js（App Router）+ Tailwind CSS 4 | React 19.3.1 / TS 5.9.3 / Next 16.5.3 / Tailwind 4.3.5 | `output: 'standalone'`；Turbopack + `@tailwindcss/turbopack`；rewrites 同源代理 API；不引入外部字体/CDN |
| 前端库 | TanStack Query 5、React Hook Form + Zod 4、Radix UI（Dialog/Dropdown/Tabs）、Recharts、sonner、lucide-react、clsx/tailwind-merge | 见 `apps/web/package.json` | 服务端状态/缓存失效、表单校验、UI 原语、图表、Toast |
| 后端 | Node.js + TypeScript + Fastify 5 | Node ≥22（镜像 24）/ Fastify 5.12.10 | 模块化单体；Zod 4 + `fastify-type-provider-zod`；pino；helmet/CORS/rate-limit/cookie/jwt |
| 数据 | PostgreSQL 16 + Prisma ORM 7 | Prisma 7.10.1 + `@prisma/adapter-pg` + `pg` | `prisma-client` 生成 TS 客户端；`prisma7.config.ts`；Prisma Migrate；`prisma/seed.ts` |
| 共享 | `@lab/shared`（pnpm workspace） | 0.1.0 | 角色/权限元数据、状态机、DTO、Zod schema、API 路由/路径、安全边界提示 |
| 认证 | JWT HS256 + httpOnly Cookie `lab_session`（SameSite=Lax、Path=/、Secure 可配）+ Bearer 兼容 | `@fastify/jwt` + `@fastify/cookie` | 8h 有效；不存 refresh token；登出不撤销已签发 JWT（P2） |
| 测试 | Vitest 5（API 单测/集成/加固）+ `scripts/smoke.mjs` + `apps/api/scripts/verify-api.mjs` + 临时无头 Chrome 回归 | 见根 `package.json` | 98 测试、84 校验、21/34 冒烟；CI/E2E 入库为 P2 |
| 部署 | Docker + Docker Compose（db/api/web + `lab_assets` 卷） | Compose v5.5+ | `node:24-alpine`、`postgres:16-alpine`；非 root 运行 API；健康检查；仅绑定 `BIND_HOST`（默认 127.0.0.1） |

### 3.1 实现级架构决策（Phase 1）

> D2 ADR-01～14 继续有效（React/Next、模块化单体、Node/Fastify、PostgreSQL、Redis/MinIO/MQTT/WebSocket 为 P2、Docker 离线、本地账号 JWT/RBAC、虚拟/实机隔离、全栈 TS + pnpm workspace、Prisma 7）。以下是 Phase 1 落地时补充的实现级决策。

| ID | 决策 | 理由 | 代价 / P2 演进 |
|---|---|---|---|
| ADR-P1-01 | 浏览器经 Next `rewrites` 同源访问 `/api/v1`，Cookie 由 Web 域下发 | 免 CORS/Cookie 跨域；前端无需持有 token | 直连 API（如 Swagger）需 Bearer 或允许其 Origin；CSRF 仍需 Origin 校验 |
| ADR-P1-02 | 状态迁移用"申请行锁 + 事务内复核"而非先查后写；P2034/40P01 有限重试 | 简单、强一致；避免重复中断/告警/派发与死锁 | 无 `Idempotency-Key` 重放窗口；高并发多实例需锁/队列升级（P2） |
| ADR-P1-03 | 资源/队列/预约采用"可用设备条件占用 + 只释放本申请资源"；种子无空闲移动机器人 | 与 D5 SQ/APP 语义一致；防抢占；演示 PENDING+等待原因 | 自动排队/优先级/预约时段排他/失联检测在 P2 |
| ADR-P1-04 | 告警手动严格三步 + 系统自动解决 + ALT-03 关闭前置；`dedupeKey` 去重（P1 无重复触发入口） | 与 D5 §5.7 一致；留痕可追溯 | 现场事件/心跳接入后才能演示 ×N（P2）；R4 告警只读为职责分离决定 |
| ADR-P1-05 | RBAC 以 DB `role_permission` 为唯一权威、默认拒绝；不保留 shared 回退 | 避免"清权反放权"（fail-open）；支持角色停用 | 种子/迁移需保证权限写入；P2 角色管理需审计与缓存失效 |
| ADR-P1-06 | 有效期 8h JWT + Cookie；登录响应 `data.token` 仅供脚本 | 离线简单；脚本/Bearer 便于校验 | 无会话撤销/refresh/SSO；P2 加 tokenVersion/session/短 TTL |
| ADR-P1-07 | 报告为本地真实 Markdown 文件（`STORAGE_DIR`）+ sha256/大小；Docker 命名卷 | 无 MinIO 下仍可核对、可复现、可演示；不伪造 100% | 无上传/下载/对象存储/导出/留存；P2 切 MinIO |
| ADR-P1-08 | 设备 PATCH 禁止手动 `OCCUPIED`；活跃占用/在途派发禁止改状态/区/类型；FIELD 写限区 | 避免绕过流程/资源台账不一致 | 维护停用完整流程/维护台账在 P2 |
| ADR-P1-09 | 进入终态（COMPLETED/FAILED/CANCELLED）收口 QueueEntry=CANCELLED；释放仅本申请资源 | 队列/预约/设备一致，避免泄漏 | 自动排队/重排/预约在 P2 |
| ADR-P1-10 | 读范围 Phase 1 简化：R1 仅本人；R2/R4/R5/R6 项目内可读；写/取消严格 | 单项目/单团队演示；控制写风险 | data_scope（项目×实验区×本人/团队）P2；D5 目标模型保留 |
| ADR-P1-11 | 测试/校验对报告统一按 `STORAGE_DIR/reports/<fileName>` 解析；`storageUri` 仅信息字段 | 宿主/容器可移植；避免绝对路径耦合 | 跨宿主→容器需同步报告（D7 §6.2）；CI 独立库 P2 |
| ADR-P1-12 | 生产安全默认：弱 JWT 拒绝、`COOKIE_SECURE` 默认 true、`ENABLE_DOCS` 默认 false、`TRUST_PROXY` 默认 false、`CORS_ORIGIN=*` 报错 | 防默认配置上公网；防 XFF 绕过限流 | 本地演示 via Compose 显式放宽（含注释/D7 说明）；HTTPS/反代/会话撤销 P2 |

---

## 4. 仓库结构与模块边界

```text
lab-digital-twin/
├─ apps/
│  ├─ api/  Fastify 后端
│  │  ├─ prisma/{schema.prisma, migrations/(init,hardening), seed.ts}
│  │  ├─ src/
│  │  │  ├─ server.ts / app.ts            启动 / buildApp（插件、钩子、路由、错误）
│  │  │  ├─ config/env.ts                 Zod 环境校验与生产安全策略
│  │  │  ├─ db/prisma.ts                  PrismaClient + PrismaPg 适配器
│  │  │  ├─ plugins/{auth,errors}.ts      认证装饰器 / 统一错误与 requestId
│  │  │  ├─ lib/                          dto（映射/权限加载）、access（对象级授权）、auth、audit、alerts（去重/告警）、
│  │  │  │                                tx（行锁/重试）、report（真实报告）、ids、scope、errors、response、session、format、openapi
│  │  │  ├─ routes/                       auth, dashboard, lookups, devices, twin, experiments, virtual-batches,
│  │  │  │                                algorithm-versions, alerts, ops, health
│  │  │  └─ types/                        Fastify/Auth 类型扩展
│  │  ├─ tests/{unit/domain.test.ts, integration/api.test.ts, integration/hardening.test.ts}
│  │  ├─ scripts/{verify-api.mjs, cleanup-verify-artifacts.ts, ...}
│  │  ├─ storage/reports/                 运行时报告（gitignore；Docker 卷）
│  │  └─ Dockerfile
│  └─ web/  Next.js 16 前端
│     ├─ src/app/{layout.tsx, providers.tsx, page.tsx, login/, (app)/{layout.tsx, dashboard, experiments[/new|/[id]], devices, twin, virtual, algorithms, operations}, error.tsx, not-found.tsx}
│     ├─ src/components/{app-shell, session-provider, brand-mark, ui/*, devices/*, algorithms/*, operations/*, twin/twin-map-svg}
│     ├─ src/lib/{api, auth, nav, status, format, device-icons, use-debounced-value, cn}
│     ├─ next.config.ts（standalone / rewrites / Tailwind / 安全头）
│     └─ Dockerfile
├─ packages/shared/  @lab/shared：constants（角色/权限/枚举/默认能力）、transitions（状态机/动作）、dto、schemas（Zod）、api（路由/路径）
├─ scripts/{setup-env.mjs, smoke.mjs}
├─ docker-compose.yml / .env.example / .dockerignore / .gitignore / tsconfig.base.json
├─ docs/  D0–D8、合同/说明书参考
├─ spec/  01-requirements.md / 02-architecture.md / 03-tasks.md（本 SDD 规格）
└─ README.md
```

**依赖规则**：`routes → lib → db`；`plugins` 只做横切；`lib` 不依赖 Fastify 请求对象（除类型/错误）；`packages/shared` 不依赖前后端运行时；`apps/web` 仅通过 `lib/api.ts` 访问 API，不直接引用 Prisma/DTO 之外的后端内部；前后端共享 DTO/枚举/状态机/权限，但各自保留展示映射（`lib/status.ts`）。

---

## 5. 前端架构（Next.js 16）

### 5.1 路由与渲染

| 路由 | 类型 | 说明 |
|---|---|---|
| `/` | 动态 | 按登录态 307 → `/dashboard` 或 `/login` |
| `/login` | 动态 | 登录表单 + 演示账号快捷填充；已登录 → `/dashboard`；`?expired=1` 提示 |
| `/dashboard` | 动态（客户端查询） | KPI、状态分布、设备分布、最近实验、告警、批次；按权限收敛 |
| `/experiments`、`/experiments/new`、`/experiments/[id]` | 动态 | 列表（筛选/搜索/分页/URL 同步）、新建（RHF+Zod）、详情（`allowedActions` 操作/时间线/资料/审计） |
| `/devices` | 动态 | 设备卡片/筛选/详情/新增/编辑（占用锁定、越区 403 提示） |
| `/twin` | 动态 | A/B 切换、SVG 地图、15s 轮询、选中设备、图例、模式徽标 |
| `/virtual` | 动态 | 批次列表/详情、失败原因、runs（`?batch=` 深链） |
| `/algorithms` | 动态 | 状态 tabs/搜索/提交/批准/驳回 |
| `/operations` | 动态 | Tabs：用户/告警/审计（按权限显隐；`?tab=`） |

- **服务端守卫**：`src/app/(app)/layout.tsx` 读取 `lab_session` Cookie → `fetch(API_INTERNAL_URL/api/v1/auth/me, { cache: 'no-store' })`；401/失败 → `redirect('/login')`；成功将 `user` 交客户端 `SessionProvider`/`AppShell`。`export const dynamic = 'force-dynamic'` 确保构建期不依赖 API；`next build` 可在无后端时通过。
- **客户端状态**：TanStack Query（staleTime 30s、retry 1、refetchOnWindowFocus false）；写操作 `invalidateQueries` + 局部缓存回写；`useMutation` + Toast（sonner）；401 统一事件 → `/login?expired=1`；退出 POST `/auth/logout` → 清 Query 缓存 → `/login`。
- **表单**：React Hook Form + `zodResolver`（shared schema）；服务端 `VALIDATION_ERROR.details` 映射到字段/顶部；RHF 校验 + 服务器错误双重展示。
- **权限 UI**：`useSession()` 提供 `permissions`/`hasPermission`；`nav.ts` 按 `permissions`/`anyOf` 过滤；按钮由 `allowedActions`（详情）或权限控制；直链无权限显示 `PermissionDenied`；**安全仍由后端强制**。
- **展示**：Tailwind 4 `@theme` token（墨绿侧栏/暖石内容/青绿主色/琥珀警示）；Radix Dialog/Dropdown/Tabs；Recharts；lucide；无外部字体/CDN；响应式（≤1024 侧栏抽屉、390 可用）。
- **安全头（next.config `headers()`）**：CSP（`default-src 'self'; script/style 'unsafe-inline'; img/font data:; connect 'self'; frame-ancestors 'none'` 等，dev 额外放行 `unsafe-eval`/ws）、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy`、`Permissions-Policy`；HSTS/TLS 由生产反代补。`poweredByHeader: false`。
- **可访问性/时区**：表单 label/`aria-describedby`/`aria-invalid`/`required`；地图根 `role="group"`、设备节点键盘可达；顶栏"今日"用 `useSyncExternalStore` 客户端计算（避免容器 UTC 跨日）；深度读屏/对比度审计 P2。

### 5.2 登录与请求流

```text
Browser ──POST /api/v1/auth/login (Next rewrite)──► API /auth/login
   │  ◄── 200 {data:{user, token}} + Set-Cookie lab_session (HttpOnly; SameSite=Lax; Path=/)
   ├─ router.replace('/dashboard'); router.refresh()
   ▼
Next server: (app)/layout ──GET API_INTERNAL_URL/api/v1/auth/me (Cookie 透传)──► API
   │  401 → redirect('/login'); 200 → render AppShell + SessionProvider
   ▼
Client pages ── fetch('/api/v1/...', {credentials:'include'}) ──► Next rewrite ──► API (Cookie/Origin)
```

---

## 6. 后端架构（Fastify 5）

### 6.1 启动与插件顺序

`server.ts` → `buildApp()`：`config/env` 校验（失败即退出）→ 创建 Fastify（`trustProxy` 来自 `TRUST_PROXY`、`genReqId`、pino redact）→ **cookie → cors → helmet → rate-limit → jwt → swagger（仅 `ENABLE_DOCS`）→ swagger-ui → 认证装饰器/统一错误/请求钩子 → CSRF preHandler → 路由**；监听 `API_HOST:API_PORT`；`onClose` 关闭 Prisma。

- **前缀**：`/health`、`/docs` 无前缀；业务路由统一 `/api/v1`。
- **Request ID**：`genReqId` 生成并通过 `x-request-id` 返回；错误体含 `requestId`。
- **CSRF（CR-18）**：全局 `preHandler`，对 Cookie 会话的写请求（POST/PATCH/PUT/DELETE）若携带 `Origin` 且不在 `CORS_ORIGIN` 白名单 → 403；无 `Origin`（curl/脚本/Bearer）放行；登录同规则。
- **限流**：全局 300/min；登录 20/min（超过 429 `RATE_LIMITED`）。
- **CORS**：`CORS_ORIGIN` 逗号列表 + credentials；生产禁止 `*`；默认白名单含 `http://localhost:3000` 与 `http://127.0.0.1:3000`。
- **Helmet**：API 安全头；CSP 兼容 `/docs` 内联脚本（生产默认关闭 `/docs`）。
- **日志**：pino；redact `authorization`/`cookie`/`set-cookie`；生产 JSON，开发 `pino-pretty`；不记录口令/token。

### 6.2 认证、RBAC 与对象级授权

- **认证**：`@fastify/jwt` HS256；每次请求按 `sub` 查 DB 用户（`include role`），校验 `user.isActive/status==='ACTIVE'` 与 `role.status==='ACTIVE'`，加载 DB `role_permission` 权限（DB 权威、空=无权限、默认拒绝）；失败 401。Bearer 与 Cookie 等价。
- **权限矩阵（CR-06；18 权限 × 6 角色，合计 52 条）**：

| Permission | ADMIN | OPERATOR | FIELD | RESEARCHER | EXPERIMENTER | MANAGER |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| `experiment:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `experiment:create` | — | — | — | ✓ | ✓ | — |
| `experiment:schedule` | — | ✓ | — | — | — | — |
| `experiment:field` | — | — | ✓ | — | — | — |
| `experiment:cancel` | — | ✓ | — | ✓ | ✓ | — |
| `experiment:confirm_cancel` | — | — | ✓ | — | — | — |
| `device:read` | ✓ | ✓ | ✓ | — | ✓ | ✓ |
| `device:write` | ✓ | — | ✓ | — | — | — |
| `template:read` | ✓ | ✓ | — | ✓ | ✓ | ✓ |
| `virtual:read` | ✓ | ✓ | — | ✓ | — | ✓ |
| `algorithm:read` | ✓ | ✓ | — | ✓ | — | ✓ |
| `algorithm:create` | — | — | — | ✓ | — | — |
| `algorithm:approve` | — | ✓ | — | — | — | — |
| `alerts:read` | ✓ | ✓ | ✓ | — | — | ✓ |
| `alerts:manage` | ✓ | ✓ | — | — | — | — |
| `ops:read` | ✓ | ✓ | ✓ | — | — | ✓ |
| `user:read` | ✓ | ✓ | — | — | — | ✓ |
| `audit:read` | ✓ | ✓ | — | — | — | ✓ |
| **合计** | **11** | **13** | **7** | **7** | **5** | **9** |

> 职责分离：R5 不执行排期/现场/确认取消/算法审批/建实验；R3 不写设备、不确认取消；R4 告警只读、仅所辖 A 区现场动作/设备写；R1 仅本人申请；R2 仅提交/取消本人申请且不得自审。R1 保留 `device:read`/`template:read` 只读用于提交与跟踪（P1 例外，D7 已披露）。

- **对象级授权（`lib/access.ts` + 路由内校验）**：
  * 实验列表/详情/统计：`EXPERIMENTER` 仅 `applicantId===actor.id`（他人详情 403）；其余 R2/R4/R5/R6 项目内可读。
  * `REQUEST_CANCEL`：`applicantId===actor.id` 或 `OPERATOR`；`RESEARCHER` 仅本人。
  * FIELD 现场动作（INTERRUPT/RESUME/FAIL/CONFIRM_CANCEL）与设备 POST/PATCH：`ProjectMember.labAreaIds` 必须包含目标实验区（种子 FIELD=仅 A 区）；越区 403。
  * 设备/孪生读：单项目内可读（data_scope 细化 P2）。
  * `/dashboard/summary`：按权限与本人收敛（R1 仅本人实验；无 `alerts:read`/`virtual:read`/`device:read`/`template:read` 时对应数据为空/0/false）。
- **前端仅为 UX**：所有授权以后端为准；`allowedActions` 由 shared 状态机 + 当前用户权限计算（FIELD 区范围在动作时校验，D8 已记录为 403 而非隐藏按钮）。

### 6.3 请求生命周期与错误映射

```text
request → onRequest/genReqId → cookie/cors/helmet/rate-limit/jwt → CSRF preHandler
        → route（preHandler: authenticate + requirePermission）→ Zod 校验 → handler
        → lib（事务/行锁/资源/告警/审计/报告）→ 响应信封 {data}/{data,meta} 或 {error}
        → onSend/错误处理：AppError → 映射；Zod → 400 VALIDATION_ERROR；Prisma → 404/409/503；未知 → 500（生产隐藏细节）
```

- **响应**：成功 `{data}`；列表 `{data, meta:{page,pageSize,total,totalPages}}`；错误 `{error:{code,message,details?,requestId}}`。
- **错误码**：`BAD_REQUEST / VALIDATION_ERROR / UNAUTHORIZED / FORBIDDEN / NOT_FOUND / CONFLICT / RATE_LIMITED / INTERNAL_ERROR / SERVICE_UNAVAILABLE`（**无 422**）。
- **映射**：`P2002→409`、`P2025→404`、`P2003/P2014→409`、`P2034/40P01/P2028→409（可重试，有限重试）`、`P1001/P1002/P1008/P1017→503`；非法 JSON/Content-Type → 400/415；未匹配路由 404 信封；生产 500 不泄露堆栈/DB 细节。
- **健康检查**：`GET /health` 返回 `HealthStatus`（`status/database/version/timestamp/uptimeSeconds`）；DB 探活失败→503 `degraded`；无 `{data}` 包裹。

---

## 7. 数据架构

### 7.1 模型与存储

- **39 个共享实体 + `role_permission` 支撑表 = 40 张业务表**（另 `_prisma_migrations`）：
  * 身份/组织：`app_user`、`app_role`、`permission`、`role_permission`、`project`、`project_member`、`lab_area`、`map_layout_version`。
  * 资源：`device`、`device_capability`、`station`、`shared_region`、`maintenance_record`。
  * 实验：`experiment_template`、`flow_version`、`experiment_application`、`experiment_run`、`step_record`、`field_event`、`interruption_record`、`resource_reservation`、`queue_entry`、`dispatch_task`、`baseline_record`。
  * 虚拟/算法/资料：`scenario`、`sample`、`evaluation_rule`、`virtual_batch`、`virtual_run`、`algorithm_version`、`experiment_asset`、`asset_link`。
  * 运营/治理：`audit_log`、`alert_record`、`notification`、`export_record`、`retention_record`、`backup_record`、`upgrade_record`、`decommission_record`。
- **命名映射**：表名 snake_case（`@@map`）；列名 camelCase（Prisma 默认，如 `applicationId`/`interruptionId`；SQL 查询需引号）；`User`→`app_user`、`Role`→`app_role`（保留字规避）。逻辑实体/字段与 D5 的映射见 D5 §1.2/§6.9 与 D7 §5.4。
- **关系要点**：`ExperimentRun.applicationId @unique`（一申请一运行）；`StepRecord (runId,order)` 唯一；`DispatchTask.dispatchKey @unique`；`AlgorithmVersion (name,version)` 唯一；`VirtualRun (batchId,scenarioId,sampleId,repeatIndex,attempt)` 唯一；`LabArea.currentLayoutVersionId`；`AlertRecord` 关联 `device/application/interruption`；`AuditLog.actorId` 可空；`ExperimentAsset`/`AssetLink` 关联报告；`ResourceReservation`/`QueueEntry` 关联申请/运行。
- **状态字段**：字符串（值来自 shared 常量）+ 索引；无 PG enum/CHECK（P2 治理，CR-23）；时间 `@db.Timestamptz(3)`；ID UUID；审计追加式。
- **hardening 迁移新增**：`alert_record`：`resolvedByName/lastOccurredAt/closedAt/closedById/closedByName/closeNote` + `(dedupeKey,status)` 索引；`dispatch_task`：`previousDispatchKey/waitReasonCode/waitReasonDetail` + `dispatchKey` 唯一。`occurrenceCount/resolvedById/resolvedAt/resolutionNote/detectedAt` 复用/已存在。

### 7.2 迁移、种子与报告存储

- **迁移**：`apps/api/prisma/migrations/20261222034756_init` + `20261222130133_hardening`；`prisma7.config.ts`（`schema/migrations/datasource`）；`pnpm db:deploy`；`prisma migrate status` up-to-date、`migrate diff` 无漂移；`db:reset` 重建 + 种子。
- **种子**（`prisma/seed.ts`，幂等：已有用户跳过；`SEED_RESET=true` 清空按依赖重建）：6 用户/6 角色/18 权限/52 角色权限；1 项目 + 2 实验区 + 成员（FIELD 仅 A）；10 设备（在线 7/失联 1/离线 2；可用 1/占用 7/维护 1/停用 1）；6 工位；5 共享区；3 模板/4 流程版本；5 算法（含草稿/待审/批准/停用）；4 样件/3 场景/2 规则；12 申请（8 非零状态 + DRAFT 0；9 key 全返回）；8 运行；4 批次/19 虚拟运行；6 告警（含 CLOSED 留痕、关联合并、PENDING_VERIFY 关联）；52 审计；4 基线；24 资料（4 真实报告 + 3 MISSING 等）；31 预约；12 队列（WAITING 2/SCHEDULED 4/CANCELLED 6）；通知/导出/留存/备份/升级/停用/维护记录。
- **报告**：`STORAGE_DIR`（默认 `./storage`，Docker `/app/apps/api/storage`）→ `reports/report-<runNo>.md`；内容含实验/流程/步骤/时间/参数/结论/中断/事件/资料/强制完成/安全边界；真实 sha256、字节数、`storageUri=file://<abs>`；`ExperimentAsset(RESULT, AVAILABLE, requiredForArchive=true)` + `AssetLink`；种子 4 份（其中 FAILED 运行按缺失资料 66.67% INCOMPLETE）。`apps/api/storage/*` gitignore/dockerignore；Docker 命名卷 `lab_assets`；P2 切 MinIO。
- **数据一致性**：唯一约束（上述）+ 行锁 + 事务；未做 CHECK/部分唯一/预约排他（P2）；`ExperimentApplication.version` 字段保留未用（P2 乐观锁/幂等）。

---

## 8. 领域设计

### 8.1 实验申请状态机（9 动作）

与 D0 §7.8 / D5 §5.2 一致（`packages/shared/src/transitions.ts`）；`EXPERIMENT_ACTIONS[action]` 定义 `from/to/permission/label/tone`；`allowedExperimentActions(status, permissions)`。

| 动作 | 前置 | 目标 | 权限 | 主要副作用（事务内） |
|---|---|---|---|---|
| SCHEDULE | PENDING | SCHEDULED | `experiment:schedule` | 申请更新；队列 WAITING→SCHEDULED；清等待原因；审计 |
| START | SCHEDULED | RUNNING | `experiment:schedule` | 建/复用 RUN；按流程建 StepRecord（首步 RUNNING）；严格选设备+首步 DispatchTask（无可用→PENDING+waitReason）；占用设备/空闲工位/共享区；建 ResourceReservation；队列→SCHEDULED；审计 |
| COMPLETE | RUNNING | COMPLETED | `experiment:schedule` | 步骤全 COMPLETED（强制完成清单入审计/报告）；RUN COMPLETED；生成真实报告+资产/AssetLink；计算归档完整率；释放资源；队列→CANCELLED；审计 |
| INTERRUPT | RUNNING | INTERRUPTED | `experiment:field` | 申请/执行 INTERRUPTED；建中断记录（PENDING_VERIFY）；占用设备 `dispatchBlocked=true`（原因）；工位/区 HELD；预约/派发待核实；建/合并告警（OPEN，dedupe）；审计 |
| RESUME | INTERRUPTED | RUNNING | `experiment:field` | 申请/运行 RUNNING；中断→RESOLVED；中断/告警解决（系统自动）；解除可恢复阻断；恢复占用；关闭旧活跃派发→STOPPED；新建派发（attemptNo+1、新 key、previousDispatchKey）；审计 |
| FAIL | INTERRUPTED | FAILED | `experiment:field` | 申请/运行 FAILED；步骤（当前 FAILED/余 CANCELLED）；中断 RESOLVED；告警 RESOLVED（系统）；释放资源；队列→CANCELLED；审计 |
| REQUEST_CANCEL | PENDING/SCHEDULED/RUNNING/INTERRUPTED | CANCELLING | `experiment:cancel` | 申请 CANCELLING；建取消待确认中断/告警；STOP 派发；预约 HELD；队列收口/取消；审计 |
| CONFIRM_CANCEL | CANCELLING | CANCELLED | `experiment:confirm_cancel` | 申请 CANCELLED + cancelType；关闭中断/告警；STOP 派发确认；释放资源；队列→CANCELLED；审计 |
| REJECT | PENDING | CANCELLED | `experiment:schedule` | `cancelType=REJECTED`；队列→CANCELLED；审计 |

- **不允许 `RUNNING→FAILED`**；执行失败先 `INTERRUPTED`，FIELD 核实后 `FAILED`。
- **并发（CR-01）**：进入动作事务先 `SELECT id FROM experiment_application WHERE id=$1 FOR UPDATE`，锁内复核状态/对象授权/资源；后续更新按固定顺序（申请→运行→步骤→派发→资源）；`lib/tx.ts` 对 `P2034/P2028/40P01/P2002` 有限重试（3 次）并映射 409；并发重复/互斥动作恰一成功、其余 409、无 500/死锁。
- **无 `Idempotency-Key`**：相同请求重试在状态变化后返回 409（非静默成功）；P2 引入幂等表/键。
- **`allowedActions`**：按状态 + 当前用户权限计算；FIELD 区范围在动作时校验（D8 CR-05：B 区 403，按钮仍可能显示）。

### 8.2 资源/预约/队列/派发编排（CR-02/03/04）

- **选设备**：`pickDevice` 仅 `status=AVAILABLE && connectivity=ONLINE && !dispatchBlocked && (currentApplicationId IS NULL OR = current.id)`；无符合→`DispatchTask` 为 `PENDING` + `waitReasonCode=NO_AVAILABLE_DEVICE`，不绑定占用/失联/维护设备；占用用条件 `updateMany`（count=1 校验）。
- **占用与预约**：START 对实际占用资源建 `ResourceReservation`（ACTIVE，RSV 编号）；设备 `OCCUPIED+currentApplicationId`；空闲工位/共享区 `OCCUPIED/HELD`（不抢占已有占用）；INTERRUPT→工位/区 `HELD`、设备 `dispatchBlocked`、预约/派发待核实；RESUME 解除/恢复并复用已占用设备（不重复建预约）；FAIL/CONFIRM_CANCEL/COMPLETE 释放（仅 `currentApplicationId=本申请`；设备 AVAILABLE、派发 STOPPED、预约 RELEASED、工位/区 FREE）。
- **派发**：START 首步派发（有设备→DISPATCHED；无→PENDING）；RESUME 先将旧活跃派发（含 PENDING）置 STOPPED（`stopConfirm=CONFIRMED`），再建新派发（`attemptNo+1`、新 `dispatchKey`、`previousDispatchKey`）；`dispatchKey @unique`；单步单一活跃派发由行锁+关闭旧任务保证（DB 部分唯一索引 P2）。
- **队列**：SCHEDULE/START→SCHEDULED；REJECT/REQUEST_CANCEL→CANCELLED；CONFIRM_CANCEL/COMPLETE/FAIL→CANCELLED（`closeQueueEntries`，审计 `closedQueueEntries`）；终态无 WAITING/SCHEDULED；种子 2/4/6。
- **设备 PATCH（CR-02）**：禁止手动 `OCCUPIED`（400）；存在活跃占用/在途派发→改状态/实验区/类型 409；名称/型号/维护责任人/位置/实验区（无占用时）可改；FIELD 限所辖 A 区；`MAINTENANCE` 写维护记录（若实现）；审计。
- **演示提示**：种子无空闲移动机器人（AMR-01/03 占用、AMR-02 失联、AMR-04 停用）→ 新实验 START 首派发 PENDING+waitReason；admin 新增 A 区可用移动机器人后可自动派发；种子已占用设备供 `RESUME` 复用验证。

### 8.3 告警（CR-10 / ALT-03）

- **手动**：`OPEN→IN_PROGRESS`（note 可选）、`IN_PROGRESS→RESOLVED`（前端必填结论；写 `resolutionNote/resolvedBy*`）、`RESOLVED→CLOSED`（写 `closedAt/closedBy*/closeNote`，不覆盖解决信息）；同态幂等 200（不写审计）；非法目标 400、非法迁移 409；`INTERRUPT`/`REQUEST_CANCEL` 建或合并告警（`dedupeKey` 在 OPEN/IN_PROGRESS 期间只累加 `occurrenceCount/lastOccurredAt`）；系统动作（RESUME/FAIL/CONFIRM_CANCEL）自动 RESOLVED（`resolvedByName=系统自动`+原因，不覆盖已关闭）；`RESOLVED→CLOSED` 若 `interruptionId` 关联中断非 `RESOLVED/CLOSED` → 409（ALT-03，details 含中断 code/status/required）。
- **角色**：R3/R5 处理；R4 只读（与 D5 §5.7 对齐）；R1/R2 无告警权限。
- **P1 限制**：`×N` 无重复触发入口（单测/数据结构覆盖；现场事件 P2）；无告警指派/备注历史/通知。

### 8.4 算法版本审批（CR-01/06）

- 提交：`POST /algorithm-versions` → `PENDING_REVIEW`（`algorithm:create`，R2；`(name,version)` 冲突 409）；审批：`POST /:id/review`（`algorithm:approve`，R3）事务内行锁 + 仅 `PENDING_REVIEW` + `submittedById !== actor.id`（自审 403）；APPROVE→APPROVED（`approvedBy/At/approvalScope`），REJECT→RETIRED（`reviewComment`，不设 approved*）；并发 APPROVE∥REJECT 恰一成功；审计 `algorithm.submit/approve/reject`。
- R5 无审批权；R6 仅合同/授权时批准（P1 未启用，P2 可配置）。

### 8.5 审计与报告

- **审计**：实验/设备/算法/告警/报告/队列变更同事务写 `AuditLog`（`actorId/actorName/actorRole`（中文角色名）、`action`、`entityType/entityId`、`summary`、`details`、`createdAt`）；`GET /audit-logs` 支持 entityType/entityId/search、稳定排序（`createdAt desc, id desc`）、分页；详情审计倒序 20 条。**未覆盖**：登录成功/失败、403 越权、审计导出/防篡改（P2/CR-13）；`AuditLogDTO` 未暴露 details（P2）。
- **报告**：见 §7.2；`COMPLETE` 强制完成步骤清单写入审计 summary/details、`run.resultSummary` 与报告正文；`archiveStatus/dataCompleteness` 按真实必需资产；`FAILED` 无报告（或按缺失计）；报告文件 `file://` 绝对路径为生成环境路径（信息字段），测试按 `STORAGE_DIR` 解析（CR-25）。

---

## 9. API 设计

- **约定**：`/api/v1`；JSON；`page/pageSize`（1–100，默认 20）；列表 `createdAt desc, id desc`（设备/区域等 `code asc, id asc`）；时间 ISO 8601 UTC；错误信封/错误码见 §6.3；分页 `meta`；OpenAPI `/docs`（`ENABLE_DOCS`）、`/docs/json`。
- **端点清单（21 paths / 25 operations；实现见 `apps/api/src/routes`）**：

| 方法/路径 | 权限/范围 | 说明 |
|---|---|---|
| `GET /health` | 公开 | DB 探活/版本/uptime；503 degraded |
| `POST /api/v1/auth/login` | 公开（20/min） | Cookie+`{user,token}`；弱密钥/非 ACTIVE 拒绝 |
| `POST /auth/logout` | 公开幂等 | 清 Cookie；不撤销 JWT |
| `GET /auth/me` | 已登录 | 当前用户+权限（DB 权威） |
| `GET /dashboard/summary` | 已登录 | 按权限/本人收敛的 KPI/分布/最近实验/告警/批次 |
| `GET /lookups` | 已登录 | 实验区/模板+流程版本/算法/样件/场景（创建表单） |
| `GET /devices`、`GET /devices/:id` | `device:read` | 列表/详情（项目内读） |
| `POST /devices`、`PATCH /devices/:id` | `device:write` | FIELD 限区；OCCUPIED 保护；审计 |
| `GET /twin/map?labAreaId=` | 已登录 | 当前布局+设备/工位/共享区+当前任务 |
| `GET /experiment-templates` | `template:read` | 模板/流程版本/步骤 |
| `GET /experiment-applications` | `experiment:read` | R1 仅本人；筛选/搜索/分页 |
| `POST /experiment-applications` | `experiment:create` | R1/R2；校验/编号/PENDING/审计 |
| `GET /experiment-applications/:id` | `experiment:read` | R1 仅本人；详情/`allowedActions`/安全提示 |
| `POST /experiment-applications/:id/actions` | 按动作 | 9 动作；行锁/对象授权/审计；409/403 |
| `GET /virtual-batches`、`/:id` | `virtual:read` | 批次/详情/失败原因/runs |
| `GET /algorithm-versions` | `algorithm:read` | 列表/筛选/分页 |
| `POST /algorithm-versions` | `algorithm:create` | R2 提交→PENDING_REVIEW |
| `POST /algorithm-versions/:id/review` | `algorithm:approve` | R3 批准/驳回；自审 403 |
| `GET /alerts` | `alerts:read` | 台账/筛选/分页 |
| `PATCH /alerts/:id` | `alerts:manage` | 严格状态机/note/ALT-03 |
| `GET /users` | `user:read` | 用户与角色只读 |
| `GET /audit-logs` | `audit:read` | 审计查询（实体/搜索/分页） |

- **OpenAPI**：路径/请求/安全声明完整；**未声明 response schema/错误结构**（P2/CR-15）；响应 DTO 以 `packages/shared/src/dto.ts` 为准。
- **CSRF/直连**：`Origin` 白名单（`CORS_ORIGIN`）约束 Cookie 写请求；直连 `http://localhost:4000/docs` 用 Cookie 写接口会 403（用 Bearer 或加入白名单）；前端经 3000 同源不受影响。
- **分页/排序**：补稳定次级键（`createdAt desc, id desc`），避免并列记录翻页抖动（CR-24）。

---

## 10. 安全架构

| 威胁/控制 | Phase 1 措施 | 残余/P2 |
|---|---|---|
| 未授权访问 | JWT Cookie/Bearer；DB 用户/角色 ACTIVE；401 | 会话撤销/refresh/SSO/改密（CR-12）P2 |
| 越权/IDOR | 权限矩阵 + 对象级校验（R1 仅本人、R4 仅 A 区、取消仅本人/OPERATOR）；403；dashboard 收敛 | 读范围 data_scope、多项目/多区、R7/R8 独立角色 P2 |
| 权限漂移/误配置 | DB 权威、默认拒绝、清空即无权限；角色停用拒绝；无 shared 回退 | 角色管理 UI/审计/缓存 P2 |
| CSRF | SameSite=Lax + JSON + CORS + Origin 白名单（CR-18） | 无 CSRF token/双重提交（P2，纵深） |
| XSS | React 默认转义；无 `dangerouslySetInnerHTML`；CSP（Web 安全头） | CSP 仍含 `unsafe-inline`（Next inline）；nonce 化 P2 |
| 点击劫持/嗅探/Referer | `X-Frame-Options: DENY`、`nosniff`、`Referrer-Policy`、`Permissions-Policy`（CR-17） | HSTS 由反代/TLS 层 |
| 弱密钥/默认口令 | `setup-env` 随机 JWT/DB 口令；生产拒绝弱/占位 JWT（≥32、多样性）；`CORS_ORIGIN=*` 生产报错；seed 生产不打印口令 | 密钥托管/轮换自动化 P2；`POSTGRES_PASSWORD` 随机但演示 .env 仅本地 |
| 限流绕过 | `TRUST_PROXY=false`（默认）；登录 20/min、全局 300/min；伪造 XFF 无效 | 多实例分布式限流 P2 |
| 敏感信息泄露 | pino redact；错误生产隐藏细节；镜像无 `.env`（dockerignore + 删除兜底）；/docs 生产默认关闭；`COOKIE_SECURE` 生产默认 true | 日志留存/审计导出 P2 |
| 现场安全边界 | 所有实验详情返回 `safetyNotice`；地图/详情展示；平台不替代急停/联锁；虚拟/实机隔离设计与 P2 校验 | 真实 IF-01/联锁验证 P2；介入安全边界不可弱化 |
| 文件/报告 | `STORAGE_DIR` 本地卷；报告不入库/镜像；真实校验和；app 非 root 可写 | MinIO/上传/下载鉴权/病毒扫描/导出 P2 |
| 供应链/镜像 | 明确版本（pnpm-lock）；基础镜像 `node:24-alpine`/`postgres:16-alpine`；非 root；健康检查；无 `apk` 外网依赖 | 漏洞扫描/SBOM/离线镜像校验 P2 |
| 审计 | 业务变更同事务追加；actor/role/action/entity/details；审计查询权限 | 登录/403 未入审计、DB 防篡改/哈希链、审计导出（CR-13）P2 |

**生产安全清单**：HTTPS + `COOKIE_SECURE=true`；`ENABLE_DOCS=false`；`SEED_ON_START=false`；强随机 `JWT_SECRET`/DB 口令（不入库/不入镜像）；`CORS_ORIGIN` 精确白名单；`BIND_HOST`/反代端口收敛；`TRUST_PROXY` 仅在受信代理后；DB 不发布公网；备份/监控/审计留存按 D2/D5 P2 落地；演示账号必须改密/禁用。

---

## 11. 部署与运维架构

- **服务**：`db`（postgres:16-alpine，卷 `lab_pgdata`，healthcheck `pg_isready`）；`api`（`node:24-alpine`，多阶段构建，`prisma migrate deploy` + 幂等 seed + `node dist/server.js`，非 root `node`，healthcheck `/health`，卷 `lab_assets:/app/apps/api/storage`）；`web`（Next standalone，构建期注入 `API_INTERNAL_URL=http://api:4000`，healthcheck `/login`，非 root）。
- **启动顺序**：db healthy → api migrate/seed/start healthy → web start healthy。
- **网络/绑定**：Compose 端口仅绑定 `${BIND_HOST:-127.0.0.1}`（db/api/web）；局域网演示可显式 `BIND_HOST=0.0.0.0`（隔离内网）；DB 不应对公网。
- **环境变量**：

| 变量 | 默认/示例 | 说明 |
|---|---|---|
| `NODE_ENV` | production（compose）/development（本地） | 触发生产安全默认 |
| `DATABASE_URL` | `postgresql://lab:***@db:5432/lab_twin?schema=public` | Prisma 连接 |
| `JWT_SECRET` / `JWT_EXPIRES_IN` | 随机 64 hex / `8h` | 生产拒绝弱值；Compose 必填 |
| `COOKIE_SECURE` | compose `false`（本地 HTTP 演示）/ 生产未设默认 `true` | HTTPS 必须 true |
| `CORS_ORIGIN` | `http://localhost:3000,http://127.0.0.1:3000` | 写请求 Origin 白名单；生产禁 `*` |
| `TRUST_PROXY` | `false` | 仅受信反代后设 true/跳数/CIDR |
| `ENABLE_DOCS` | compose `true` / 生产未设默认 `false` | Swagger `/docs` |
| `STORAGE_DIR` | `./storage`；compose `/app/apps/api/storage` | 报告目录 |
| `SEED_ON_START` | compose `true` / 生产应 `false` | 入口是否 seed |
| `POSTGRES_*`、`API_PORT`、`WEB_PORT`、`BIND_HOST` | Compose `.env` | DB/端口/绑定 |
| `API_INTERNAL_URL`、`NEXT_PUBLIC_API_BASE`、`NEXT_PUBLIC_APP_NAME` | Web 构建/运行 | Next rewrites/展示；`NEXT_PUBLIC_*` 仅公开值 |

- **本地开发**：`pnpm install → pnpm setup（setup-env + shared build + prisma generate）→ pnpm docker:db → pnpm db:deploy → pnpm db:seed → pnpm dev`（API 4000 + Web 3000 + shared watch）。
- **报告跨环境**：宿主与容器 `storage/reports` 需同步（`docker compose cp api:/app/apps/api/storage/reports/. apps/api/storage/reports/`）；`verify-api` 自动清理自己数据/报告（宿主 API 84/84；容器内亦可；宿主对容器 API 需注意报告路径与清理差异，D7 §6.2）。
- **测试**：宿主 `pnpm test` 98/98、容器内 98/98；`smoke` 21/21、`--mutate` 34/34；`verify-api` 84/84；测试写后恢复干净种子（12/52/6/24/31/12；报告 4）。
- **日志/健康**：pino JSON（生产）；`/health`；`x-request-id`；Docker healthcheck。
- **P2 运维**：Nginx/TLS、HSTS、Prometheus/Grafana、备份/恢复演练、升级/回退、审计留存/导出、MinIO/Redis/BullMQ/WS、多实例、密钥托管。

---

## 12. 测试与验证架构

```text
            ┌────────────────────────────── Phase 1 验证金字塔 ──────────────────────────────┐
浏览器/角色回归（临时无头 Chrome；6 角色/告警/设备/权限/移动端；0 console error）     ← 人工/临时（CI P2）
verify-api（84 项：加固矩阵/IDOR/CSRF/ALT-03/真实报告/并发/稳定排序/415…）          ← 脚本（宿主 API 自动清理）
smoke（只读 21 / 写流程 34：契约/主流程/权限/算法/告警）                              ← 脚本
API 集成（40）+ 加固（19）：真实 PG + app.inject + 并发/越权/告警/归档/CSRF/角色  ← Vitest（宿主+容器）
单元（39）：状态机/RBAC/scope/ids/错误映射/排序/权限矩阵                           ← Vitest（无 DB 依赖）
静态：tsc strict / ESLint（Web）/ build / Prettier 约定                             ← pnpm typecheck/lint/build
```

- **隔离与清理**：测试使用真实 PostgreSQL + `app.inject`；`fileParallelism:false` 串行；测试数据用固定前缀并清理；报告按 `STORAGE_DIR` 读写并在 afterAll 清理；DB 不可用时集成用例跳过（**CI 必须起 PG，CR-22**）；种子作为只读基线。
- **独立评审**：D8 V0.1 → V0.2 → V0.3（独立复跑 + 黑盒探针 + 并发/越权实测 + 容器/镜像检查）；D6 文档复核 V1.4/V1.5；RV-24～31 全关闭。
- **缺口（P2）**：Web 单测、E2E 入库/CI、独立测试库、OpenAPI response 契约测试、压测/故障注入、备份恢复演练、深度可访问性/浏览器矩阵、安全渗透；`pnpm test` 在无 DB 时跳过集成导致 CI 假绿风险（CR-22）。

---

## 13. 质量属性与已知限制

| 属性 | Phase 1 现状 | P2 目标 |
|---|---|---|
| 安全 | 认证/授权/CSRF/安全头/密钥/镜像/限流/审计业务变更；D8 V0.3 无遗留重要项 | 会话撤销、登录/403 审计、防篡改、OpenAPI 响应、CSRF token、HSTS、密钥托管、渗透 |
| 可靠/一致 | 行锁/事务/条件更新/重试/错误映射/健康检查；报告真实校验和 | 自动调度/失联检测/重排；备份恢复演练；多实例；幂等键；故障注入 |
| 性能 | 单机演示可用；分页/15s 轮询；无压测 | D3 QM 验证、索引/压测、缓存/队列、批量 |
| 可维护 | strict TS、共享契约、测试 98、SDD/文档同步 | Web 单测/E2E/CI、OpenAPI response、代码覆盖率、依赖升级策略 |
| 可观测 | pino/requestId/health | 指标/追踪/告警/审计导出/Prometheus |
| 可访问/兼容 | 响应式/键盘/aria 基础/无外链；D8 CR-19 P2 | 读屏/对比度审计、浏览器矩阵、i18n/深色主题（可选） |
| 范围/合规 | 明确 P2 清单/不宣称生产；安全边界提示；演示合成数据 | 留存/PII/导出/删除、等保/合同验收、现场安全联锁验证 |

**Phase 1 明确不做/不在基线内**：自动排队/优先级/预约排他/失联检测/真实派发；IF-01～07 接入；虚拟执行引擎/重跑；资料上传/下载/导出/留存/MinIO/Redis/队列/WS；历史回看/3D；模板/用户/角色/实验区管理；通知；会话撤销/Idempotency-Key；OpenAPI 响应；登录/403 审计/DB 防篡改；E2E/CI/压测/渗透；多项目/多区/多角色/SSO；生产 TLS/反代/监控/备份。

---

## 14. 演进钩子（Phase 2+）

| 领域 | 现有钩子/数据基础 | Phase 2/3 演进 |
|---|---|---|
| 调度 | `QueueEntry/ResourceReservation/DispatchTask/Device/Station/SharedRegion`、waitReason、`previousDispatchKey`、`dispatchBlocked`、行锁 | 自动排队/优先级/预约冲突/失联检测/自动重排/真实派发/停止确认、预约时段排他（约束/锁）、心跳任务 |
| 现场集成 | D5 IF-01～07、适配层/`lib` 位置、`FieldEvent/InterruptionRecord`、幂等/审计 | IF-01 适配器/模拟器、心跳/对账/重试/熔断、步骤反馈/交接确认、MQTT/OPC UA、联锁状态 |
| 虚拟 | `VirtualBatch/VirtualRun/Scenario/Sample/EvaluationRule/AlgorithmVersion` | 执行引擎/批量/重跑/隔离校验/实机复核衔接 |
| 资料 | `ExperimentAsset/AssetLink/ExportRecord/RetentionRecord`、报告本地卷 | MinIO/上传下载/预签名/导出/留存/到期/哈希/病毒扫描 |
| 实时/通知 | `Notification` 表、地图 15s 轮询、Next 同源 | WebSocket/SSE、Outbox/BullMQ/Redis、站内信/邮件/Webhook |
| 安全/治理 | DB 权威 RBAC、`AuditLog`、错误映射、env 校验 | 会话撤销/短 TTL/refresh、Idempotency-Key、登录/403 审计、审计哈希链/低权账号、OpenAPI response、data_scope、R7/R8 独立角色 |
| 运维 | Compose/健康/迁移/种子/报告卷/安全默认 | Nginx/TLS、监控告警、备份恢复、升级回退、导出/停用/退出、CI/E2E/独立库/压测 |

---

## 15. 追溯（需求 → 架构 → 任务/验证）

| 需求 | 架构承载 | 任务（`03-tasks.md`） | 主要验证 |
|---|---|---|---|
| P1-FR-01/02/03 | §6.2、§10；`lib/auth/access/dto`、`plugins/auth`、`routes/auth` | T1-11、T1-12、T1-13、T1-25 | 单测/集成/加固、verify、D8 |
| P1-FR-04/05 | §8.1；`routes/experiments`、`lib/tx/audit/ids/access`、`shared/transitions` | T1-14、T1-15、T1-16 | 并发测试、smoke --mutate、D8 CR-01 |
| P1-FR-06/10 | §8.2；`routes/experiments/devices`、`ResourceReservation/QueueEntry/DispatchTask` | T1-17、T1-18 | 集成/加固、verify、CR-02/03/04 |
| P1-FR-07 | §8.3；`routes/alerts`、`lib/alerts`、`AlertRecord` | T1-19、T1-34 | ALT-03/告警测试、verify、CR-10 |
| P1-FR-08 | §8.4；`routes/algorithm-versions` | T1-20、T1-33 | 自审/并发测试、smoke、CR-01/06 |
| P1-FR-09 | §7.2、§8.5；`lib/report`、`ExperimentAsset/AssetLink` | T1-21 | 报告哈希/强制完成/种子、CR-11/25 |
| P1-FR-11/12/13 | §5、§6、§9；`routes/twin/virtual-batches/ops`、Web 页面 | T1-22、T1-31、T1-32、T1-34 | 页面/接口测试、浏览器回归 |
| P1-FR-14 | §5；`src/app/**`、`components/**`、`next.config.ts` | T1-24、T1-25、T1-26～T1-35 | lint/typecheck/build、浏览器回归、CR-17/19/20 |
| P1-FR-15/16 | §6、§9、§11；`app/config/env`、Dockerfiles、compose、shared | T1-01～T1-05、T1-10、T1-23、T1-41 | typecheck/lint/test/build、smoke/verify、Docker、CR-07/08/09/16/18 |
| AC-P1-01～09 | §12；D7 §6；D8 V0.3 | T1-36～T1-44 | 测试/verify/smoke/Docker/评审 |

> 详细任务、依赖、验收与证据见 [03-tasks.md](./03-tasks.md)；未覆盖的 D1 FR 与 P2 演进见 §13/§14 与 `01-requirements.md` §10。

---

## 16. 变更记录

| 版本 | 日期 | 修订人 | 内容 | 状态 |
|---|---|---|---|---|
| 1.0 | 2026-12-22 | 乙方开发组（lead 汇总） | 首版 Phase 1 架构设计：上下文/容器、栈与 12 项实现级决策、仓库/模块、前端/后端、RBAC/对象授权、数据/迁移/报告、状态机/资源/告警/算法、API、安全、部署、测试、演进与追溯；与实现/D7/D8 对齐 | 已实现/已评审 |
