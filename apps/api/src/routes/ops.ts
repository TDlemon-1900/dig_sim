/**
 * 运营：用户列表（分页）与审计日志（分页）。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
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
import { conflict, forbidden, notFound, validationError } from '../lib/errors';
import { AUTH_SECURITY } from '../lib/openapi';
import { pageSlice, paginated } from '../lib/response';
import { verifyAuditChainInDb } from '../services/audit-chain-verify';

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
    '/roles',
    {
      preHandler: [app.authenticate, app.requirePermission('user:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '角色目录（含已授予权限码）',
        description: '只读返回 8 个内置角色及 role_permission 授权码；不修改矩阵。',
      },
    },
    async () => {
      const roles = await app.prisma.role.findMany({
        orderBy: [{ code: 'asc' }],
        include: { rolePermissions: { include: { permission: { select: { code: true } } } } },
      });
      return {
        data: roles.map((role) => ({
          id: role.id,
          code: role.code,
          name: role.name,
          description: role.description,
          scopeType: role.scopeType,
          isBuiltin: role.isBuiltin,
          status: role.status,
          permissions: role.rolePermissions.map((grant) => grant.permission.code).sort(),
        })),
      };
    },
  );

  app.get(
    '/permissions',
    {
      preHandler: [app.authenticate, app.requirePermission('user:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '权限目录（31 项）',
        description: '只读返回权限码/名称/说明目录（不返回内部 UUID 之外的信息）。',
      },
    },
    async () => {
      const permissions = await app.prisma.permission.findMany({
        orderBy: [{ code: 'asc' }],
        select: { code: true, name: true, description: true },
      });
      return { data: permissions };
    },
  );

  app.post(
    API_ROUTES.users,
    {
      preHandler: [app.authenticate, app.requirePermission('user:manage')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '创建账号（最小实现）',
        description:
          'user:manage 创建 LOCAL 账号：username 唯一、displayName、可选 email、密码≥8、roleId 必须存在；bcrypt 存储 passwordHash；写 user.create 审计。',
        body: z.object({
          username: z.string().regex(/^[A-Za-z0-9_.-]{3,32}$/, '用户名需为 3-32 位字母、数字、下划线、点或连字符'),
          displayName: z.string().trim().min(1).max(60),
          email: z.string().email().max(120).optional(),
          password: z.string().min(8).max(200),
          roleId: z.string().uuid(),
        }),
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const body = request.body;
      const existing = await app.prisma.user.findUnique({ where: { username: body.username } });
      if (existing) throw conflict('用户名已存在');
      const role = await app.prisma.role.findUnique({ where: { id: body.roleId } });
      if (!role) throw validationError('角色不存在');
      const passwordHash = await bcrypt.hash(body.password, 10);
      const created = await app.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            username: body.username,
            displayName: body.displayName,
            email: body.email ?? null,
            passwordHash,
            authSource: 'LOCAL',
            status: 'ACTIVE',
            isActive: true,
            roleId: body.roleId,
          },
          include: userWithRoleInclude,
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'user.create',
            entityType: 'User',
            entityId: user.id,
            summary: `创建账号 ${user.username}（角色 ${role.name}）`,
            details: { roleId: role.id, roleCode: role.code },
          }),
        });
        return user;
      });
      reply.code(201);
      return { data: toUserListItemDTO(created) };
    },
  );

  app.post(
    API_ROUTES.users + '/:id/reset-password',
    {
      preHandler: [app.authenticate, app.requirePermission('user:manage')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '管理员重置账号密码（撤销该用户全部会话）',
        description:
          'user:manage 设置新密码（≥8）并撤销目标账号全部 auth_session（PASSWORD_RESET），写 user.reset_password 审计（不记录密码明文）。',
        params: idParamSchema,
        body: z.object({ newPassword: z.string().min(8).max(200) }),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const userId = request.params.id;
      if (userId === actor.id) throw forbidden('不得修改自己的附加角色');
      const target = await app.prisma.user.findUnique({ where: { id: userId } });
      if (!target) throw notFound('用户不存在');
      const passwordHash = await bcrypt.hash(request.body.newPassword, 10);
      const now = new Date();
      await app.prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: userId }, data: { passwordHash } });
        await tx.authSession.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: now, revokeReason: 'PASSWORD_RESET' },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'user.reset_password',
            entityType: 'User',
            entityId: userId,
            summary: `管理员重置账号 ${target.username} 密码并撤销全部会话`,
          }),
        });
      });
      return { data: { message: '密码已重置，请重新登录' } };
    },
  );

  app.post(
    '/users/:id/roles',
    {
      preHandler: [app.authenticate, app.requirePermission('user:manage')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '授予附加角色（GLOBAL user_role）并撤销会话',
        description:
          '向 user_role 增加 GLOBAL 附加角色（重复活跃授予 409；已撤销授予可重新激活）；不替换主 roleId。成功写 user.role.assign 审计并撤销目标全部 auth_session（ROLE_CHANGED）。',
        params: idParamSchema,
        body: z.object({ roleId: z.string().uuid() }),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const userId = request.params.id;
      const target = await app.prisma.user.findUnique({ where: { id: userId } });
      if (!target) throw notFound('用户不存在');
      const role = await app.prisma.role.findUnique({ where: { id: request.body.roleId } });
      if (!role) throw validationError('角色不存在');
      const existing = await app.prisma.userRole.findFirst({
        where: { userId, roleId: role.id, scopeType: 'GLOBAL', scopeId: null },
      });
      if (existing && existing.revokedAt === null) {
        throw conflict('该用户已拥有此附加角色');
      }
      const now = new Date();
      await app.prisma.$transaction(async (tx) => {
        if (existing) {
          await tx.userRole.update({
            where: { id: existing.id },
            data: { revokedAt: null, validFrom: now, validTo: null, grantedBy: actor.id },
          });
        } else {
          await tx.userRole.create({
            data: { userId, roleId: role.id, scopeType: 'GLOBAL', scopeId: null, grantedBy: actor.id },
          });
        }
        await tx.authSession.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: now, revokeReason: 'ROLE_CHANGED' },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'user.role.assign',
            entityType: 'User',
            entityId: userId,
            summary: `授予账号 ${target.username} 附加角色 ${role.name}`,
            details: { roleId: role.id, roleCode: role.code },
          }),
        });
      });
      return { data: { userId, roleId: role.id, roleCode: role.code, assigned: true } };
    },
  );

  app.delete(
    '/users/:id/roles/:roleId',
    {
      preHandler: [app.authenticate, app.requirePermission('user:manage')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '撤销附加角色（user_role）并撤销会话',
        description: '仅撤销 GLOBAL user_role 附加授予（不修改主 roleId）；无活跃授予 404；写 user.role.revoke 审计并撤销目标全部 auth_session（ROLE_CHANGED）。',
        params: z.object({ id: z.string().uuid(), roleId: z.string().uuid() }),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const { id: userId, roleId } = request.params;
      if (userId === actor.id) throw forbidden('不得修改自己的附加角色');
      const target = await app.prisma.user.findUnique({ where: { id: userId } });
      if (!target) throw notFound('用户不存在');
      const existing = await app.prisma.userRole.findFirst({
        where: { userId, roleId, scopeType: 'GLOBAL', scopeId: null, revokedAt: null },
      });
      if (!existing) throw notFound('该用户没有此附加角色');
      const role = await app.prisma.role.findUnique({ where: { id: roleId }, select: { name: true, code: true } });
      const now = new Date();
      await app.prisma.$transaction(async (tx) => {
        await tx.userRole.update({ where: { id: existing.id }, data: { revokedAt: now } });
        await tx.authSession.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: now, revokeReason: 'ROLE_CHANGED' },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'user.role.revoke',
            entityType: 'User',
            entityId: userId,
            summary: `撤销账号 ${target.username} 附加角色 ${role?.name ?? roleId}`,
            details: { roleId, roleCode: role?.code ?? null },
          }),
        });
      });
      return { data: { userId, roleId, revoked: true } };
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
      // 最后活动管理员保护：停用或降级 ADMIN 主角色前，必须至少还有另一名活动管理员
      const adminRole = await app.prisma.role.findUnique({ where: { code: 'ADMIN' }, select: { id: true } });
      if (adminRole && target.roleId === adminRole.id && target.isActive && target.status === 'ACTIVE') {
        const nextActive = body.isActive ?? target.isActive;
        const nextRoleId = body.roleId ?? target.roleId;
        if (!nextActive || nextRoleId !== adminRole.id) {
          const otherAdmins = await app.prisma.user.count({
            where: { id: { not: userId }, roleId: adminRole.id, isActive: true, status: 'ACTIVE' },
          });
          if (otherAdmins === 0) throw conflict('不能停用或降级最后一个活动管理员');
        }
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

  app.get(
    '/audit-logs/chain/verify',
    {
      preHandler: [app.authenticate, app.requirePermission('audit:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '审计哈希链完整性校验（只读）',
        description:
          '检查未链化 audit_log 数量、seq/prevHash/entryHash 连续性、audit_chain_head 的 lastSeq/lastHash；存在未链化行时 valid=false 并返回 UNHASHED_ROWS（需运行 backfill:audit-chain / Worker）。',
      },
    },
    async () => {
      const result = await verifyAuditChainInDb(app.prisma);
      return { data: result };
    },
  );
};
