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
import { getWorkerStatus } from '../services/worker-status';

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return `"${text.replace(/"/g, '""')}"`;
}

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

  app.get(
    '/projects/:id/members',
    {
      preHandler: [app.authenticate, app.requirePermission('user:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '项目成员列表（含实验区范围）',
        description: '只读返回 project_member（含 user 简要信息、labAreaIds、有效期、状态）。',
        params: idParamSchema,
      },
    },
    async (request) => {
      const project = await app.prisma.project.findUnique({ where: { id: request.params.id }, select: { id: true } });
      if (!project) throw notFound('项目不存在');
      const members = await app.prisma.projectMember.findMany({
        where: { projectId: project.id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: { user: { select: { username: true, displayName: true } } },
      });
      return { data: members };
    },
  );

  app.get(
    '/projects',
    {
      preHandler: [app.authenticate, app.requirePermission('user:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '项目列表（含实验区）',
        description: '只读返回未删除项目及所属实验区（id/code/name/status），供管理员选择项目/实验区。',
      },
    },
    async () => {
      const projects = await app.prisma.project.findMany({
        where: { deletedAt: null },
        orderBy: [{ code: 'asc' }],
        select: {
          id: true,
          code: true,
          name: true,
          description: true,
          status: true,
          labAreas: { where: { deletedAt: null }, select: { id: true, code: true, name: true, status: true }, orderBy: { code: 'asc' } },
        },
      });
      return { data: projects };
    },
  );

  app.post(
    '/projects',
    {
      preHandler: [app.authenticate, app.requirePermission('user:manage')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '创建项目（最小实现）',
        description: 'user:manage 创建 code 唯一项目（code/name/description?），初始 status=ACTIVE；写 project.create 审计。',
        body: z.object({
          code: z.string().regex(/^[A-Z][A-Z0-9_-]{1,19}$/, '项目编码需以大写字母开头，2-20 位'),
          name: z.string().trim().min(1).max(80),
          description: z.string().trim().max(500).optional(),
        }),
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const body = request.body;
      const exists = await app.prisma.project.findUnique({ where: { code: body.code }, select: { id: true } });
      if (exists) throw conflict('项目编码已存在');
      const created = await app.prisma.$transaction(async (tx) => {
        const project = await tx.project.create({
          data: {
            code: body.code,
            name: body.name,
            description: body.description ?? null,
            status: 'ACTIVE',
            createdBy: actor.id,
          },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'project.create',
            entityType: 'Project',
            entityId: project.id,
            summary: `创建项目 ${project.code}「${project.name}」`,
          }),
        });
        return project;
      });
      reply.code(201);
      return { data: created };
    },
  );

  app.get(
    '/lab-areas',
    {
      preHandler: [app.authenticate, app.requirePermission('user:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '实验区列表（含项目码）',
        description: '只读返回未删除实验区（id/code/name/status/projectId/projectCode）。',
      },
    },
    async () => {
      const areas = await app.prisma.labArea.findMany({
        where: { deletedAt: null },
        orderBy: [{ code: 'asc' }],
        select: {
          id: true,
          code: true,
          name: true,
          status: true,
          projectId: true,
          project: { select: { code: true, name: true } },
        },
      });
      return { data: areas };
    },
  );

  app.post(
    '/projects/:id/lab-areas',
    {
      preHandler: [app.authenticate, app.requirePermission('user:manage')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '在项目下创建实验区',
        description: 'user:manage 在指定项目下创建未删除实验区（唯一 code、name、description?，初始 ACTIVE）；写 lab_area.create 审计。',
        params: idParamSchema,
        body: z.object({
          code: z.string().regex(/^[A-Z][A-Z0-9_-]{1,19}$/, '实验区编码需以大写字母开头，2-20 位'),
          name: z.string().trim().min(1).max(80),
          description: z.string().trim().max(500).optional(),
        }),
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const projectId = request.params.id;
      const body = request.body;
      const project = await app.prisma.project.findUnique({ where: { id: projectId }, select: { id: true, name: true } });
      if (!project) throw notFound('项目不存在');
      const exists = await app.prisma.labArea.findUnique({ where: { code: body.code }, select: { id: true } });
      if (exists) throw conflict('实验区编码已存在');
      const created = await app.prisma.$transaction(async (tx) => {
        const area = await tx.labArea.create({
          data: {
            projectId,
            code: body.code,
            name: body.name,
            description: body.description ?? null,
            status: 'ACTIVE',
            createdBy: actor.id,
          },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'lab_area.create',
            entityType: 'LabArea',
            entityId: area.id,
            summary: `创建实验区 ${area.code}「${area.name}」`,
            details: { projectId, projectName: project.name },
          }),
        });
        return area;
      });
      reply.code(201);
      return { data: created };
    },
  );

  app.patch(
    '/lab-areas/:id',
    {
      preHandler: [app.authenticate, app.requirePermission('user:manage')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '更新实验区基本信息',
        description: 'user:manage 更新 name/description（不修改 code/projectId）；写 lab_area.update 审计并递增 version。',
        params: idParamSchema,
        body: z.object({
          name: z.string().trim().min(1).max(80).optional(),
          description: z.string().trim().max(500).nullable().optional(),
        }),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const body = request.body;
      if (body.name === undefined && body.description === undefined) {
        throw validationError('至少提供一个可修改字段');
      }
      const target = await app.prisma.labArea.findUnique({ where: { id: request.params.id } });
      if (!target || target.deletedAt) throw notFound('实验区不存在');
      const updated = await app.prisma.$transaction(async (tx) => {
        const area = await tx.labArea.update({
          where: { id: target.id },
          data: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.description !== undefined ? { description: body.description } : {}),
            updatedBy: actor.id,
            version: { increment: 1 },
          },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'lab_area.update',
            entityType: 'LabArea',
            entityId: area.id,
            summary: `更新实验区 ${area.code}「${area.name}」`,
            details: { name: body.name ?? null, description: body.description ?? null },
          }),
        });
        return area;
      });
      return { data: updated };
    },
  );

  app.get(
    '/projects/:id',
    {
      preHandler: [app.authenticate, app.requirePermission('user:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '项目详情（含实验区）',
        description: '只读返回项目基本信息与未删除实验区；不存在 404。',
        params: idParamSchema,
      },
    },
    async (request) => {
      const project = await app.prisma.project.findUnique({
        where: { id: request.params.id },
        include: {
          labAreas: {
            where: { deletedAt: null },
            select: { id: true, code: true, name: true, status: true },
            orderBy: { code: 'asc' },
          },
        },
      });
      if (!project || project.deletedAt) throw notFound('项目不存在');
      return { data: project };
    },
  );

  app.patch(
    '/projects/:id',
    {
      preHandler: [app.authenticate, app.requirePermission('user:manage')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '更新项目基本信息/状态',
        description: 'user:manage 更新 name/description/status（ACTIVE/ARCHIVED）；编码不变；写 project.update 审计并递增 version。',
        params: idParamSchema,
        body: z.object({
          name: z.string().trim().min(1).max(80).optional(),
          description: z.string().trim().max(500).nullable().optional(),
          status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
        }),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const projectId = request.params.id;
      const body = request.body;
      if (body.name === undefined && body.description === undefined && body.status === undefined) {
        throw validationError('至少提供一个可修改字段');
      }
      const target = await app.prisma.project.findUnique({ where: { id: projectId } });
      if (!target || target.deletedAt) throw notFound('项目不存在');
      const updated = await app.prisma.$transaction(async (tx) => {
        const project = await tx.project.update({
          where: { id: projectId },
          data: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.description !== undefined ? { description: body.description } : {}),
            ...(body.status !== undefined ? { status: body.status } : {}),
            updatedBy: actor.id,
            version: { increment: 1 },
          },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'project.update',
            entityType: 'Project',
            entityId: project.id,
            summary: `更新项目 ${project.code}「${project.name}」`,
            details: {
              name: body.name ?? null,
              description: body.description ?? null,
              status: body.status ?? null,
            },
          }),
        });
        return project;
      });
      return { data: updated };
    },
  );

  app.post(
    '/projects/:id/members',
    {
      preHandler: [app.authenticate, app.requirePermission('user:manage')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '授予/更新项目成员范围',
        description:
          '按 (projectId,userId) upsert ProjectMember：roleId/labAreaIds（必须属于该项目）/validFrom/validTo；status=ACTIVE；写 project.member.upsert 审计。生效 membership 在下一次请求的 data_scope 计算中即时生效。',
        params: idParamSchema,
        body: z.object({
          userId: z.string().uuid(),
          roleId: z.string().uuid().nullable().optional(),
          labAreaIds: z.array(z.string().uuid()).max(100).optional(),
          validFrom: z.string().datetime({ offset: true }).nullable().optional(),
          validTo: z.string().datetime({ offset: true }).nullable().optional(),
        }),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const projectId = request.params.id;
      const body = request.body;
      const project = await app.prisma.project.findUnique({ where: { id: projectId }, select: { id: true, name: true } });
      if (!project) throw notFound('项目不存在');
      const target = await app.prisma.user.findUnique({ where: { id: body.userId }, select: { id: true, username: true } });
      if (!target) throw validationError('用户不存在');
      if (body.roleId) {
        const role = await app.prisma.role.findUnique({ where: { id: body.roleId }, select: { id: true } });
        if (!role) throw validationError('角色不存在');
      }
      if (body.labAreaIds && body.labAreaIds.length > 0) {
        const count = await app.prisma.labArea.count({
          where: { id: { in: body.labAreaIds }, projectId, deletedAt: null },
        });
        if (count !== new Set(body.labAreaIds).size) throw validationError('实验区不属于该项目或不存在');
      }
      const validFrom = body.validFrom ? new Date(body.validFrom) : null;
      const validTo = body.validTo ? new Date(body.validTo) : null;
      if (validFrom && validTo && validTo.getTime() < validFrom.getTime()) {
        throw validationError('validTo 不能早于 validFrom');
      }
      const member = await app.prisma.$transaction(async (tx) => {
        const saved = await tx.projectMember.upsert({
          where: { projectId_userId: { projectId, userId: body.userId } },
          update: {
            roleId: body.roleId ?? null,
            labAreaIds: body.labAreaIds ?? undefined,
            validFrom,
            validTo,
            status: 'ACTIVE',
          },
          create: {
            projectId,
            userId: body.userId,
            roleId: body.roleId ?? null,
            labAreaIds: body.labAreaIds ?? [],
            validFrom,
            validTo,
            status: 'ACTIVE',
          },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'project.member.upsert',
            entityType: 'ProjectMember',
            entityId: saved.id,
            summary: `设置项目 ${project.name} 成员 ${target.username} 的范围`,
            details: {
              projectId,
              userId: body.userId,
              labAreaIds: body.labAreaIds ?? [],
              validFrom: body.validFrom ?? null,
              validTo: body.validTo ?? null,
            },
          }),
        });
        return saved;
      });
      return { data: member };
    },
  );

  app.delete(
    '/projects/:id/members/:userId',
    {
      preHandler: [app.authenticate, app.requirePermission('user:manage')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '移除项目成员（status=REMOVED）',
        description: '将 ProjectMember.status 置 REMOVED（保留记录与审计）；下一次请求 data_scope 立即排除。',
        params: z.object({ id: z.string().uuid(), userId: z.string().uuid() }),
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const { id: projectId, userId } = request.params;
      const member = await app.prisma.projectMember.findUnique({
        where: { projectId_userId: { projectId, userId } },
      });
      if (!member) throw notFound('项目成员不存在');
      const target = await app.prisma.user.findUnique({ where: { id: userId }, select: { username: true } });
      const now = new Date();
      await app.prisma.$transaction(async (tx) => {
        await tx.projectMember.update({
          where: { id: member.id },
          data: { status: 'REMOVED', validTo: now },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'project.member.remove',
            entityType: 'ProjectMember',
            entityId: member.id,
            summary: `移除项目 ${projectId} 成员 ${target?.username ?? userId}`,
            details: { projectId, userId },
          }),
        });
      });
      return { data: { removed: true } };
    },
  );

  app.get(
    '/audit-logs/export',
    {
      preHandler: [app.authenticate, app.requirePermission('audit:export')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: '导出审计日志 CSV（留痕审计）',
        description:
          'audit:export 权限导出最多 5000 条审计日志为 CSV（可按 entityType/entityId/search 过滤）；导出动作本身写 audit.export 审计。',
        querystring: z.object({
          entityType: z.string().trim().max(40).optional(),
          entityId: z.string().trim().max(60).optional(),
          search: z.string().trim().max(80).optional(),
          limit: z.coerce.number().int().min(1).max(5000).default(5000),
        }),
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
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
      const rows = await app.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: query.limit,
      });
      const lines = [
        ['id', 'seq', 'createdAt', 'actorName', 'actorRole', 'action', 'entityType', 'entityId', 'summary', 'outcome', 'details']
          .map(csvCell)
          .join(','),
        ...rows.map((row) =>
          [
            row.id,
            row.seq,
            row.createdAt.toISOString(),
            row.actorName,
            row.actorRole,
            row.action,
            row.entityType,
            row.entityId,
            row.summary,
            row.outcome,
            row.details,
          ]
            .map(csvCell)
            .join(','),
        ),
      ];
      await app.prisma.auditLog.create({
        data: buildAuditData(actor, {
          action: 'audit.export',
          entityType: 'AuditLog',
          entityId: null,
          summary: `导出审计日志 ${rows.length} 条`,
          details: {
            entityType: query.entityType ?? null,
            entityId: query.entityId ?? null,
            search: query.search ?? null,
            count: rows.length,
          },
        }),
      });
      reply
        .type('text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="audit-logs-${new Date().toISOString().slice(0, 10)}.csv"`);
      return reply.send(lines.join('\n'));
    },
  );

  app.get(
    '/ops/worker-status',
    {
      preHandler: [app.authenticate, app.requirePermission('ops:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['运营'],
        summary: 'Worker / 调度积压状态（只读）',
        description:
          '返回 Outbox 各状态计数、最早 PENDING 年龄、最近发布时间；审计链头 lastSeq/更新时间/未链化行数；队列/申请/幂等记录状态计数与活跃会话数。只读，不创建 heartbeat 表。',
      },
    },
    async () => {
      const data = await getWorkerStatus(app.prisma);
      return { data };
    },
  );
};
