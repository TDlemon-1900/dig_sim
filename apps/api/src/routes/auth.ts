/**
 * 认证：登录（httpOnly Cookie lab_session + 可选 Bearer）、登出、当前用户。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { API_ROUTES, loginSchema } from '@lab/shared';
import { env } from '../config/env';
import type { Prisma } from '../../generated/prisma/client';
import { buildAuditData } from '../lib/audit';
import { authToUserDTO, toUserDTO, userWithRoleInclude } from '../lib/dto';
import { requireActor } from '../lib/auth';
import { AppError } from '../lib/errors';
import { AUTH_SECURITY } from '../lib/openapi';
import { CSRF_COOKIE, REFRESH_COOKIE, SESSION_COOKIE, parseDurationSeconds } from '../lib/session';
import type { AppInstance } from '../types/app';

const INVALID_CREDENTIALS_MESSAGE = '用户名或密码错误';
const ROLE_DISABLED_MESSAGE = '账号角色已停用或不可用，请联系管理员';
const COOKIE_SECURE = env.COOKIE_SECURE;

interface AuthAuditInput {
  actorId?: string | null;
  actorName: string;
  actorRole: string;
  action: string;
  summary: string;
  outcome?: 'SUCCESS' | 'FAILURE';
  details?: Prisma.InputJsonValue;
  requestId: string;
  ip: string;
}

/** T2-36 起步：登录/登出/刷新等安全事件的审计（写失败只记录日志，不阻断登录流程） */
async function writeAuthAudit(
  app: AppInstance,
  input: AuthAuditInput,
): Promise<void> {
  try {
    await app.prisma.auditLog.create({
      data: {
        actorId: input.actorId ?? null,
        actorName: input.actorName,
        actorRole: input.actorRole,
        action: input.action,
        entityType: 'User',
        entityId: input.actorId ?? null,
        summary: input.summary,
        details: input.details,
        outcome: input.outcome ?? 'SUCCESS',
        authMethod: 'PASSWORD',
        requestId: input.requestId,
        ip: input.ip,
      },
    });
  } catch (err) {
    app.log.error({ err }, 'auth audit write failed');
  }
}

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
      const recordFailed = (reason: string, roleName: string) =>
        writeAuthAudit(app, {
          actorId: user?.id ?? null,
          actorName: user?.displayName ?? username,
          actorRole: roleName,
          action: 'auth.login.failed',
          outcome: 'FAILURE',
          summary: `用户 ${username} 登录失败：${reason}`,
          details: { username, reason },
          requestId: request.id,
          ip: request.ip,
        });
      if (!user || !user.passwordHash || !user.isActive || user.status !== 'ACTIVE') {
        await recordFailed('INVALID_CREDENTIALS', '未认证');
        throw invalid();
      }
      const passwordOk = await bcrypt.compare(password, user.passwordHash);
      if (!passwordOk) {
        await recordFailed('INVALID_CREDENTIALS', user.role.name);
        throw invalid();
      }
      // CR-14：登录路径同样校验角色状态（与请求路径一致；DB 权威，角色停用/禁用不可登录）
      if (user.role.status !== 'ACTIVE') {
        await recordFailed('ROLE_DISABLED', user.role.name);
        throw new AppError(401, 'UNAUTHORIZED', ROLE_DISABLED_MESSAGE);
      }

      const now = new Date();
      await app.prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: now },
      });

      const accessMaxAge = parseDurationSeconds(env.ACCESS_TOKEN_TTL, 15 * 60);
      const refreshMaxAge = parseDurationSeconds(env.REFRESH_TOKEN_TTL, 8 * 60 * 60);
      const idleMaxAge = parseDurationSeconds(env.SESSION_IDLE_TTL, 30 * 60);
      const sessionId = randomUUID();
      const refreshToken = randomBytes(32).toString('hex');
      await app.prisma.authSession.create({
        data: {
          id: sessionId,
          userId: user.id,
          familyId: sessionId,
          refreshTokenHash: createHash('sha256').update(refreshToken).digest('hex'),
          tokenVersion: 0,
          issuedAt: now,
          expiresAt: new Date(now.getTime() + refreshMaxAge * 1000),
          idleExpiresAt: new Date(now.getTime() + idleMaxAge * 1000),
          lastUsedAt: now,
          ip: request.ip,
        },
      });
      await writeAuthAudit(app, {
        actorId: user.id,
        actorName: user.displayName,
        actorRole: user.role.name,
        action: 'auth.login',
        outcome: 'SUCCESS',
        summary: `用户 ${user.username} 登录成功`,
        details: { username: user.username, sessionId },
        requestId: request.id,
        ip: request.ip,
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
        maxAge: accessMaxAge,
        secure: COOKIE_SECURE,
      });
      // T2-33：CSRF 双提交 Cookie（JS 可读，非 httpOnly）；Cookie 写请求须同时带 X-CSRF-Token
      const csrfToken = randomBytes(24).toString('hex');
      reply.setCookie(CSRF_COOKIE, csrfToken, {
        httpOnly: false,
        sameSite: 'lax',
        path: '/',
        maxAge: accessMaxAge,
        secure: COOKIE_SECURE,
      });
      reply.setCookie(REFRESH_COOKIE, refreshToken, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/api/v1/auth',
        maxAge: refreshMaxAge,
        secure: COOKIE_SECURE,
      });

      // 同时返回 token（与 Cookie 值相同），便于脚本/API 客户端直接使用 Authorization: Bearer；
      // Web 端仍只依赖 httpOnly Cookie，不把 token 写入前端存储。
      request.log.info({ userId: user.id, username: user.username }, '用户登录成功');
      return { data: { user: toUserDTO(user), token } };
    },
  );

  app.post(
    '/auth/refresh',
    {
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['认证'],
        summary: '刷新会话（refresh 轮换 + 重用检测）',
        description:
          '使用 httpOnly Cookie `lab_refresh` 轮换会话：旧 auth_session 标记 ROTATED，新会话沿用 familyId 并递增 tokenVersion，下发新 lab_session/lab_refresh/lab_csrf。已撤销的 refresh token 重放 → 撤销整个 family 并返回 401。',
        security: [],
      },
    },
    async (request, reply) => {
      const invalid = () => new AppError(401, 'UNAUTHORIZED', '会话已失效，请重新登录');
      const refreshToken = request.cookies?.[REFRESH_COOKIE];
      if (!refreshToken) throw invalid();
      const refreshHash = createHash('sha256').update(refreshToken).digest('hex');
      const session = await app.prisma.authSession.findUnique({ where: { refreshTokenHash: refreshHash } });
      if (!session) throw invalid();
      const now = new Date();
      if (session.revokedAt) {
        // 重用检测：已轮换/撤销的 refresh token 再次使用 → 吊销该 family 所有会话
        await app.prisma.authSession.updateMany({
          where: { familyId: session.familyId, revokedAt: null },
          data: { revokedAt: now, revokeReason: 'REFRESH_REUSE' },
        });
        throw invalid();
      }
      if (session.expiresAt.getTime() <= now.getTime()) throw invalid();
      const user = await app.prisma.user.findUnique({
        where: { id: session.userId },
        include: userWithRoleInclude,
      });
      if (!user || !user.isActive || user.status !== 'ACTIVE' || user.role.status !== 'ACTIVE') {
        await app.prisma.authSession.updateMany({
          where: { familyId: session.familyId, revokedAt: null },
          data: { revokedAt: now, revokeReason: 'USER_INACTIVE' },
        });
        throw invalid();
      }
      const accessMaxAge = parseDurationSeconds(env.ACCESS_TOKEN_TTL, 15 * 60);
      const refreshMaxAge = parseDurationSeconds(env.REFRESH_TOKEN_TTL, 8 * 60 * 60);
      const idleMaxAge = parseDurationSeconds(env.SESSION_IDLE_TTL, 30 * 60);
      const nextId = randomUUID();
      const nextRefresh = randomBytes(32).toString('hex');
      const nextVersion = session.tokenVersion + 1;
      const rotated = await app.prisma.$transaction(async (tx) => {
        const updated = await tx.authSession.updateMany({
          where: { id: session.id, revokedAt: null, refreshTokenHash: refreshHash },
          data: { revokedAt: now, revokeReason: 'ROTATED' },
        });
        if (updated.count === 0) return false;
        await tx.authSession.create({
          data: {
            id: nextId,
            userId: session.userId,
            familyId: session.familyId,
            refreshTokenHash: createHash('sha256').update(nextRefresh).digest('hex'),
            tokenVersion: nextVersion,
            issuedAt: now,
            expiresAt: new Date(now.getTime() + refreshMaxAge * 1000),
            idleExpiresAt: new Date(now.getTime() + idleMaxAge * 1000),
            lastUsedAt: now,
            rotatedFromId: session.id,
            ip: request.ip,
          },
        });
        return true;
      });
      if (!rotated) throw invalid();
      const token = app.jwt.sign({
        sub: user.id,
        username: user.username,
        role: user.role.code,
        sid: nextId,
        tv: nextVersion,
      });
      reply.setCookie(SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: accessMaxAge,
        secure: COOKIE_SECURE,
      });
      reply.setCookie(REFRESH_COOKIE, nextRefresh, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/api/v1/auth',
        maxAge: refreshMaxAge,
        secure: COOKIE_SECURE,
      });
      const csrfToken = randomBytes(24).toString('hex');
      reply.setCookie(CSRF_COOKIE, csrfToken, {
        httpOnly: false,
        sameSite: 'lax',
        path: '/',
        maxAge: accessMaxAge,
        secure: COOKIE_SECURE,
      });
      await writeAuthAudit(app, {
        actorId: user.id,
        actorName: user.displayName,
        actorRole: user.role.name,
        action: 'auth.refresh',
        outcome: 'SUCCESS',
        summary: `用户 ${user.username} 刷新会话`,
        details: { sessionId: nextId, rotatedFromId: session.id },
        requestId: request.id,
        ip: request.ip,
      });
      request.log.info({ userId: user.id, sessionId: nextId }, '会话刷新成功');
      return { data: { token } };
    },
  );

  app.post(
    '/auth/change-password',
    {
      preHandler: [app.authenticate],
      schema: {
        security: AUTH_SECURITY,
        tags: ['认证'],
        summary: '修改当前账号密码（撤销全部会话）',
        description:
          '校验当前密码后更新 passwordHash，并撤销该用户全部 auth_session（含当前会话），清空 lab_session/lab_refresh/lab_csrf Cookie；需重新登录。',
        body: z.object({
          currentPassword: z.string().min(1).max(200),
          newPassword: z.string().min(8).max(200),
        }),
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const body = request.body;
      const user = await app.prisma.user.findUnique({
        where: { id: actor.id },
        select: { id: true, passwordHash: true },
      });
      if (!user?.passwordHash) throw new AppError(400, 'BAD_REQUEST', '当前账号不支持密码修改');
      const ok = await bcrypt.compare(body.currentPassword, user.passwordHash);
      if (!ok) throw new AppError(400, 'BAD_REQUEST', '当前密码不正确');
      if (body.currentPassword === body.newPassword) {
        throw new AppError(400, 'BAD_REQUEST', '新密码不能与当前密码相同');
      }
      const passwordHash = await bcrypt.hash(body.newPassword, 10);
      const now = new Date();
      await app.prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: actor.id }, data: { passwordHash } });
        await tx.authSession.updateMany({
          where: { userId: actor.id, revokedAt: null },
          data: { revokedAt: now, revokeReason: 'PASSWORD_CHANGED' },
        });
        await tx.auditLog.create({
          data: buildAuditData(actor, {
            action: 'auth.password.change',
            entityType: 'User',
            entityId: actor.id,
            summary: `用户 ${actor.username} 修改密码并撤销全部会话`,
          }),
        });
      });
      reply.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: COOKIE_SECURE });
      reply.clearCookie(CSRF_COOKIE, { path: '/', httpOnly: false, sameSite: 'lax', secure: COOKIE_SECURE });
      reply.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth', httpOnly: true, sameSite: 'lax', secure: COOKIE_SECURE });
      request.log.info({ userId: actor.id }, '用户修改密码并撤销全部会话');
      return { data: { message: '密码已修改，请重新登录' } };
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
          const payload = await app.jwt.verify<{ sub?: string; sid?: string; username?: string; role?: string }>(rawToken);
          if (payload.sub && payload.sid) {
            const revoked = await app.prisma.authSession.updateMany({
              where: { id: payload.sid, userId: payload.sub, revokedAt: null },
              data: { revokedAt: new Date(), revokeReason: 'LOGOUT' },
            });
            if (revoked.count > 0) {
              await writeAuthAudit(app, {
                actorId: payload.sub,
                actorName: payload.username ?? payload.sub,
                actorRole: payload.role ?? 'UNKNOWN',
                action: 'auth.logout',
                outcome: 'SUCCESS',
                summary: `用户 ${payload.username ?? payload.sub} 退出登录`,
                details: { sessionId: payload.sid },
                requestId: request.id,
                ip: request.ip,
              });
            }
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
      reply.clearCookie(REFRESH_COOKIE, {
        path: '/api/v1/auth',
        httpOnly: true,
        sameSite: 'lax',
        secure: COOKIE_SECURE,
      });
      request.log.info({ requestId: request.id }, '用户退出登录');
      return { data: { message: '已退出登录' } };
    },
  );

  app.get(
    '/auth/sessions',
    {
      preHandler: [app.authenticate],
      schema: {
        security: AUTH_SECURITY,
        tags: ['认证'],
        summary: '当前账号的活动会话列表',
        description: '列出当前用户未撤销且未到期的 auth_session（不返回 refreshTokenHash）；current 标识当前请求所用会话。',
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const currentSid = (request.user as { sid?: string } | undefined)?.sid;
      const sessions = await app.prisma.authSession.findMany({
        where: { userId: actor.id, revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          familyId: true,
          issuedAt: true,
          expiresAt: true,
          idleExpiresAt: true,
          lastUsedAt: true,
          ip: true,
          rotatedFromId: true,
        },
      });
      return {
        data: sessions.map((session) => ({ ...session, current: session.id === currentSid })),
      };
    },
  );

  app.delete(
    '/auth/sessions/:id',
    {
      preHandler: [app.authenticate],
      schema: {
        security: AUTH_SECURITY,
        tags: ['认证'],
        summary: '撤销当前账号的指定会话',
        description: '仅可撤销自己的会话；撤销后该会话 access/refresh 立即失效；若撤销当前会话则同时清 Cookie。',
        params: z.object({ id: z.string().uuid() }),
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const currentSid = (request.user as { sid?: string } | undefined)?.sid;
      const session = await app.prisma.authSession.findFirst({
        where: { id: request.params.id, userId: actor.id },
      });
      if (!session) throw new AppError(404, 'NOT_FOUND', '会话不存在');
      const revoked = await app.prisma.authSession.updateMany({
        where: { id: session.id, userId: actor.id, revokedAt: null },
        data: { revokedAt: new Date(), revokeReason: 'USER_REVOKED' },
      });
      const isCurrent = session.id === currentSid;
      if (isCurrent) {
        reply.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: COOKIE_SECURE });
        reply.clearCookie(CSRF_COOKIE, { path: '/', httpOnly: false, sameSite: 'lax', secure: COOKIE_SECURE });
        reply.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth', httpOnly: true, sameSite: 'lax', secure: COOKIE_SECURE });
      }
      if (revoked.count > 0) {
        await writeAuthAudit(app, {
          actorId: actor.id,
          actorName: actor.displayName,
          actorRole: actor.roleCode,
          action: 'auth.session.revoke',
          outcome: 'SUCCESS',
          summary: `用户 ${actor.username} 撤销会话 ${session.id}`,
          details: { sessionId: session.id, current: isCurrent },
          requestId: request.id,
          ip: request.ip,
        });
      }
      return { data: { revoked: revoked.count > 0, current: isCurrent } };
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
