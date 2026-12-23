/**
 * 告警台账：列表（分页）/ 状态处理。
 *
 * CR-01：行锁（SELECT ... FOR UPDATE）+ 事务内状态机校验，并发 PATCH 串行化；
 * CR-10：手动状态机严格收窄为 D5 ALT-01..03：OPEN→IN_PROGRESS→RESOLVED→CLOSED
 *        （同态幂等；不允许跳级/回退）；`note` 写入 resolutionNote / closeNote；
 *        RESOLVED 记录 resolvedAt/resolvedById/resolvedByName/resolutionNote；
 *        RESOLVED→CLOSED 记录 closedAt/closedById/closedByName/closeNote，**不覆盖**解决信息。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  API_ROUTES,
  alertListQuerySchema,
  idParamSchema,
  updateAlertSchema,
  type AlertStatus,
} from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import { buildAuditData } from '../lib/audit';
import { alertScopeWhere } from '../lib/access';
import { requireActor } from '../lib/auth';
import { alertInclude, toAlertDTO } from '../lib/dto';
import {
  alertStatusLabel,
  canTransitionAlert,
  nextAlertStatuses,
} from '../lib/alerts';
import { conflict, notFound } from '../lib/errors';
import { AUTH_SECURITY } from '../lib/openapi';
import { ok, pageSlice, paginated } from '../lib/response';
import { withTransactionRetry } from '../lib/tx';

export { MANUAL_ALERT_TRANSITIONS, canTransitionAlert } from '../lib/alerts';

/** 中断状态中文标签（用于 ALT-03 关闭前置校验的错误提示） */
const INTERRUPTION_STATUS_LABEL: Record<string, string> = {
  OPEN: '待处理',
  IN_PROGRESS: '处理中',
  PENDING_VERIFY: '待核实',
  RESOLVED: '已解决',
  CLOSED: '已关闭',
};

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
          '分页返回告警台账（含设备名称、关联申请编号、处理说明/关闭信息/重复次数），默认按 createdAt 倒序（createdAt desc, id desc 稳定排序）；支持按 status（OPEN/IN_PROGRESS/RESOLVED/CLOSED）筛选。',
        querystring: alertListQuerySchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const query = request.query;
      const where: Prisma.AlertRecordWhereInput = {
        AND: [alertScopeWhere(actor), ...(query.status ? [{ status: query.status }] : [])],
      };
      const { skip, take } = pageSlice(query);
      const [rows, total] = await Promise.all([
        app.prisma.alertRecord.findMany({
          where,
          include: alertInclude,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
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
        summary: '处理告警（严格状态机 + 处理说明留痕）',
        description:
          '按 updateAlertSchema 更新告警状态。手动迁移严格为 D5 口径：OPEN→IN_PROGRESS→RESOLVED→CLOSED（同态幂等 200，不写审计；其它跳级/回退/跨级 → 409 CONFLICT）。RESOLVED 时写入 resolvedAt/resolvedById/resolvedByName 与 resolutionNote（note 或默认文案）；RESOLVED→CLOSED 时写入 closedAt/closedById/closedByName 与 closeNote（note 或默认文案），且不覆盖已有解决信息；关闭前校验关联中断（ALT-03）：若告警关联中断仍为 OPEN/IN_PROGRESS/PENDING_VERIFY → 409（details.interruptionCode/interruptionStatus），须先完成现场核实（RESUME/FAIL/CONFIRM_CANCEL 使中断 RESOLVED/CLOSED）或先由系统自动解决；无关联中断可正常关闭。审计 alert.update 记录前后状态与 note。并发 PATCH 通过行锁串行化。',
        params: idParamSchema,
        body: updateAlertSchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const target = request.body.status;
      const note = request.body.note?.trim() || '';
      const alertId = request.params.id;

      const result = await withTransactionRetry(
        () =>
          app.prisma.$transaction(
            async (tx) => {
              // 行锁：并发 PATCH 串行化（不存在的行不加锁，随后 findUnique → 404）
              await tx.$queryRaw`SELECT id FROM "alert_record" WHERE id = ${alertId} FOR UPDATE`;
              const current = await tx.alertRecord.findUnique({
                where: { id: alertId },
                include: alertInclude,
              });
              if (!current) throw notFound('告警不存在');

              const from = current.status as AlertStatus;
              if (from === target) {
                // 同态幂等：不改时间戳/解决信息、不写审计
                return { row: current, changed: false as const, from };
              }
              if (!canTransitionAlert(from, target)) {
                const next = nextAlertStatuses(from);
                throw conflict(
                  `告警当前状态「${alertStatusLabel(from)}」不允许转为「${alertStatusLabel(target)}」；允许的下一状态：${
                    next.length > 0 ? next.map((status) => alertStatusLabel(status)).join('、') : '无（已关闭）'
                  }`,
                  { from, to: target, allowedNextStatuses: next },
                );
              }

              const now = new Date();
              let data: Prisma.AlertRecordUncheckedUpdateInput;
              let summaryTail = '';
              if (from === 'OPEN' && target === 'IN_PROGRESS') {
                data = { status: 'IN_PROGRESS' };
                summaryTail = note ? `；处理说明：${note}` : '';
              } else if (from === 'IN_PROGRESS' && target === 'RESOLVED') {
                const resolutionNote = note || `由 ${actor.displayName} 标记已解决`;
                data = {
                  status: 'RESOLVED',
                  resolvedAt: now,
                  resolvedById: actor.id,
                  resolvedByName: actor.displayName,
                  resolutionNote,
                };
                summaryTail = `；处理说明：${resolutionNote}`;
              } else if (from === 'RESOLVED' && target === 'CLOSED') {
                // CR-10 / D5 ALT-03 前置：关联中断尚未核实处理（非 RESOLVED/CLOSED）时不允许关闭告警
                if (current.interruptionId) {
                  const interruption = await tx.interruptionRecord.findUnique({
                    where: { id: current.interruptionId },
                    select: { code: true, status: true },
                  });
                  if (interruption && !['RESOLVED', 'CLOSED'].includes(interruption.status)) {
                    throw conflict(
                      `关联中断 ${interruption.code} 尚未核实处理（当前状态：${
                        INTERRUPTION_STATUS_LABEL[interruption.status] ?? interruption.status
                      }），不能关闭告警；请先完成现场核实（恢复执行 / 异常结束 / 确认取消）后再关闭`,
                      {
                        interruptionCode: interruption.code,
                        interruptionStatus: interruption.status,
                        requiredInterruptionStatuses: ['RESOLVED', 'CLOSED'],
                      },
                    );
                  }
                }
                // 关闭不覆盖 resolved* 信息
                const closeNote = note || `由 ${actor.displayName} 复核关闭`;
                data = {
                  status: 'CLOSED',
                  closedAt: now,
                  closedById: actor.id,
                  closedByName: actor.displayName,
                  closeNote,
                };
                summaryTail = `；关闭说明：${closeNote}`;
              } else {
                throw conflict(
                  `告警当前状态「${alertStatusLabel(from)}」不允许转为「${alertStatusLabel(target)}」`,
                  { from, to: target, allowedNextStatuses: nextAlertStatuses(from) },
                );
              }

              const updated = await tx.alertRecord.update({
                where: { id: current.id },
                data,
                include: alertInclude,
              });
              await tx.auditLog.create({
                data: buildAuditData(actor, {
                  action: 'alert.update',
                  entityType: 'AlertRecord',
                  entityId: current.id,
                  summary: `告警 ${current.code}「${current.title}」状态更新：${alertStatusLabel(from)} → ${alertStatusLabel(target)}${summaryTail}`,
                  details: {
                    from,
                    to: target,
                    note: note || null,
                    resolutionNote:
                      target === 'RESOLVED' ? (data.resolutionNote as string | null) : current.resolutionNote,
                    closeNote: target === 'CLOSED' ? (data.closeNote as string | null) : current.closeNote,
                  },
                }),
              });
              return { row: updated, changed: true as const, from };
            },
            { maxWait: 10_000, timeout: 15_000 },
          ),
        { attempts: 3, baseDelayMs: 50 },
      );

      if (result.changed) {
        request.log.info(
          { alertId, from: result.from, to: target, actorId: actor.id },
          '告警状态更新',
        );
      }
      return ok(toAlertDTO(result.row));
    },
  );
};
