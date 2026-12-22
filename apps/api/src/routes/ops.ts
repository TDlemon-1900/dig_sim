/**
 * 运营：用户列表（分页）与审计日志（分页）。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  API_ROUTES,
  auditLogListQuerySchema,
  userListQuerySchema,
} from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import {
  toAuditDTO,
  toUserListItemDTO,
  userWithRoleInclude,
} from '../lib/dto';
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
