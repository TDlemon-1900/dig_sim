/**
 * Phase 2 / T2-31 最小 AccessTicket 生命周期：
 * request（ticket:request）→ approve / reject（ticket:approve，非自审）→ revoke（审批人或 requester 本人）。
 * 授权码必须位于 TICKET_GRANTABLE_PERMISSIONS 白名单；到期由 Worker 的 expireAccessTickets 处理。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client';
import { buildAuditData } from '../lib/audit';
import { requireActor } from '../lib/auth';
import { TICKET_GRANTABLE_PERMISSIONS } from '../lib/data-scope';
import { conflict, forbidden, notFound, validationError } from '../lib/errors';
import { nextDailyCode } from '../lib/ids';
import { AUTH_SECURITY } from '../lib/openapi';

const grantSchema = z.object({
  permissionCode: z.string().min(1).max(60),
  projectId: z.string().uuid(),
  labAreaId: z.string().uuid().optional(),
});

const requestSchema = z.object({
  reason: z.string().trim().min(1).max(500),
  grants: z.array(grantSchema).min(1).max(20),
  startsAt: z.string().datetime({ offset: true }).optional(),
  expiresAt: z.string().datetime({ offset: true }),
});

export const accessTicketRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/access-tickets',
    {
      preHandler: [app.authenticate],
      schema: {
        security: AUTH_SECURITY,
        tags: ['工单'],
        summary: '权限工单列表（审批人全部 / 其他仅本人）',
        description: 'ticket:approve 可查看全部；其他登录用户仅能查看 requesterId=本人的工单；支持 status、limit（≤200）。',
        querystring: z.object({
          status: z.string().trim().max(20).optional(),
          limit: z.coerce.number().int().min(1).max(200).default(100),
        }),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const canApprove = actor.permissions.includes('ticket:approve');
      const where: Prisma.AccessTicketWhereInput = {
        ...(canApprove ? {} : { requesterId: actor.id }),
        ...(request.query.status ? { status: request.query.status } : {}),
      };
      const tickets = await app.prisma.accessTicket.findMany({
        where,
        orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
        take: request.query.limit,
        include: { grants: true },
      });
      return { data: tickets };
    },
  );

  app.get(
    '/access-tickets/:id',
    {
      preHandler: [app.authenticate],
      schema: {
        security: AUTH_SECURITY,
        tags: ['工单'],
        summary: '权限工单详情（审批人 / requester 本人）',
        description: 'ticket:approve 或 requester 本人可读取；其他用户 403。',
        params: z.object({ id: z.string().uuid() }),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const ticket = await app.prisma.accessTicket.findUnique({
        where: { id: request.params.id },
        include: { grants: true },
      });
      if (!ticket) throw notFound('工单不存在');
      const canApprove = actor.permissions.includes('ticket:approve');
      if (!canApprove && ticket.requesterId !== actor.id) throw forbidden('无权查看该工单');
      return { data: ticket };
    },
  );

  app.post(
    '/access-tickets',
    {
      preHandler: [app.authenticate, app.requirePermission('ticket:request')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['工单'],
        summary: '申请临时权限工单',
        description:
          'ticket:request 提交 reason + grants[{permissionCode(白名单), projectId, labAreaId?}] + expiresAt（可选 startsAt）；管理类权限不在白名单会被 400；新工单 PENDING，需他审。',
        body: requestSchema,
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const body = request.body;
      const now = new Date();
      const startsAt = body.startsAt ? new Date(body.startsAt) : null;
      const expiresAt = new Date(body.expiresAt);
      if (expiresAt.getTime() <= now.getTime()) throw validationError('expiresAt 必须晚于当前时间');
      if (startsAt && startsAt.getTime() >= expiresAt.getTime()) throw validationError('startsAt 必须早于 expiresAt');
      const allowed = new Set<string>(TICKET_GRANTABLE_PERMISSIONS);
      for (const grant of body.grants) {
        if (!allowed.has(grant.permissionCode)) {
          throw validationError(`权限 ${grant.permissionCode} 不在可申请白名单内（管理权限不可工单授予）`);
        }
        const project = await app.prisma.project.findUnique({ where: { id: grant.projectId }, select: { id: true } });
        if (!project) throw validationError('项目不存在');
        if (grant.labAreaId) {
          const area = await app.prisma.labArea.findUnique({
            where: { id: grant.labAreaId },
            select: { id: true, projectId: true },
          });
          if (!area || area.projectId !== grant.projectId) throw validationError('实验区不属于该项目或不存在');
        }
      }
      const unique = new Set(body.grants.map((grant) => `${grant.permissionCode}|${grant.projectId}|${grant.labAreaId ?? ''}`));
      if (unique.size !== body.grants.length) throw validationError('grants 中存在重复授权');
      const ticket = await app.prisma.$transaction(async (tx) => {
        const ticketNo = await nextDailyCode(tx, 'TKT', now);
        const created = await tx.accessTicket.create({
          data: {
            ticketNo,
            requesterId: actor.id,
            reason: body.reason,
            status: 'PENDING',
            requestedAt: now,
            startsAt,
            expiresAt,
            grants: {
              create: body.grants.map((grant) => ({
                permissionCode: grant.permissionCode,
                projectId: grant.projectId,
                labAreaId: grant.labAreaId ?? null,
              })),
            },
          },
          include: { grants: true },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'access_ticket.request',
            entityType: 'AccessTicket',
            entityId: created.id,
            summary: `申请权限工单 ${created.ticketNo}（${body.grants.length} 项授权）`,
            details: { expiresAt: body.expiresAt, startsAt: body.startsAt ?? null },
          }),
        });
        return created;
      });
      reply.code(201);
      return { data: ticket };
    },
  );

  app.post(
    '/access-tickets/:id/approve',
    {
      preHandler: [app.authenticate, app.requirePermission('ticket:approve')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['工单'],
        summary: '审批通过工单（非自审）',
        description: 'ticket:approve；仅 PENDING；不允许 requester 自审；写 access_ticket.approve 审计。',
        params: z.object({ id: z.string().uuid() }),
        body: z.object({ note: z.string().trim().max(500).optional() }),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const ticket = await app.prisma.accessTicket.findUnique({ where: { id: request.params.id } });
      if (!ticket) throw notFound('工单不存在');
      if (ticket.requesterId === actor.id) throw forbidden('工单申请人不得自审');
      if (ticket.status !== 'PENDING') throw conflict('仅 PENDING 工单可审批通过');
      const now = new Date();
      const updated = await app.prisma.$transaction(async (tx) => {
        const result = await tx.accessTicket.update({
          where: { id: ticket.id },
          data: { status: 'APPROVED', approvedById: actor.id, approvedAt: now, approvalNote: request.body.note ?? null },
          include: { grants: true },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'access_ticket.approve',
            entityType: 'AccessTicket',
            entityId: ticket.id,
            summary: `审批通过工单 ${ticket.ticketNo}`,
            details: { note: request.body.note ?? null },
          }),
        });
        return result;
      });
      return { data: updated };
    },
  );

  app.post(
    '/access-tickets/:id/reject',
    {
      preHandler: [app.authenticate, app.requirePermission('ticket:approve')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['工单'],
        summary: '拒绝工单（非自审）',
        description: 'ticket:approve；仅 PENDING；requester 不可自审；写 access_ticket.reject 审计；拒绝原因必填。',
        params: z.object({ id: z.string().uuid() }),
        body: z.object({ note: z.string().trim().min(1).max(500) }),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const ticket = await app.prisma.accessTicket.findUnique({ where: { id: request.params.id } });
      if (!ticket) throw notFound('工单不存在');
      if (ticket.requesterId === actor.id) throw forbidden('工单申请人不得自审');
      if (ticket.status !== 'PENDING') throw conflict('仅 PENDING 工单可拒绝');
      const now = new Date();
      const updated = await app.prisma.$transaction(async (tx) => {
        const result = await tx.accessTicket.update({
          where: { id: ticket.id },
          data: { status: 'REJECTED', approvedById: actor.id, approvedAt: now, approvalNote: request.body.note },
          include: { grants: true },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'access_ticket.reject',
            entityType: 'AccessTicket',
            entityId: ticket.id,
            summary: `拒绝工单 ${ticket.ticketNo}`,
            details: { note: request.body.note },
          }),
        });
        return result;
      });
      return { data: updated };
    },
  );

  app.post(
    '/access-tickets/:id/revoke',
    {
      preHandler: [app.authenticate],
      schema: {
        security: AUTH_SECURITY,
        tags: ['工单'],
        summary: '撤销工单（审批人或申请人本人）',
        description:
          '仅审批权限或 requester 本人可撤销；PENDING/APPROVED/ACTIVE 可撤销；status=REVOKED、撤销人/时间；撤销 requester 全部活跃会话 TICKET_REVOKED；写 access_ticket.revoke 审计。',
        params: z.object({ id: z.string().uuid() }),
        body: z.object({ note: z.string().trim().max(500).optional() }).optional(),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const ticket = await app.prisma.accessTicket.findUnique({ where: { id: request.params.id } });
      if (!ticket) throw notFound('工单不存在');
      const canApprove = actor.permissions.includes('ticket:approve');
      if (!canApprove && ticket.requesterId !== actor.id) throw forbidden('仅申请人本人或审批人可撤销工单');
      if (!['PENDING', 'APPROVED', 'ACTIVE'].includes(ticket.status)) {
        throw conflict('当前工单状态不可撤销');
      }
      const now = new Date();
      const updated = await app.prisma.$transaction(async (tx) => {
        const result = await tx.accessTicket.update({
          where: { id: ticket.id },
          data: {
            status: 'REVOKED',
            revokedById: actor.id,
            revokedAt: now,
            ...(request.body?.note ? { approvalNote: request.body.note } : {}),
          },
          include: { grants: true },
        });
        await tx.authSession.updateMany({
          where: { userId: ticket.requesterId, revokedAt: null },
          data: { revokedAt: now, revokeReason: 'TICKET_REVOKED' },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'access_ticket.revoke',
            entityType: 'AccessTicket',
            entityId: ticket.id,
            summary: `撤销工单 ${ticket.ticketNo}`,
            details: { note: request.body?.note ?? null },
          }),
        });
        return result;
      });
      return { data: updated };
    },
  );
};
