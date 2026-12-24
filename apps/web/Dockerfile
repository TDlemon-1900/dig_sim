# 具身智能实验室数字孪生调度平台 — Web 镜像（Next.js standalone）
# 构建上下文：仓库根目录（docker compose / docker build -f apps/web/Dockerfile .）
# 注意：Next rewrites 在构建期写入，API_INTERNAL_URL 需通过 build-arg 注入。

FROM node:24-alpine AS base
RUN npm i -g pnpm@11.25.0
WORKDIR /app

# ------------------------------- 构建阶段 ----------------------------------
FROM base AS builder
ARG NPM_REGISTRY=https://registry.npmjs.org
ENV npm_config_fetch_timeout=600000 \
    npm_config_fetch_retries=5 \
    npm_config_network_concurrency=2 \
    npm_config_trust_lockfile=true \
    npm_config_registry=${NPM_REGISTRY}
ARG API_INTERNAL_URL=http://api:4000
ARG NEXT_PUBLIC_API_BASE=/api/v1
ARG NEXT_PUBLIC_APP_NAME=具身智能实验室数字孪生调度平台
ENV API_INTERNAL_URL=${API_INTERNAL_URL} \
    NEXT_PUBLIC_API_BASE=${NEXT_PUBLIC_API_BASE} \
    NEXT_PUBLIC_APP_NAME=${NEXT_PUBLIC_APP_NAME} \
    NEXT_TELEMETRY_DISABLED=1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/web/package.json ./apps/web/
RUN --mount=type=cache,id=lab-pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --trust-lockfile --filter @lab/shared --filter @lab/web... --registry=${NPM_REGISTRY} --fetch-timeout=600000 --fetch-retries=5 --network-concurrency=2

COPY packages/shared ./packages/shared
COPY apps/web ./apps/web
RUN pnpm --filter @lab/shared build \
  && pnpm --filter @lab/web build

# ------------------------------- 运行阶段 ----------------------------------
FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    NEXT_TELEMETRY_DISABLED=1 \
    API_INTERNAL_URL=http://api:4000 \
    NEXT_PUBLIC_API_BASE=/api/v1 \
    NEXT_PUBLIC_APP_NAME=具身智能实验室数字孪生调度平台

COPY --from=builder --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=builder --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=node:node /app/apps/web/public ./apps/web/public
# 安全起见不携带任何 .env（运行时由 compose 注入）
RUN rm -f ./apps/web/.env ./apps/web/.env.*

USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=6 \
  CMD wget -qO- http://127.0.0.1:3000/login > /dev/null 2>&1 || exit 1

CMD ["node", "apps/web/server.js"]
