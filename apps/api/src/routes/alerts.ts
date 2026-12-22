/**
 * 告警台账：列表（分页）/ 状态处理（OPEN→IN_PROGRESS→RESOLVED→CLOSED，允许 OPEN→RESOLVED/CLOSED、IN_PROGRESS→CLOSED；同态幂等；回退/非法迁移 409）。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  ALERT_STATUS_META,
  API_ROUTES,
  alertListQuerySchema,
  idParamSchema,
  updateAlertSchema,
  type AlertStatus,
} from '@lab/shared';
import { buildAuditData } from '../lib/audit';
import { requireActor } from '../lib/auth';
import { alertInclude, toAlertDTO } from '../lib/dto';
import { conflict, notFound } from '../lib/errors';
import { AUTH_SECURITY } from '../lib/openapi';
import { ok, pageSlice, paginated } from '../lib/response';

/** 允许的告警状态迁移（同态幂等另行处理） */
export const ALERT_TRANSITIONS: Record<AlertStatus, AlertStatus[]> = {
  OPEN: ['IN_PROGRESS', 'RESOLVED', 'CLOSED'],
  IN_PROGRESS: ['RESOLVED', 'CLOSED'],
  RESOLVED: ['CLOSED'],
  CLOSED: [],
};

export function canTransitionAlert(from: AlertStatus, to: AlertStatus): boolean {
  if (from === to) return true;
  return (ALERT_TRANSITIONS[from] ?? []).includes(to);
}

const statusLabel = (status: string): string =>
  ALERT_STATUS_META[status as AlertStatus]?.label ?? status;

export const alertRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    API_ROUTES.alerts,
    {
      preHandler: [app.authenticate, app.requirePermission('alerts:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['告警'],
        summary: '告警列表（分页）',
        description:
          '分页返回告警台账（含设备名称、关联申请编号），默认按 createdAt 倒序；支持按 status（OPEN/IN_PROGRESS/RESOLVED/CLOSED）筛选。',
        querystring: alertListQuerySchema,
      },
    },
    async (request) => {
      const query = request.query;
      const where = query.status ? { status: query.status } : {};
      const { skip, take } = pageSlice(query);
      const [rows, total] = await Promise.all([
        app.prisma.alertRecord.findMany({
          where,
          include: alertInclude,
          orderBy: { createdAt: 'desc' },
          skip,
          take,
        }),
        app.prisma.alertRecord.count({ where }),
      ]);
      return paginated(rows.map(toAlertDTO), total, query);
    },
  );

  app.patch(
    API_ROUTES.alerts + '/:id',
    {
      preHandler: [app.authenticate, app.requirePermission('alerts:manage')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['告警'],
        summary: '处理告警（更新状态）',
        description:
          '按 updateAlertSchema 更新告警状态：允许 OPEN→IN_PROGRESS/RESOLVED/CLOSED、IN_PROGRESS→RESOLVED/CLOSED、RESOLVED→CLOSED；同态调用幂等返回当前记录；回退或其它非法迁移返回 409 CONFLICT。RESOLVED/CLOSED 时写入 resolvedAt=now 与 resolvedBy；写入审计 alert.update。',
        params: idParamSchema,
        body: updateAlertSchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const target = request.body.status;
      const row = await app.prisma.alertRecord.findUnique({
        where: { id: request.params.id },
        include: alertInclude,
      });
      if (!row) throw notFound('告警不存在');

      const from = row.status as AlertStatus;
      if (from === target) {
        // 同态幂等：不写审计、不改变时间戳
        return ok(toAlertDTO(row));
      }
      if (!canTransitionAlert(from, target)) {
        throw conflict(
          `告警当前状态「${statusLabel(from)}」不允许转为「${statusLabel(target)}」；允许的下一状态：${[
            from,
            ...(ALERT_TRANSITIONS[from] ?? []),
          ]
            .map((status) => statusLabel(status))
            .join('、')}`,
          { from, to: target, allowed: ALERT_TRANSITIONS[from] ?? [] },
        );
      }

      const now = new Date();
      const isResolved = target === 'RESOLVED' || target === 'CLOSED';
      const updated = await app.prisma.$transaction(async (tx) => {
        const next = await tx.alertRecord.update({
          where: { id: row.id },
          data: {
            status: target,
            resolvedById: isResolved ? actor.id : null,
            resolvedAt: isResolved ? now : null,
            resolutionNote:
              target === 'RESOLVED'
                ? `由 ${actor.displayName} 标记已解决`
                : target === 'CLOSED'
                  ? `由 ${actor.displayName} 复核关闭`
                  : null,
          },
          include: alertInclude,
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'alert.update',
            entityType: 'AlertRecord',
            entityId: row.id,
            summary: `告警 ${row.code}「${row.title}」状态更新：${statusLabel(from)} → ${statusLabel(target)}`,
            details: { from, to: target, code: row.code },
          }),
        });
        return next;
      });

      request.log.info({ alertId: updated.id, from, to: target }, '告警状态更新');
      return ok(toAlertDTO(updated));
    },
  );
};
