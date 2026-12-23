/**
 * Phase 2 / T2-15/16/17：调度队列、优先级调整、改期（释放预约→PENDING→再入队）与 tick 触发。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { API_ROUTES, idParamSchema } from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import { requireActor } from '../lib/auth';
import { buildAuditData } from '../lib/audit';
import {
  applicationScopeWhere,
  canReadApplication,
} from '../lib/access';
import { conflict, forbidden, notFound } from '../lib/errors';
import { applicationRefsInclude, toExperimentApplicationDTO } from '../lib/dto';
import { AUTH_SECURITY } from '../lib/openapi';
import { withTransactionRetry } from '../lib/tx';
import { enqueueOutbox } from '../lib/outbox';
import { runSchedulerTick } from '../services/scheduler';

const PRIORITY_ORDER: Record<string, number> = { P1: 1, P2: 2, P3: 3 };

const priorityBodySchema = z
  .object({
    priority: z.enum(['P1', 'P2', 'P3']),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

const tickBodySchema = z
  .object({
    areaId: z.string().uuid().optional(),
    applicationIds: z.array(z.string().uuid()).max(100).optional(),
    limit: z.number().int().min(1).max(500).optional(),
  })
  .strict();

const rescheduleBodySchema = z.object({ note: z.string().trim().max(500).optional() }).strict();

const queueQuerySchema = z.object({
  labAreaId: z.string().uuid().optional(),
  status: z.enum(['WAITING', 'SCHEDULED']).optional(),
});

export const schedulingRoutes: FastifyPluginAsyncZod = async (app) => {
  /** 调度队列/预约视图（按 data_scope 收敛） */
  app.get(
    '/scheduling/queue',
    {
      preHandler: [app.authenticate, app.requirePermission('experiment:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['调度'],
        summary: '调度队列与预约视图（WAITING / SCHEDULED）',
        querystring: queueQuerySchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const query = request.query;
      const filters: Prisma.ExperimentApplicationWhereInput[] = [
        applicationScopeWhere(actor),
        { status: { in: ['PENDING', 'SCHEDULED'] } },
        { queueEntries: { some: { status: { in: ['WAITING', 'SCHEDULED'] } } } },
      ];
      if (query.labAreaId) filters.push({ labAreaId: query.labAreaId });
      const apps = await app.prisma.experimentApplication.findMany({
        where: { AND: filters },
        include: {
          ...{ project: { select: { id: true, name: true } } },
          labArea: { select: { id: true, name: true, code: true } },
          applicant: { select: { id: true, displayName: true } },
          queueEntries: { orderBy: [{ enqueuedAt: 'asc' }, { id: 'asc' }] },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const reservations = await app.prisma.resourceReservation.findMany({
        where: {
          applicationId: { in: apps.map((row) => row.id) },
          status: { in: ['RESERVED', 'ACTIVE', 'HELD'] },
        },
        orderBy: [{ reservedFrom: 'asc' }, { id: 'asc' }],
      });
      const reservationsByApp = new Map<string, typeof reservations>();
      for (const reservation of reservations) {
        const key = reservation.applicationId ?? '';
        const list = reservationsByApp.get(key) ?? [];
        list.push(reservation);
        reservationsByApp.set(key, list);
      }

      // 每区 WAITING 队列位置：按 优先级 → plannedStartAt(空=最早) → enqueuedAt → id
      const waiting = apps
        .filter((row) => row.queueEntries.some((q) => q.status === 'WAITING'))
        .filter((row) => (query.status ? query.status === 'WAITING' : true))
        .sort((a, b) => {
          const pa = PRIORITY_ORDER[a.priority] ?? 9;
          const pb = PRIORITY_ORDER[b.priority] ?? 9;
          if (pa !== pb) return pa - pb;
          const sa = a.plannedStartAt?.getTime() ?? Number.NEGATIVE_INFINITY;
          const sb = b.plannedStartAt?.getTime() ?? Number.NEGATIVE_INFINITY;
          if (sa !== sb) return sa - sb;
          const qa = a.queueEntries.find((q) => q.status === 'WAITING')?.enqueuedAt.getTime() ?? Number.POSITIVE_INFINITY;
          const qb = b.queueEntries.find((q) => q.status === 'WAITING')?.enqueuedAt.getTime() ?? Number.POSITIVE_INFINITY;
          if (qa !== qb) return qa - qb;
          return a.id < b.id ? -1 : 1;
        });
      const waitingPositions = new Map<string, number>();
      waiting.forEach((row, index) => waitingPositions.set(row.id, index + 1));

      const items = apps
        .filter((row) => (query.status ? row.queueEntries.some((q) => q.status === query.status) : true))
        .map((row) => {
          const queue = row.queueEntries.find((q) => q.status === 'WAITING' || q.status === 'SCHEDULED');
          const reservation = reservationsByApp.get(row.id)?.[0];
          return {
            applicationId: row.id,
            code: row.code,
            name: row.name,
            status: row.status,
            priority: row.priority,
            plannedStartAt: row.plannedStartAt?.toISOString() ?? null,
            waitReasonCode: row.waitReasonCode,
            waitReasonDetail: row.waitReasonDetail,
            applicant: row.applicant,
            labArea: row.labArea,
            queue: queue
              ? {
                  id: queue.id,
                  status: queue.status,
                  priority: queue.priority,
                  enqueuedAt: queue.enqueuedAt.toISOString(),
                  waitReasonCode: queue.waitReasonCode,
                  waitReasonDetail: queue.waitReasonDetail,
                  position: waitingPositions.get(row.id) ?? null,
                }
              : null,
            reservation: reservation
              ? {
                  id: reservation.id,
                  code: reservation.code,
                  resourceType: reservation.resourceType,
                  resourceId: reservation.resourceId,
                  resourceName: reservation.resourceName,
                  reservedFrom: reservation.reservedFrom.toISOString(),
                  reservedTo: reservation.reservedTo.toISOString(),
                  status: reservation.status,
                }
              : null,
          };
        });
      return { data: items };
    },
  );

  /** 运维/测试触发一次 Scheduler tick；Worker 未接入前的可复跑入口 */
  app.post(
    '/scheduling/tick',
    {
      preHandler: [app.authenticate, app.requirePermission('ops:manage')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['调度'],
        summary: '触发一次自动排期 tick（需 ops:manage）',
        body: tickBodySchema,
      },
    },
    async (request) => {
      const result = await runSchedulerTick(app.prisma, {
        areaId: request.body.areaId,
        applicationIds: request.body.applicationIds,
        limit: request.body.limit,
      });
      return { data: result };
    },
  );

  /** R3 调整优先级：仅 PENDING/SCHEDULED；留痕；不抢占 RUNNING */
  app.patch(
    API_ROUTES.experimentApplications + '/:id/priority',
    {
      preHandler: [app.authenticate, app.requirePermission('experiment:schedule')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['调度'],
        summary: '调整实验优先级（R3；审计留痕；不抢占 RUNNING）',
        params: idParamSchema,
        body: priorityBodySchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const { id } = request.params;
      const { priority, note } = request.body;
      const outcome = await withTransactionRetry(
        () =>
          app.prisma.$transaction(async (tx) => {
            const locked = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT id FROM "experiment_application" WHERE id = ${id} FOR UPDATE
            `;
            if (locked.length === 0) throw notFound('实验申请不存在');
            const current = await tx.experimentApplication.findUnique({ where: { id } });
            if (!current) throw notFound('实验申请不存在');
            if (!canReadApplication(actor, current)) throw forbidden('无权访问该实验申请');
            if (!['PENDING', 'SCHEDULED'].includes(current.status)) {
              throw conflict('仅 PENDING / SCHEDULED 申请可调整优先级（不抢占 RUNNING 或终态）', {
                currentStatus: current.status,
              });
            }
            const updated = await tx.experimentApplication.update({
              where: { id },
              data: { priority, version: { increment: 1 } },
            });
            const queueUpdated = await tx.queueEntry.updateMany({
              where: { applicationId: id, status: 'WAITING' },
              data: { priority, updatedBy: actor.id },
            });
            await tx.auditLog.create({
              data: buildAuditData(actor, {
                action: 'experiment.priority',
                entityType: 'ExperimentApplication',
                entityId: id,
                summary: `调整实验 ${current.code} 优先级：${current.priority} → ${priority}${note ? `；备注：${note}` : ''}`,
                details: { previousPriority: current.priority, priority, queueEntriesUpdated: queueUpdated.count },
              }),
            });
            return { id: updated.id, code: updated.code, status: updated.status, priority: updated.priority };
          }),
        { attempts: 3, baseDelayMs: 40 },
      );
      return { data: outcome };
    },
  );

  /** 改期：SCHEDULED → PENDING；释放原 RESERVED 预约（保留历史）；再入 WAITING；审计 */
  app.post(
    API_ROUTES.experimentApplications + '/:id/reschedule',
    {
      preHandler: [app.authenticate, app.requirePermission('experiment:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['调度'],
        summary: '改期（SCHEDULED→PENDING；释放原预约；重新入队）',
        params: idParamSchema,
        body: rescheduleBodySchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const { id } = request.params;
      const note = request.body.note ?? '';
      const outcome = await withTransactionRetry(
        () =>
          app.prisma.$transaction(async (tx) => {
            const locked = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT id FROM "experiment_application" WHERE id = ${id} FOR UPDATE
            `;
            if (locked.length === 0) throw notFound('实验申请不存在');
            const current = await tx.experimentApplication.findUnique({ where: { id } });
            if (!current) throw notFound('实验申请不存在');
            const canSchedule = actor.permissions.includes('experiment:schedule');
            if (!canSchedule && actor.id !== current.applicantId) {
              throw forbidden('仅申请人本人或实验运营负责人可改期该实验');
            }
            if (!canReadApplication(actor, current)) throw forbidden('无权访问该实验申请');
            if (current.status !== 'SCHEDULED') {
              throw conflict('仅 SCHEDULED 申请可改期', { currentStatus: current.status });
            }
            const now = new Date();
            const released = await tx.resourceReservation.updateMany({
              where: { applicationId: id, status: { in: ['RESERVED', 'HELD'] } },
              data: { status: 'RELEASED', releaseReason: 'RESCHEDULE', updatedBy: actor.id, version: { increment: 1 } },
            });
            const updatedQueue = await tx.queueEntry.updateMany({
              where: { applicationId: id, status: 'SCHEDULED' },
              data: {
                status: 'WAITING',
                priority: current.priority,
                waitReasonCode: 'PENDING_SCHEDULE',
                waitReasonDetail: '改期：已释放原预约，等待重新排期',
                enqueuedAt: now,
                updatedBy: actor.id,
              },
            });
            if (updatedQueue.count === 0) {
              await tx.queueEntry.create({
                data: {
                  applicationId: id,
                  priority: current.priority,
                  status: 'WAITING',
                  waitReasonCode: 'PENDING_SCHEDULE',
                  waitReasonDetail: '改期：已释放原预约，等待重新排期',
                  enqueuedAt: now,
                  updatedBy: actor.id,
                },
              });
            }
            const updated = await tx.experimentApplication.update({
              where: { id },
              data: {
                status: 'PENDING',
                statusUpdatedAt: now,
                waitReasonCode: 'PENDING_SCHEDULE',
                waitReasonDetail: '改期：已释放原预约，等待重新排期',
                version: { increment: 1 },
              },
              include: applicationRefsInclude,
            });
            await enqueueOutbox(tx, {
              aggregateType: 'ExperimentApplication',
              aggregateId: id,
              eventType: 'scheduling.replan',
              payload: { areaId: current.labAreaId, applicationIds: [id], reason: 'RESCHEDULE' },
              dedupeKey: `replan:reschedule:${id}:${current.version}`,
            });
            await tx.auditLog.create({
              data: buildAuditData(actor, {
                action: 'experiment.reschedule',
                entityType: 'ExperimentApplication',
                entityId: id,
                summary: `实验 ${current.code} 改期：释放原预约并回到待排期（PENDING）${note ? `；备注：${note}` : ''}`,
                details: { releasedReservations: released.count, previousStatus: current.status },
              }),
            });
            return toExperimentApplicationDTO(updated);
          }),
        { attempts: 3, baseDelayMs: 40 },
      );
      return { data: outcome };
    },
  );
};
