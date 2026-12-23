/**
 * 认证辅助：JWT 校验（Cookie 或 Authorization: Bearer）→ 加载用户当前角色权限。
 * RBAC 以后端 DB 为准（CR-06/CR-14）：权限仅来自 DB role_permission（为空即无权限，fail-closed，不回退 shared 默认矩阵）；
 * 用户/角色非 ACTIVE 一律 401。
 */
import type { FastifyRequest } from 'fastify';
import type { PermissionCode, RoleCode } from '@lab/shared';
import { forbidden, unauthorized } from './errors';
import {
  labAreaIdsOfUser,
  permissionsOfUser,
  projectIdsOfUser,
  toAuthContext,
  userWithRoleInclude,
} from './dto';
import { buildDataScope, isTicketGrantablePermission, mergePermissions } from './data-scope';
import { env } from '../config/env';
import { parseDurationSeconds } from './session';
import type { AuthContext } from '../types/auth';
import type { AppInstance } from '../types/app';

/** 校验登录态并返回当前用户上下文；失败抛 401 */
export async function authenticateRequest(
  app: AppInstance,
  request: FastifyRequest,
): Promise<AuthContext> {
  let payload: { sub?: string; sid?: string; tv?: number } | undefined;
  try {
    payload = await request.jwtVerify<{ sub?: string; sid?: string; tv?: number }>();
  } catch {
    throw unauthorized();
  }
  if (!payload || typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw unauthorized();
  }
  if (typeof payload.sid !== 'string' || payload.sid.length === 0 || typeof payload.tv !== 'number') {
    throw unauthorized('会话无效，请重新登录');
  }
  // T2-33：会话以 auth_session 为准；撤销/过期/tokenVersion 不一致/用户不符 → 401
  const session = await app.prisma.authSession.findUnique({
    where: { id: payload.sid },
    select: {
      userId: true,
      revokedAt: true,
      expiresAt: true,
      idleExpiresAt: true,
      tokenVersion: true,
    },
  });
  if (
    !session ||
    session.userId !== payload.sub ||
    session.revokedAt !== null ||
    session.expiresAt.getTime() <= Date.now() ||
    session.tokenVersion !== payload.tv
  ) {
    throw unauthorized('会话已失效，请重新登录');
  }
  // T2-33：空闲超时（滑动窗口）；过期即 401，剩余不足一半窗口时滑动续期
  const idleTtlMs = parseDurationSeconds(env.SESSION_IDLE_TTL, 30 * 60) * 1000;
  if (session.idleExpiresAt && session.idleExpiresAt.getTime() <= Date.now()) {
    throw unauthorized('会话空闲超时，请重新登录');
  }
  if (session.idleExpiresAt && session.idleExpiresAt.getTime() - Date.now() < idleTtlMs / 2) {
    const renewed = new Date(Date.now() + idleTtlMs);
    await app.prisma.authSession.updateMany({
      where: { id: payload.sid, revokedAt: null },
      data: { idleExpiresAt: renewed, lastUsedAt: new Date() },
    });
  }

  const user = await app.prisma.user.findUnique({
    where: { id: payload.sub },
    include: userWithRoleInclude,
  });
  if (!user || !user.isActive || user.status !== 'ACTIVE') {
    throw unauthorized('账号不存在或已被禁用，请重新登录');
  }
  // CR-14：角色停用/禁用同样拒绝认证（DB 权威，角色状态参与鉴权）
  if (user.role.status !== 'ACTIVE') {
    throw unauthorized('账号角色已停用或不可用，请联系管理员');
  }
  const now = new Date();

  // Phase 2 T2-30：有效角色（user_role，多角色/作用域/有效期）+ 活动工单白名单权限求并集；
  // 主角色 app_user.roleId 保留兼容，始终参与有效角色计算（DB 权威、默认拒绝）。
  const roleCodes: RoleCode[] = [user.role.code as RoleCode];
  const extraPermissionCodes: string[] = [];
  for (const assignment of user.userRoles ?? []) {
    if (assignment.revokedAt) continue;
    if (assignment.validFrom.getTime() > now.getTime()) continue;
    if (assignment.validTo && assignment.validTo.getTime() < now.getTime()) continue;
    if (assignment.role.status !== 'ACTIVE') continue;
    roleCodes.push(assignment.role.code as RoleCode);
    for (const rp of assignment.role.rolePermissions) extraPermissionCodes.push(rp.permission.code);
  }

  // 活动工单：仅在审批通过/生效、未过期时合并白名单权限；管理权限永不由工单授予。
  const tickets = await app.prisma.accessTicket.findMany({
    where: {
      requesterId: user.id,
      status: { in: ['APPROVED', 'ACTIVE'] },
      expiresAt: { gt: now },
      OR: [{ startsAt: null }, { startsAt: { lte: now } }],
    },
    include: { grants: true },
  });
  const ticketPermissionCodes: string[] = [];
  const ticketProjectIds: string[] = [];
  const ticketLabAreaIds: string[] = [];
  for (const ticket of tickets) {
    for (const grant of ticket.grants) {
      if (!isTicketGrantablePermission(grant.permissionCode)) continue;
      ticketPermissionCodes.push(grant.permissionCode);
      if (grant.labAreaId) ticketLabAreaIds.push(grant.labAreaId);
      else ticketProjectIds.push(grant.projectId);
    }
  }

  const permissions = mergePermissions(
    permissionsOfUser(user),
    extraPermissionCodes,
    ticketPermissionCodes,
  );
  const projectIds = projectIdsOfUser(user, now);
  const labAreaIds = labAreaIdsOfUser(user, now);
  const dataScope = buildDataScope({
    roleCodes,
    projectIds,
    labAreaIds,
    ticketProjectIds,
    ticketLabAreaIds,
  });
  return toAuthContext(user, { permissions, projectIds, labAreaIds, dataScope });
}

/** 在已认证路由的 handler 中取当前用户；未认证（理论上不会发生）抛 401 */
export function requireActor(request: FastifyRequest): AuthContext {
  if (!request.authUser) {
    throw unauthorized();
  }
  return request.authUser;
}

/** 校验权限，不足抛 403 FORBIDDEN */
export function assertPermission(
  actor: AuthContext,
  permission: PermissionCode,
  message?: string,
): void {
  if (!actor.permissions.includes(permission)) {
    throw forbidden(message ?? `当前账号无权执行该操作（缺少权限：${permission}）`);
  }
}
