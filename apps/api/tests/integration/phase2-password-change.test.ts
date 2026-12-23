/**
 * T2-33：修改密码后更新 passwordHash 并撤销该用户全部 auth_session（多会话）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';

const dbReady = await (async () => {
  try {
    const prisma = createPrismaClient();
    await prisma.$queryRaw`SELECT 1`;
    const count = await prisma.user.count();
    await prisma.$disconnect();
    return count > 0;
  } catch {
    return false;
  }
})();
const describeIfDb = dbReady ? describe : describe.skip;
const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

describeIfDb('T2-33 改密撤销全部会话', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let userId = '';
  const username = `p2_pw_${suffix}`;
  const oldPassword = 'Operator@12345';
  const newPassword = 'NewPass@12345';

  async function login(password: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
  }

  async function me(token: string): Promise<number> {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    return res.statusCode;
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    const operator = await raw.user.findUniqueOrThrow({ where: { username: 'operator' } });
    userId = (
      await raw.user.create({
        data: {
          username,
          displayName: '自动化测试-改密用户',
          email: `${username}@lab-twin.local`,
          passwordHash: operator.passwordHash,
          authSource: 'LOCAL',
          status: 'ACTIVE',
          isActive: true,
          roleId: operator.roleId,
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (raw) {
      await raw.auditLog.deleteMany({ where: { actorId: userId } });
      await raw.authSession.deleteMany({ where: { userId } });
      await raw.user.deleteMany({ where: { id: userId } });
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('两个会话均被撤销；旧密码失效；新密码可登录；错当前密码/相同新密码 400 且不撤销', async () => {
    const token1 = await login(oldPassword);
    const token2 = await login(oldPassword);
    expect(await me(token1)).toBe(200);
    expect(await me(token2)).toBe(200);

    const wrongCurrent = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: { authorization: `Bearer ${token1}` },
      payload: { currentPassword: 'wrong-password', newPassword },
    });
    expect(wrongCurrent.statusCode).toBe(400);
    expect(await me(token1)).toBe(200);

    const same = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: { authorization: `Bearer ${token1}` },
      payload: { currentPassword: oldPassword, newPassword: oldPassword },
    });
    expect(same.statusCode).toBe(400);
    expect(await me(token1)).toBe(200);

    const changed = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: { authorization: `Bearer ${token1}` },
      payload: { currentPassword: oldPassword, newPassword },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(
      await raw.auditLog.findFirst({ where: { actorId: userId, action: 'auth.password.change' } }),
    ).toBeTruthy();
    expect(await me(token1)).toBe(401);
    expect(await me(token2)).toBe(401);
    expect(await raw.authSession.count({ where: { userId, revokedAt: null } })).toBe(0);
    const sessions = await raw.authSession.findMany({ where: { userId }, select: { revokeReason: true } });
    expect(sessions.every((session) => session.revokeReason === 'PASSWORD_CHANGED')).toBe(true);

    const oldLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password: oldPassword },
    });
    expect(oldLogin.statusCode).toBe(401);
    const newToken = await login(newPassword);
    expect(await me(newToken)).toBe(200);
  });
});
