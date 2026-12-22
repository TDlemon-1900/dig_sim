import type { FastifyReply, FastifyRequest } from 'fastify';
import type { PermissionCode } from '@lab/shared';
import type { PrismaClient } from '../../generated/prisma/client';
import type { AuthContext } from './auth';

declare module 'fastify' {
  interface FastifyRequest {
    authUser: AuthContext | null;
  }

  interface FastifyInstance {
    prisma: PrismaClient;
    /** 校验登录态（Cookie lab_session 或 Authorization: Bearer），并加载当前角色权限 */
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** 在 authenticate 基础上校验指定权限（DB 角色权限，缺失时回退 shared ROLE_PERMISSIONS） */
    requirePermission: (
      permission: PermissionCode,
    ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}
