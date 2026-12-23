/**
 * 认证：登录（httpOnly Cookie lab_session + 可选 Bearer）、登出、当前用户。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { API_ROUTES, loginSchema } from '@lab/shared';
import { env } from '../config/env';
import { authToUserDTO, toUserDTO, userWithRoleInclude } from '../lib/dto';
import { requireActor } from '../lib/auth';
import { AppError } from '../lib/errors';
import { AUTH_SECURITY } from '../lib/openapi';
import { CSRF_COOKIE, SESSION_COOKIE, parseDurationSeconds } from '../lib/session';

const INVALID_CREDENTIALS_MESSAGE = '用户名或密码错误';
const ROLE_DISABLED_MESSAGE = '账号角色已停用或不可用，请联系管理员';
const COOKIE_SECURE = env.COOKIE_SECURE;

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    API_ROUTES.login,
    {
      config: {
        // 登录接口更严格的限流（全局 300/min；登录 20/min）
        rateLimit: { max: 20, timeWindow: '1 minute' },
      },
      schema: {
        tags: ['认证'],
        summary: '用户登录',
        description:
          '使用用户名 + 密码登录。成功后写入 httpOnly Cookie `lab_session`（SameSite=Lax、Path=/、Max-Age 与 JWT 有效期一致、secure 由 COOKIE_SECURE 控制），返回 `{ data: { user, token } }`（user 含角色与权限；token 与 Cookie 值相同，供脚本/API 客户端以 `Authorization: Bearer <token>` 调用；Web 端不存储 token）。登录失败统一返回 401（不区分用户不存在/密码错误；用户停用/角色非 ACTIVE 同样 401，角色停用文案为「账号角色已停用或不可用，请联系管理员」）。登录接口限流 20 次/分钟。',
        security: [],
        body: loginSchema,
      },
    },
    async (request, reply) => {
      const { username, password } = request.body;

      const user = await app.prisma.user.findUnique({
        where: { username },
        include: userWithRoleInclude,
      });

      const invalid = () => new AppError(401, 'UNAUTHORIZED', INVALID_CREDENTIALS_MESSAGE);
      if (!user || !user.passwordHash || !user.isActive || user.status !== 'ACTIVE') {
        throw invalid();
      }
      const passwordOk = await bcrypt.compare(password, user.passwordHash);
      if (!passwordOk) {
        throw invalid();
      }
      // CR-14：登录路径同样校验角色状态（与请求路径一致；DB 权威，角色停用/禁用不可登录）
      if (user.role.status !== 'ACTIVE') {
        throw new AppError(401, 'UNAUTHORIZED', ROLE_DISABLED_MESSAGE);
      }

      const now = new Date();
      await app.prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: now },
      });

      const maxAge = parseDurationSeconds(env.JWT_EXPIRES_IN);
      const sessionId = randomUUID();
      await app.prisma.authSession.create({
        data: {
          id: sessionId,
          userId: user.id,
          familyId: sessionId,
          refreshTokenHash: createHash('sha256').update(randomBytes(32)).digest('hex'),
          tokenVersion: 0,
          issuedAt: now,
          expiresAt: new Date(now.getTime() + maxAge * 1000),
          lastUsedAt: now,
          ip: request.ip,
        },
      });
      const token = app.jwt.sign({
        sub: user.id,
        username: user.username,
        role: user.role.code,
        sid: sessionId,
        tv: 0,
      });
      reply.setCookie(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge,
        secure: COOKIE_SECURE,
      });
      // T2-33：CSRF 双提交 Cookie（JS 可读，非 httpOnly）；Cookie 写请求须同时带 X-CSRF-Token
      const csrfToken = randomBytes(24).toString('hex');
      reply.setCookie(CSRF_COOKIE, csrfToken, {
        httpOnly: false,
        sameSite: 'lax',
        path: '/',
        maxAge,
        secure: COOKIE_SECURE,
      });

      // 同时返回 token（与 Cookie 值相同），便于脚本/API 客户端直接使用 Authorization: Bearer；
      // Web 端仍只依赖 httpOnly Cookie，不把 token 写入前端存储。
      request.log.info({ userId: user.id, username: user.username }, '用户登录成功');
      return { data: { user: toUserDTO(user), token } };
    },
  );

  app.post(
    API_ROUTES.logout,
    {
      schema: {
        tags: ['认证'],
        summary: '退出登录',
        description: '清除会话 Cookie `lab_session`。未登录时调用也返回成功（幂等）。',
        security: [],
      },
    },
    async (request, reply) => {
      // T2-33：登出撤销当前 auth_session（Bearer 或 Cookie 均可）；无/无效令牌仍幂等成功
      const authorization = request.headers.authorization;
      const bearer = typeof authorization === 'string' && authorization.startsWith('Bearer ')
        ? authorization.slice(7)
        : undefined;
      const rawToken = request.cookies?.[SESSION_COOKIE] ?? bearer;
      if (rawToken) {
        try {
          const payload = await app.jwt.verify<{ sub?: string; sid?: string }>(rawToken);
          if (payload.sub && payload.sid) {
            await app.prisma.authSession.updateMany({
              where: { id: payload.sid, userId: payload.sub, revokedAt: null },
              data: { revokedAt: new Date(), revokeReason: 'LOGOUT' },
            });
          }
        } catch {
          // 无效令牌不阻断登出清理
        }
      }
      reply.clearCookie(SESSION_COOKIE, {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: COOKIE_SECURE,
      });
      reply.clearCookie(CSRF_COOKIE, {
        path: '/',
        httpOnly: false,
        sameSite: 'lax',
        secure: COOKIE_SECURE,
      });
      request.log.info({ requestId: request.id }, '用户退出登录');
      return { data: { message: '已退出登录' } };
    },
  );

  app.get(
    API_ROUTES.me,
    {
      preHandler: [app.authenticate],
      schema: {
        security: AUTH_SECURITY,
        tags: ['认证'],
        summary: '当前登录用户',
        description: '返回当前登录用户信息与权限列表（由 DB 角色权限计算）。未登录/会话失效返回 401。',
      },
    },
    async (request) => {
      const actor = requireActor(request);
      return { data: { user: authToUserDTO(actor) } };
    },
  );
};
