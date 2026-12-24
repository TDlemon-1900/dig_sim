# 具身智能实验室数字孪生调度平台 — API 镜像
# 构建上下文：仓库根目录（docker compose / docker build -f apps/api/Dockerfile .）
# 启动流程：prisma migrate deploy → 幂等 seed（已有用户则跳过）→ node dist/server.js
#
# 说明：
#  - 基础镜像使用 node:24-alpine（与仓库 Docker 环境一致）；pnpm 固定 11.25.0（与 packageManager 一致）。
#  - Prisma 7 使用 prisma-client 生成器 + @prisma/adapter-pg（无 Rust 查询引擎）；schema engine 在 alpine 上需要 openssl。
#  - 种子脚本依赖 tsx + generated/prisma（TS 源码），故运行阶段保留 devDependencies（镜像略大，换取 migrate/seed 开箱即用）。
#  - 运行阶段以 node 用户（uid 1000）运行，/app 归属 node，便于 Prisma/tsx 写入必要缓存。

FROM node:24-alpine AS base
# node:24-alpine 已包含 libssl.so.3 / libcrypto.so.3（Prisma schema engine 所需）；无需 apk 安装 openssl。
RUN npm i -g pnpm@11.25.0 \
  && pnpm --version
WORKDIR /app

# ------------------------------- 构建阶段 ----------------------------------
FROM base AS builder
ARG NPM_REGISTRY=https://registry.npmjs.org
ENV npm_config_fetch_timeout=600000 \
    npm_config_fetch_retries=5 \
    npm_config_network_concurrency=2 \
    npm_config_trust_lockfile=true \
    npm_config_registry=${NPM_REGISTRY}
# 仅用于 prisma generate 读取配置（不会连接数据库）；运行时由 compose 注入真实 DATABASE_URL
ARG DATABASE_URL="postgresql://lab:lab_dev_password@localhost:5432/lab_twin?schema=public"
ENV DATABASE_URL=${DATABASE_URL}

# 先安装依赖（利用缓存层）
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/
RUN --mount=type=cache,id=lab-pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --trust-lockfile --filter @lab/shared --filter @lab/api... --registry=${NPM_REGISTRY} --fetch-timeout=600000 --fetch-retries=5 --network-concurrency=2

# 复制源码并构建（shared → prisma client → api bundle）
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
COPY apps/worker ./apps/worker
RUN pnpm --filter @lab/shared build \
  && pnpm --filter @lab/api db:generate \
  && pnpm --filter @lab/api build

# ------------------------------- 运行阶段 ----------------------------------
FROM base AS runner
ENV NODE_ENV=production
COPY --from=builder --chown=node:node /app /app
# 安全：镜像不携带任何 .env 文件（运行时由编排注入；.dockerignore 已排除，二次兜底）
# 报告存储目录：创建并归属 node（命名卷初始化时继承该属主，保证非 root 可写）
RUN rm -f /app/.env /app/.env.* /app/apps/api/.env /app/apps/api/.env.* \
  && mkdir -p /app/apps/api/storage/reports \
  && chown -R node:node /app/apps/api/storage
USER node
EXPOSE 4000

# 与 docker-compose.yml 的 healthcheck 一致（容器内 busybox wget 可用）
HEALTHCHECK --interval=15s --timeout=5s --start-period=25s --retries=6 \
  CMD wget -qO- http://127.0.0.1:4000/health > /dev/null 2>&1 || exit 1

# 迁移 → 幂等种子 → 启动（SEED_RESET=true 可强制重建演示数据，仅用于演示环境）
CMD ["sh", "-c", "pnpm --filter @lab/api db:deploy && if [ \"$SEED_ON_START\" != \"false\" ]; then pnpm --filter @lab/api db:seed; fi && pnpm --filter @lab/api start"]
