/**
 * Fastify 应用装配（buildApp）：便于 server.ts 启动与 Vitest inject 集成测试复用。
 *
 * 插件顺序：cookie → cors → helmet → rate-limit → jwt → swagger → swagger-ui
 * → 认证装饰器 / 统一错误处理 / requestId → 路由（/health 无前缀，其余统一 /api/v1）。
 */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyServerOptions } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {
  createJsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { API_PREFIX, APP_NAME, APP_VERSION } from '@lab/shared';
import type { PrismaClient } from '../generated/prisma/client';
import { env } from './config/env';
import { getPrisma } from './db/prisma';
import { forbidden } from './lib/errors';
import { registerAuth } from './plugins/auth';
import { registerIdempotency } from './plugins/idempotency';
import { registerErrorHandlers } from './plugins/errors';
import { alertRoutes } from './routes/alerts';
import { accessTicketRoutes } from './routes/access-tickets';
import { workbenchRoutes } from './routes/workbench';
import { algorithmVersionRoutes } from './routes/algorithm-versions';
import { authRoutes } from './routes/auth';
import { dashboardRoutes } from './routes/dashboard';
import { deviceRoutes } from './routes/devices';
import { experimentRoutes } from './routes/experiments';
import { experimentAssetRoutes } from './routes/experiment-assets';
import { exportRoutes } from './routes/exports';
import { healthRoutes } from './routes/health';
import { if01InternalRoutes } from './routes/if01-internal';
import { lookupsRoutes } from './routes/lookups';
import { maintenanceRoutes } from './routes/maintenance';
import { opsRoutes } from './routes/ops';
import { schedulingRoutes } from './routes/scheduling';
import { schedulingBoardRoutes } from './routes/scheduling-board';
import { opsConsistencyRoutes } from './routes/ops-consistency';
import { twinRoutes } from './routes/twin';
import { virtualBatchRoutes } from './routes/virtual-batches';
import { CSRF_COOKIE, SESSION_COOKIE } from './lib/session';
import type { AppInstance } from './types/app';

export interface BuildAppOptions {
  /** 传 false 关闭日志（集成测试用） */
  logger?: boolean;
  /** 自定义 Prisma 客户端（测试可注入独立连接；缺省使用进程单例） */
  prisma?: PrismaClient;
  /** 全局限流上限（默认 300/min；集成测试可放宽以免多用例触发；登录 20/min 不变） */
  rateLimitMax?: number;
}

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
];

function buildLoggerOption(loggerEnabled: boolean): FastifyServerOptions['logger'] {
  if (!loggerEnabled) return false;
  const redact = { paths: REDACT_PATHS, censor: '[REDACTED]' };
  if (env.NODE_ENV === 'development') {
    return {
      level: env.LOG_LEVEL,
      redact,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
          singleLine: false,
        },
      },
    };
  }
  return { level: env.LOG_LEVEL, redact };
}

