/**
 * 健康检查（/health，不带 /api/v1 前缀）：直接返回 HealthStatus，供 Docker healthcheck 与探活使用。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { API_ROUTES, APP_VERSION, type HealthStatus } from '@lab/shared';

export const healthRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    API_ROUTES.health,
    {
      schema: {
        tags: ['系统'],
        summary: '健康检查',
        description:
          '检查 API 进程与数据库连通性（SELECT 1）。数据库正常返回 200 且 status=ok；数据库不可用返回 503 且 status=degraded、database=down。响应体直接为 HealthStatus（不包 {data}）。',
        security: [],
      },
    },
    async (request, reply) => {
      let database: 'up' | 'down' = 'up';
      try {
        await app.prisma.$queryRaw`SELECT 1`;
      } catch (error) {
        database = 'down';
        request.log.error({ err: error, requestId: request.id }, '健康检查失败：数据库不可用');
      }
      const body: HealthStatus = {
        status: database === 'up' ? 'ok' : 'degraded',
        database,
        version: APP_VERSION,
        timestamp: new Date().toISOString(),
        uptimeSeconds: Math.round(process.uptime()),
      };
      return reply.code(database === 'up' ? 200 : 503).send(body);
    },
  );
};
