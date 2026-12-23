/**
 * Phase 2 / T2-16：维护登记与恢复（设备优先；PLANNED → IN_PROGRESS → COMPLETED / CANCELLED）。
 * 维护期间阻断新排期/新派发；完成需确认并留痕；不粗暴终止在途 RUN。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client';
import { requireActor } from '../lib/auth';
import { buildAuditData } from '../lib/audit';
import { isAreaInScope } from '../lib/data-scope';
import { conflict, forbidden, notFound } from '../lib/errors';
import { nextDailyCode } from '../lib/ids';
import { enqueueOutbox } from '../lib/outbox';
import { AUTH_SECURITY } from '../lib/openapi';
import { withTransactionRetry } from '../lib/tx';
import { loadResourceOccupancy, resourceOccupancyKey } from '../services/resource-occupancy';

const resourceTypeSchema = z.enum(['DEVICE', 'STATION', 'SHARED_REGION']);
const createBodySchema = z
  .object({
    resourceType: resourceTypeSchema,
    resourceId: z.string().uuid(),
    reason: z.string().trim().min(2).max(500),
    type: z.enum(['MAINTENANCE', 'DISABLE']).optional(),
    plannedStartAt: z.string().datetime().optional(),
    ownerName: z.string().trim().max(100).optional(),
    affectsDispatch: z.boolean().optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();
const actionBodySchema = z.object({ note: z.string().trim().max(500).optional() }).strict();
const listQuerySchema = z.object({
  status: z.enum(['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']).optional(),
  resourceType: resourceTypeSchema.optional(),
  labAreaId: z.string().uuid().optional(),
});

async function resolveResource(
  tx: Prisma.TransactionClient,
  resourceType: string,
  resourceId: string,
): Promise<{ labAreaId: string; name: string } | null> {
  if (resourceType === 'DEVICE') {
    const row = await tx.device.findUnique({ where: { id: resourceId }, select: { labAreaId: true, name: true } });
    return row ? { labAreaId: row.labAreaId, name: row.name } : null;
  }
  if (resourceType === 'STATION') {
    const row = await tx.station.findUnique({ where: { id: resourceId }, select: { labAreaId: true, name: true } });
    return row ? { labAreaId: row.labAreaId, name: row.name } : null;
  }
  if (resourceType === 'SHARED_REGION') {
    const row = await tx.sharedRegion.findUnique({ where: { id: resourceId }, select: { labAreaId: true, name: true } });
    return row ? { labAreaId: row.labAreaId, name: row.name } : null;
  }
  return null;
}

export const maintenanceRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/maintenance-records',
    {
      preHandler: [app.authenticate, app.requirePermission('device:read')],
      schema: { security: AUTH_SECURITY, tags: ['调度'], summary: '维护记录列表', querystring: listQuerySchema },
    },
    async (request) => {
      const actor = requireActor(request);
      const query = request.query;
      const where: Prisma.MaintenanceRecordWhereInput = {
        ...(query.status ? { status: query.status } : {}),
        ...(query.resourceType ? { resourceType: query.resourceType } : {}),
      };
      // FIELD（LAB_AREA）：仅辖区资源；其余按项目/全部（device:read 权限已过滤无权限角色）
      if (!actor.dataScope.unrestricted) {
        const areaIds = actor.dataScope.labAreaIds;
        const [devices, stations, regions] = await Promise.all([
          app.prisma.device.findMany({ where: { labAreaId: { in: areaIds } }, select: { id: true } }),
          app.prisma.station.findMany({ where: { labAreaId: { in: areaIds } }, select: { id: true } }),
          app.prisma.sharedRegion.findMany({ where: { labAreaId: { in: areaIds } }, select: { id: true } }),
        ]);
        where.AND = [
          {
            OR: [
              { resourceType: 'DEVICE', resourceId: { in: devices.map((row) => row.id) } },
              { resourceType: 'STATION', resourceId: { in: stations.map((row) => row.id) } },
              { resourceType: 'SHARED_REGION', resourceId: { in: regions.map((row) => row.id) } },
            ],
          },
        ];
      }
      if (query.labAreaId) {
        // 可选 labAreaId 仅作为查询过滤；与 data_scope 的 AND 组合不会放宽范围
        where.AND = [
          ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
          {
            OR: [
              { resourceType: 'DEVICE', resourceId: { in: (await app.prisma.device.findMany({ where: { labAreaId: query.labAreaId }, select: { id: true } })).map((r) => r.id) } },
              { resourceType: 'STATION', resourceId: { in: (await app.prisma.station.findMany({ where: { labAreaId: query.labAreaId }, select: { id: true } })).map((r) => r.id) } },
              { resourceType: 'SHARED_REGION', resourceId: { in: (await app.prisma.sharedRegion.findMany({ where: { labAreaId: query.labAreaId }, select: { id: true } })).map((r) => r.id) } },
            ],
          },
        ];
      }
      const rows = await app.prisma.maintenanceRecord.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 200,
      });
      return { data: rows };
    },
  );

  app.post(
    '/maintenance-records',
    {
      preHandler: [app.authenticate, app.requirePermission('device:write')],
      schema: { security: AUTH_SECURITY, tags: ['调度'], summary: '登记维护/停用（PLANNED）', body: createBodySchema },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const body = request.body;
      const created = await withTransactionRetry(
        () =>
          app.prisma.$transaction(async (tx) => {
            const resource = await resolveResource(tx, body.resourceType, body.resourceId);
            if (!resource) throw notFound('维护目标资源不存在');
            if (!isAreaInScope(actor, resource.labAreaId)) throw forbidden('当前账号仅可维护所辖实验区内的资源');
            const active = await tx.maintenanceRecord.findFirst({
              where: {
                resourceType: body.resourceType,
                resourceId: body.resourceId,
                status: { in: ['PLANNED', 'IN_PROGRESS'] },
              },
              select: { id: true, code: true },
            });
            if (active) throw conflict(`该资源已有活动维护记录 ${active.code}`, { id: active.id });
            const now = new Date();
            const code = await nextDailyCode(tx, 'MNT', now);
            const record = await tx.maintenanceRecord.create({
              data: {
                code,
                resourceType: body.resourceType,
                resourceId: body.resourceId,
                resourceName: resource.name,
                type: body.type ?? 'MAINTENANCE',
                reason: body.reason,
                status: 'PLANNED',
                plannedStartAt: body.plannedStartAt ? new Date(body.plannedStartAt) : now,
                affectsDispatch: body.affectsDispatch ?? true,
                ownerId: actor.id,
                ownerName: body.ownerName ?? actor.displayName,
                createdBy: actor.id,
              },
            });
            await tx.auditLog.create({
              data: buildAuditData(actor, {
                action: 'maintenance.create',
                entityType: 'MaintenanceRecord',
                entityId: record.id,
                summary: `登记维护 ${code}：${body.resourceType} ${resource.name}，${body.reason}${body.note ? `；备注：${body.note}` : ''}`,
                details: { resourceType: body.resourceType, resourceId: body.resourceId, plannedStartAt: record.plannedStartAt.toISOString() },
              }),
            });
            return record;
          }),
        { attempts: 3, baseDelayMs: 40 },
      );
      reply.code(201);
      return { data: created };
    },
  );

  for (const action of ['start', 'complete', 'cancel'] as const) {
    app.post(
      `/maintenance-records/:id/${action}`,
      {
        preHandler: [app.authenticate, app.requirePermission('device:write')],
        schema: { security: AUTH_SECURITY, tags: ['调度'], summary: `维护记录 ${action}`, body: actionBodySchema },
      },
      async (request) => {
        const actor = requireActor(request);
        const id = (request.params as { id: string }).id;
        const note = request.body.note ?? '';
        const result = await withTransactionRetry(
          () =>
            app.prisma.$transaction(async (tx) => {
              const locked = await tx.$queryRaw<Array<{ id: string }>>`
                SELECT id FROM "maintenance_record" WHERE id = ${id} FOR UPDATE
              `;
              if (locked.length === 0) throw notFound('维护记录不存在');
              const record = await tx.maintenanceRecord.findUniqueOrThrow({ where: { id } });
              const resource = await resolveResource(tx, record.resourceType, record.resourceId);
              if (!resource) throw notFound('维护目标资源不存在');
              if (!isAreaInScope(actor, resource.labAreaId)) throw forbidden('当前账号仅可维护所辖实验区内的资源');
              const now = new Date();
              if (action === 'start') {
                if (record.status !== 'PLANNED') throw conflict('仅 PLANNED 维护记录可开始');
                await tx.maintenanceRecord.update({
                  where: { id },
                  data: { status: 'IN_PROGRESS', actualStartAt: now, updatedBy: actor.id },
                });
                if (record.resourceType === 'DEVICE') {
                  const device = await tx.device.findUnique({ where: { id: record.resourceId } });
                  if (device) {
                    await tx.device.update({
                      where: { id: device.id },
                      data: {
                        dispatchBlocked: true,
                        blockReason: 'MAINTENANCE',
                        blockedAt: now,
                        blockedBy: actor.id,
                        ...(device.status === 'AVAILABLE' ? { status: 'MAINTENANCE' } : {}),
                        updatedBy: actor.id,
                      },
                    });
                  }
                }
              } else if (action === 'complete') {
                if (!['PLANNED', 'IN_PROGRESS'].includes(record.status)) throw conflict('仅 PLANNED/IN_PROGRESS 维护记录可完成');
                await tx.maintenanceRecord.update({
                  where: { id },
                  data: {
                    status: 'COMPLETED',
                    actualEndAt: now,
                    recoveryConfirmedAt: now,
                    completedById: actor.id,
                    updatedBy: actor.id,
                  },
                });
                if (record.resourceType === 'DEVICE') {
                  const device = await tx.device.findUnique({ where: { id: record.resourceId } });
                  if (device && device.blockReason === 'MAINTENANCE') {
                    const occupancy = await loadResourceOccupancy(tx, [device.id], { resourceTypes: ['DEVICE'] });
                    const hasLiveOccupancy = (occupancy.get(resourceOccupancyKey('DEVICE', device.id)) ?? []).length > 0;
                    await tx.device.update({
                      where: { id: device.id },
                      data: {
                        dispatchBlocked: false,
                        blockReason: null,
                        blockedAt: null,
                        blockedBy: null,
                        ...(device.status === 'MAINTENANCE' && !hasLiveOccupancy ? { status: 'AVAILABLE' } : {}),
                        updatedBy: actor.id,
                      },
                    });
                  }
                }
                await enqueueOutbox(tx, {
                  aggregateType: 'MaintenanceRecord',
                  aggregateId: record.id,
                  eventType: 'scheduling.replan',
                  payload: { areaId: resource.labAreaId, reason: 'MAINTENANCE_COMPLETED' },
                  dedupeKey: `replan:maintenance:${record.id}`,
                });
              } else {
                if (!['PLANNED', 'IN_PROGRESS'].includes(record.status)) throw conflict('仅 PLANNED/IN_PROGRESS 维护记录可取消');
                await tx.maintenanceRecord.update({
                  where: { id },
                  data: { status: 'CANCELLED', actualEndAt: now, updatedBy: actor.id },
                });
                if (record.resourceType === 'DEVICE') {
                  const device = await tx.device.findUnique({ where: { id: record.resourceId } });
                  if (device && device.blockReason === 'MAINTENANCE') {
                    const occupancy = await loadResourceOccupancy(tx, [device.id], { resourceTypes: ['DEVICE'] });
                    const hasLiveOccupancy = (occupancy.get(resourceOccupancyKey('DEVICE', device.id)) ?? []).length > 0;
                    await tx.device.update({
                      where: { id: device.id },
                      data: {
                        dispatchBlocked: false,
                        blockReason: null,
                        blockedAt: null,
                        blockedBy: null,
                        ...(device.status === 'MAINTENANCE' && !hasLiveOccupancy ? { status: 'AVAILABLE' } : {}),
                        updatedBy: actor.id,
                      },
                    });
                  }
                }
              }
              await tx.auditLog.create({
                data: buildAuditData(actor, {
                  action: `maintenance.${action}`,
                  entityType: 'MaintenanceRecord',
                  entityId: id,
                  summary: `维护记录 ${record.code} ${action}：${record.resourceType} ${resource.name}${note ? `；备注：${note}` : ''}`,
                  details: { previousStatus: record.status, resourceType: record.resourceType, resourceId: record.resourceId },
                }),
              });
              return tx.maintenanceRecord.findUniqueOrThrow({ where: { id } });
            }),
          { attempts: 3, baseDelayMs: 40 },
        );
        return { data: result };
      },
    );
  }
};
