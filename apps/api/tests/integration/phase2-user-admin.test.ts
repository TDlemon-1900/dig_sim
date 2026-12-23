/**
 * T2-33/T2-29 起步：管理员创建账号、重置密码并撤销目标全部会话。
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
const username = `p2_cr_${suffix}`;
const originalPassword = 'Create@12345';
const resetPassword = 'Reset@12345';

describeIfDb('T2-29 用户管理最小实现：创建账号 / 重置密码撤销会话', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let adminToken = '';
  let operatorRoleId = '';
  let userId = '';

  async function login(name: string, pass: string): Promise<{ status: number; token: string }> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: name, password: pass },
    });
    const token = (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
    return { status: res.statusCode, token };
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    const adminLogin = await login('admin', 'Admin@12345');
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.token;
    operatorRoleId = (await raw.user.findUniqueOrThrow({ where: { username: 'operator' } })).roleId;
  });

  afterAll(async () => {
    if (raw) {
      if (userId) {
        await raw.auditLog.deleteMany({ where: { entityId: userId } });
        await raw.authSession.deleteMany({ where: { userId } });
        await raw.user.deleteMany({ where: { id: userId } });
      }
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('创建账号 → 新用户可登录；重复用户名 409；重置密码撤销全部会话 → 旧密码失效、新密码可登录、审计留痕', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        username,
        displayName: '自动化测试-创建账号',
        email: `${username}@lab-twin.local`,
        password: originalPassword,
        roleId: operatorRoleId,
      },
    });
    expect(create.statusCode, create.body).toBe(201);
    userId = create.json().data.id;
    expect(create.json().data.username).toBe(username);
    expect(create.json().data.role.code).toBe('OPERATOR');
    expect(await raw.auditLog.findFirst({ where: { entityId: userId, action: 'user.create' } })).toBeTruthy();

    const dup = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        username,
        displayName: '重复用户',
        password: originalPassword,
        roleId: operatorRoleId,
      },
    });
    expect(dup.statusCode).toBe(409);

    const firstLogin = await login(username, originalPassword);
    expect(firstLogin.status).toBe(200);
    const oldToken = firstLogin.token;
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { authorization: `Bearer ${oldToken}` },
        })
      ).statusCode,
    ).toBe(200);

    const reset = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${userId}/reset-password`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { newPassword: resetPassword },
    });
    expect(reset.statusCode, reset.body).toBe(200);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/auth/me',
          headers: { authorization: `Bearer ${oldToken}` },
        })
      ).statusCode,
    ).toBe(401);
    expect(await raw.authSession.count({ where: { userId, revokedAt: null } })).toBe(0);
    expect(await raw.authSession.count({ where: { userId, revokeReason: 'PASSWORD_RESET' } })).toBeGreaterThan(0);
    expect(await raw.auditLog.findFirst({ where: { entityId: userId, action: 'user.reset_password' } })).toBeTruthy();

    expect((await login(username, originalPassword)).status).toBe(401);
    const newLogin = await login(username, resetPassword);
    expect(newLogin.status).toBe(200);
  });
});
