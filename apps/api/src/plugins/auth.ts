/**
 * 认证装饰器：app.authenticate / app.requirePermission(permission)。
 * 在路由 preHandler 中使用：[app.authenticate, app.requirePermission('device:read')]。
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PermissionCode } from '@lab/shared';
import { authenticateRequest } from '../lib/auth';
import { forbidden } from '../lib/errors';
import type { AppInstance } from '../types/app';

export function registerAuth(app: AppInstance): void {
  app.decorateRequest('authUser', null);

  app.decorate(
    'authenticate',
    async function authenticate(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
      request.authUser = await authenticateRequest(app, request);
    },
  );

  app.decorate(
    'requirePermission',
    function requirePermission(permission: PermissionCode) {
      return async function checkPermission(
        request: FastifyRequest,
        _reply: FastifyReply,
      ): Promise<void> {
        if (!request.authUser) {
          request.authUser = await authenticateRequest(app, request);
        }
        if (!request.authUser.permissions.includes(permission)) {
          throw forbidden(`当前账号无权执行该操作（缺少权限：${permission}）`);
        }
      };
    },
  );
}
