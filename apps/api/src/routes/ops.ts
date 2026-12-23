/**
 * 运营：用户列表（分页）与审计日志（分页）。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  API_ROUTES,
  auditLogListQuerySchema,
  idParamSchema,
  userListQuerySchema,
} from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import { buildAuditData } from '../lib/audit';
import { requireActor } from '../lib/auth';
import {
  toAuditDTO,
  toUserListItemDTO,
  userWithRoleInclude,
} from '../lib/dto';
import { forbidden, notFound, validationError } from '../lib/errors';
import { AUTH_SECURITY } from '../lib/openapi';
import { pageSlice, paginated } from '../lib/response';

export const opsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    API_ROUTES.users,
    {
      preHandler: [app.authenticate, app.requirePermission('user:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '用户列表（分页）',
        description:
          '分页返回用户与角色、权限、isActive、createdAt、lastLoginAt；支持 search（匹配 username/displayName/email）。默认按创建时间升序。',
        querystring: userListQuerySchema,
      },
    },
    async (request) => {
      const query = request.query;
      const where: Prisma.UserWhereInput = {};
      if (query.search) {
        where.OR = [
          { username: { contains: query.search, mode: 'insensitive' } },
          { displayName: { contains: query.search, mode: 'insensitive' } },
          { email: { contains: query.search, mode: 'insensitive' } },
        ];
      }
      const { skip, take } = pageSlice(query);
      const [rows, total] = await Promise.all([
        app.prisma.user.findMany({
          where,
          include: userWithRoleInclude,
          orderBy: [{ createdAt: 'asc' }, { username: 'asc' }, { id: 'asc' }],
          skip,
          take,
        }),
        app.prisma.user.count({ where }),
      ]);
      return paginated(rows.map(toUserListItemDTO), total, query);
    },
  );

  app.patch(
    API_ROUTES.users + '/:id',
    {
      preHandler: [app.authenticate, app.requirePermission('user:manage')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '更新账号状态/主角色（撤销该用户全部会话）',
        description:
          'user:manage 最小实现：可修改 isActive（同时同步 status ACTIVE/DISABLED）与 roleId（仅更新主角色）；不得修改自己。停用→撤销该用户 all auth_session（USER_DISABLED）；改角色→撤销（ROLE_CHANGED）；写 user.update 审计。完整角色矩阵/最后管理员保护/多角色管理尚未实现。',
        params: idParamSchema,
        body: z.object({
          isActive: z.boolean().optional(),
          roleId: z.string().uuid().optional(),
        }),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const userId = request.params.id;
      const body = request.body;
      if (body.isActive === undefined && body.roleId === undefined) {
        throw validationError('至少提供 isActive 或 roleId');
      }
      if (userId === actor.id) throw forbidden('不得修改自己的账号状态或角色');
      const target = await app.prisma.user.findUnique({ where: { id: userId } });
      if (!target) throw notFound('用户不存在');
      const changes: string[] = [];
      let revokeReason: string | null = null;
      if (body.isActive !== undefined && body.isActive !== target.isActive) {
        changes.push(`isActive: ${target.isActive} → ${body.isActive}`);
        if (!body.isActive) revokeReason = 'USER_DISABLED';
      }
      if (body.roleId !== undefined && body.roleId !== target.roleId) {
        const role = await app.prisma.role.findUnique({ where: { id: body.roleId } });
        if (!role) throw validationError('角色不存在');
        changes.push(`roleId: ${target.roleId} → ${body.roleId}`);
        if (!revokeReason) revokeReason = 'ROLE_CHANGED';
      }
      if (changes.length === 0) {
        const unchanged = await app.prisma.user.findUniqueOrThrow({
          where: { id: userId },
          include: userWithRoleInclude,
        });
        return { data: toUserListItemDTO(unchanged) };
      }
      const now = new Date();
      const updated = await app.prisma.$transaction(async (tx) => {
        const user = await tx.user.update({
          where: { id: userId },
          data: {
            ...(body.isActive !== undefined
              ? { isActive: body.isActive, status: body.isActive ? 'ACTIVE' : 'DISABLED' }
              : {}),
            ...(body.roleId !== undefined ? { roleId: body.roleId } : {}),
          },
          include: userWithRoleInclude,
        });
        if (revokeReason) {
          await tx.authSession.updateMany({
            where: { userId, revokedAt: null },
            data: { revokedAt: now, revokeReason },
          });
        }
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'user.update',
            entityType: 'User',
            entityId: userId,
            summary: `更新账号 ${target.username}：${changes.join('；')}`,
            details: { changes, revokeReason },
          }),
        });
        return user;
      });
      return { data: toUserListItemDTO(updated) };
    },
  );

  app.get(
    API_ROUTES.auditLogs,
    {
      preHandler: [app.authenticate, app.requirePermission('audit:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '审计日志（分页）',
        description:
          '分页返回审计日志（倒序 createdAt）；支持 entityType / entityId 精确过滤与 search（匹配 actorName/summary）。审计日志只追加、不可修改。',
        querystring: auditLogListQuerySchema,
      },
    },
    async (request) => {
      const query = request.query;
      const where: Prisma.AuditLogWhereInput = {};
      if (query.entityType) where.entityType = query.entityType;
      if (query.entityId) where.entityId = query.entityId;
      if (query.search) {
        where.OR = [
          { actorName: { contains: query.search, mode: 'insensitive' } },
          { summary: { contains: query.search, mode: 'insensitive' } },
        ];
      }
      const { skip, take } = pageSlice(query);
      const [rows, total] = await Promise.all([
        app.prisma.auditLog.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip,
          take,
        }),
        app.prisma.auditLog.count({ where }),
      ]);
      return paginated(rows.map(toAuditDTO), total, query);
    },
  );
};
