/**
 * 认证辅助：JWT 校验（Cookie 或 Authorization: Bearer）→ 加载用户当前角色权限。
 * RBAC 以后端 DB 为准：角色权限优先 DB，缺失时回退 shared ROLE_PERMISSIONS。
 */
import type { FastifyRequest } from 'fastify';
import type { PermissionCode } from '@lab/shared';
import { forbidden, unauthorized } from './errors';
import { toAuthContext, userWithRoleInclude } from './dto';
import type { AuthContext } from '../types/auth';
import type { AppInstance } from '../types/app';

/** 校验登录态并返回当前用户上下文；失败抛 401 */
export async function authenticateRequest(
  app: AppInstance,
  request: FastifyRequest,
): Promise<AuthContext> {
  let payload: { sub?: string } | undefined;
  try {
    payload = await request.jwtVerify<{ sub?: string }>();
  } catch {
    throw unauthorized();
  }
  if (!payload || typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw unauthorized();
  }

  const user = await app.prisma.user.findUnique({
    where: { id: payload.sub },
    include: userWithRoleInclude,
  });
  if (!user || !user.isActive || user.status !== 'ACTIVE') {
    throw unauthorized('账号不存在或已被禁用，请重新登录');
  }
  return toAuthContext(user);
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