export async function buildApp(options: BuildAppOptions = {}): Promise<AppInstance> {
  // CR-07：TRUST_PROXY 支持 false / true / 跳数（数字）/ 代理地址或 CIDR 字符串；
  // Fastify 的 proxy-addr 不接受数字，跳数转换为等价的可信代理函数。
  const trustProxyOption: FastifyServerOptions['trustProxy'] =
    typeof env.TRUST_PROXY === 'number'
      ? (_address: string, hop: number) => hop < (env.TRUST_PROXY as number)
      : (env.TRUST_PROXY as string | boolean);

  const corsOrigins = env.CORS_ORIGIN.split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const allowedOrigins = new Set(corsOrigins);
  const allowAnyOrigin = allowedOrigins.has('*');

  const app = Fastify({
    logger: buildLoggerOption(options.logger !== false),
    genReqId: () => randomUUID(),
    // CR-07：默认不信任 X-Forwarded-For（防伪造绕过限流）；仅在可信反向代理后通过 TRUST_PROXY 开启
    trustProxy: trustProxyOption,
    bodyLimit: 1_048_576,
  }).withTypeProvider<ZodTypeProvider>() as unknown as AppInstance;

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  /* --------------------------- 基础能力（安全/观测） --------------------------- */
  await app.register(cookie);

  await app.register(cors, {
    origin: allowAnyOrigin ? true : corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
    exposedHeaders: ['x-request-id'],
  });

  await app.register(helmet, {
    // 允许 /docs（Swagger UI）内联脚本/样式正常渲染；API 响应仅 JSON
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        fontSrc: ["'self'", 'data:'],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        imgSrc: ["'self'", 'data:', 'validator.swagger.io'],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        scriptSrcAttr: ["'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        connectSrc: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  });

  await app.register(rateLimit, {
    global: true,
    max: options.rateLimitMax ?? 300,
    timeWindow: '1 minute',
    errorResponseBuilder: () => {
      const error = new Error('请求过于频繁，请稍后重试') as Error & { statusCode?: number };
      error.statusCode = 429;
      return error;
    },
  });

  await app.register(jwt, {
    secret: env.JWT_SECRET,
    sign: { expiresIn: env.ACCESS_TOKEN_TTL },
    cookie: { cookieName: SESSION_COOKIE, signed: false },
  });

  /* ------------------------------ OpenAPI / Docs ----------------------------- */
  // CR-07：ENABLE_DOCS 控制；生产环境默认关闭（需显式 ENABLE_DOCS=true 才暴露 /docs）
  if (env.ENABLE_DOCS) {
    await app.register(swagger, {
      openapi: {
        openapi: '3.0.3',
        info: {
          title: `${APP_NAME} API`,
          description:
            '具身智能实验室数字孪生调度平台 REST API（/api/v1）。统一响应：成功 `{data}`；分页 `{data,meta}`；错误 `{error:{code,message,details?,requestId?}}`。认证：登录后写入 httpOnly Cookie `lab_session`，也接受 `Authorization: Bearer <token>`（登录响应 `data.token` 或 Cookie 值）。当前用户为运营/实验/现场/研发等角色，按 shared PermissionCode 做 RBAC（DB role_permission 权威、默认拒绝）；R1 仅见本人申请，R4 现场动作/设备写限所辖实验区。执行失败经 INTERRUPTED 核实后转 FAILED（禁止 RUNNING→FAILED 直连）。告警手动状态机：OPEN→IN_PROGRESS→RESOLVED→CLOSED。响应 DTO 字段以 packages/shared/src/dto.ts 为准。',
          version: APP_VERSION,
        },
        servers: [{ url: '/', description: '当前服务根路径' }],
        tags: [
          { name: '系统', description: '健康检查（/health，无 /api/v1 前缀）' },
          { name: '认证', description: '登录、退出、当前用户' },
          { name: '仪表盘', description: '运营概览与统计（按权限/数据范围收敛）' },
          { name: '选项', description: '下拉选项与实验模板' },
          { name: '设备', description: '设备台账、默认能力与维护停用' },
          { name: '数字孪生', description: '实验区孪生地图与资源当前任务' },
          { name: '实验', description: '实验申请、详情与状态流转动作' },
          { name: '虚拟评测', description: '虚拟批次与运行明细' },
          { name: '算法', description: '算法版本提交与审核（提交人≠批准人）' },
          { name: '告警', description: '告警台账与处理' },
          { name: '运营', description: '用户与审计日志' },
        ],
        components: {
          securitySchemes: {
            cookieAuth: {
              type: 'apiKey',
              in: 'cookie',
              name: SESSION_COOKIE,
              description: '登录成功后写入的 httpOnly Cookie（SameSite=Lax、Path=/）',
            },
            bearerAuth: {
              type: 'http',
              scheme: 'bearer',
              bearerFormat: 'JWT',
              description:
                'Authorization: Bearer <JWT>（脚本/API 客户端；token 与 lab_session Cookie 值相同，登录响应 data.token 提供）',
            },
          },
        },
        security: [{ cookieAuth: [] }, { bearerAuth: [] }],
      },
      transform: createJsonSchemaTransform({
        skipList: [
          '/docs',
          '/docs/',
          '/docs/json',
          '/docs/yaml',
          '/docs/static/*',
          '/docs/*',
          '/documentation/*',
        ],
      }),
    });

    await app.register(swaggerUi, {
      routePrefix: '/docs',
      staticCSP: false,
      theme: { title: `${APP_NAME} · API 文档` },
      uiConfig: {
        docExpansion: 'list',
        deepLinking: true,
        persistAuthorization: true,
        displayRequestDuration: true,
        filter: true,
        validatorUrl: null,
      },
    });
  }

  /* --------------------------- Prisma / 认证 / 错误处理 ------------------------ */
  const prisma = options.prisma ?? getPrisma();
  app.decorate('prisma', prisma);
  app.addHook('onClose', async () => {
    await prisma.$disconnect();
  });

  registerAuth(app);
  registerIdempotency(app);
  registerErrorHandlers(app);

  // 所有响应带 x-request-id（错误响应在 error handler 中同样写入）
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  // CR-18 CSRF 纵深：Cookie 会话的写请求若携带 Origin，必须在 CORS_ORIGIN 白名单内；
  //  - Origin 缺失（curl/脚本/部分同源导航）放行；
  //  - Authorization: Bearer 请求放行（非浏览器自动凭据，不构成 CSRF）；
  //  - 登录接口同规则（Origin 缺失或命中白名单才允许；直连 4000 带 Origin 时按 CORS_ORIGIN 白名单判断）。
  const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
  app.addHook('preHandler', async (request) => {
    if (!WRITE_METHODS.has(request.method)) return;
    if ((request.headers.authorization ?? '').toLowerCase().startsWith('bearer ')) return;
    const origin = request.headers.origin;
    if (origin && !(allowAnyOrigin || allowedOrigins.has(origin))) {
      throw forbidden('请求来源（Origin）不在允许列表内，已拒绝该写操作');
    }
    // T2-33：Cookie 认证的写请求除 Origin 外还需 CSRF 双提交 token；Bearer 不在此路径
    if (request.cookies?.[SESSION_COOKIE]) {
      const expected = request.cookies?.[CSRF_COOKIE] ?? '';
      const rawHeader = request.headers['x-csrf-token'];
      const provided = typeof rawHeader === 'string' ? rawHeader : Array.isArray(rawHeader) ? (rawHeader[0] ?? '') : '';
      const matches =
        expected.length > 0 &&
        expected.length === provided.length &&
        timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
      if (!matches) throw forbidden('CSRF 校验失败：Cookie 写请求缺少或错误的 X-CSRF-Token');
    }
  });

  /* ---------------------------------- 路由 ---------------------------------- */
  await app.register(healthRoutes);
  await app.register(if01InternalRoutes, { prefix: '/internal' });
  await app.register(authRoutes, { prefix: API_PREFIX });
  await app.register(dashboardRoutes, { prefix: API_PREFIX });
  await app.register(workbenchRoutes, { prefix: API_PREFIX });
  await app.register(lookupsRoutes, { prefix: API_PREFIX });
  await app.register(deviceRoutes, { prefix: API_PREFIX });
  await app.register(twinRoutes, { prefix: API_PREFIX });
  await app.register(virtualBatchRoutes, { prefix: API_PREFIX });
  await app.register(algorithmVersionRoutes, { prefix: API_PREFIX });
  await app.register(alertRoutes, { prefix: API_PREFIX });
  await app.register(accessTicketRoutes, { prefix: API_PREFIX });
  await app.register(opsRoutes, { prefix: API_PREFIX });
await app.register(experimentRoutes, { prefix: API_PREFIX });
await app.register(experimentAssetRoutes, { prefix: API_PREFIX });
await app.register(exportRoutes, { prefix: API_PREFIX });
  await app.register(schedulingRoutes, { prefix: API_PREFIX });
  await app.register(schedulingBoardRoutes, { prefix: API_PREFIX });
  await app.register(opsConsistencyRoutes, { prefix: API_PREFIX });
  await app.register(maintenanceRoutes, { prefix: API_PREFIX });

  await app.ready();
  return app;
}
