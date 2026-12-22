/**
 * 虚拟评测：批次列表（分页）/ 批次详情（含 runs 与失败原因聚合）。
 * totalRuns/succeededRuns/failedRuns/successRate 由 runs 实时统计；total=0 时 successRate=null。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  API_ROUTES,
  idParamSchema,
  virtualBatchListQuerySchema,
} from '@lab/shared';
import {
  toVirtualBatchDTO,
  toVirtualBatchDetailDTO,
  virtualBatchDetailInclude,
  virtualBatchInclude,
} from '../lib/dto';
import { notFound } from '../lib/errors';
import { AUTH_SECURITY } from '../lib/openapi';
import { ok, pageSlice, paginated } from '../lib/response';

export const virtualBatchRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    API_ROUTES.virtualBatches,
    {
      preHandler: [app.authenticate, app.requirePermission('virtual:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['虚拟评测'],
        summary: '虚拟批次列表（分页）',
        description:
          '分页返回虚拟评测批次，默认按 createdAt 倒序。totalRuns/succeededRuns/failedRuns/successRate 由子运行实时统计：succeeded=SUCCEEDED；failed=FAILED+CANCELLED；successRate 为 0–100 的百分数（保留 1 位小数），total=0 时为 null。支持按 status 筛选。',
        querystring: virtualBatchListQuerySchema,
      },
    },
    async (request) => {
      const query = request.query;
      const where = query.status ? { status: query.status } : {};
      const { skip, take } = pageSlice(query);
      const [rows, total] = await Promise.all([
        app.prisma.virtualBatch.findMany({
          where,
          include: virtualBatchInclude,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip,
          take,
        }),
        app.prisma.virtualBatch.count({ where }),
      ]);
      return paginated(rows.map(toVirtualBatchDTO), total, query);
    },
  );

  app.get(
    API_ROUTES.virtualBatches + '/:id',
    {
      preHandler: [app.authenticate, app.requirePermission('virtual:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['虚拟评测'],
        summary: '虚拟批次详情（含运行明细与失败原因聚合）',
        description:
          '返回批次信息、runs 列表（runNo、status、scenarioName、sampleName、durationMs、failureReason、attempt）与 failureReasons（按失败原因聚合 {reason,count}，倒序）。',
        params: idParamSchema,
      },
    },
    async (request) => {
      const batch = await app.prisma.virtualBatch.findUnique({
        where: { id: request.params.id },
        include: virtualBatchDetailInclude,
      });
      if (!batch) throw notFound('虚拟评测批次不存在');
      return ok(toVirtualBatchDetailDTO(batch));
    },
  );
};
