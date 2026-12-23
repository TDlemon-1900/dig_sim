/**
 * T2-33/T2-29 起步：管理员改角色/停用账号 → 撤销该用户全部 auth_session。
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
const username = `p2_usr_${suffix}`;
const password = 'Operator@12345';

describeIfDb('T2-33 管理员改角色/停用 → 撤销用户会话', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let adminToken = '';
  let adminId = '';
  let userId = '';
  let fieldRoleId = '';
  let operatorRoleId = '';

  async function login(name: string, pass: string): Promise<{ status: number; token: string }> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: name, password: pass },
    });
    const token = (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
    return { status: res.statusCode, token };
  }

  async function me(token: string): Promise<number> {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    return res.statusCode;
  }

  async function patchUser(token: string, body: Record<string, unknown>) {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${userId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: body,
    });
    return { status: res.statusCode, body: res.json() };
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    const adminLogin = await login('admin', 'Admin@12345');
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.token;
    const admin = await raw.user.findUniqueOrThrow({ where: { username: 'admin' } });
    adminId = admin.id;
    const operator = await raw.user.findUniqueOrThrow({ where: { username: 'operator' } });
    operatorRoleId = operator.roleId;
    fieldRoleId = (await raw.role.findUniqueOrThrow({ where: { code: 'FIELD' } })).id;
    userId = (
      await raw.user.create({
        data: {
          username,
          displayName: '自动化测试-管理员改角色用户',
          email: `${username}@lab-twin.local`,
          passwordHash: operator.passwordHash,
          authSource: 'LOCAL',
          status: 'ACTIVE',
          isActive: true,
          roleId: operatorRoleId,
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (raw) {
      await raw.auditLog.deleteMany({ where: { OR: [{ entityId: userId }, { actorId: userId }] } });
      await raw.authSession.deleteMany({ where: { userId } });
      await raw.user.deleteMany({ where: { id: userId } });
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('改主角色 → 旧会话 401（ROLE_CHANGED）；重新登录为新角色；停用 → 会话撤销（USER_DISABLED）且不能登录；不得自改', async () => {
    const firstLogin = await login(username, password);
    expect(firstLogin.status).toBe(200);
    const token1 = firstLogin.token;
    expect(await me(token1)).toBe(200);

    const roleChange = await patchUser(adminToken, { roleId: fieldRoleId });
    expect(roleChange.status, JSON.stringify(roleChange.body)).toBe(200);
    expect(await me(token1)).toBe(401);
    const revokedByRole = await raw.authSession.findFirstOrThrow({ where: { userId, revokeReason: 'ROLE_CHANGED' } });
    expect(revokedByRole.userId).toBe(userId);

    const secondLogin = await login(username, password);
    expect(secondLogin.status).toBe(200);
    const token2 = secondLogin.token;
    const meRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token2}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().data.user.role.code).toBe('FIELD');

    const disable = await patchUser(adminToken, { isActive: false });
    expect(disable.status, JSON.stringify(disable.body)).toBe(200);
    expect(await me(token2)).toBe(401);
    expect(await raw.authSession.count({ where: { userId, revokedAt: null } })).toBe(0);
    expect(await raw.authSession.count({ where: { userId, revokeReason: 'USER_DISABLED' } })).toBeGreaterThan(0);
    const disabledLogin = await login(username, password);
    expect(disabledLogin.status).toBe(401);

    // 不得自停用/自改角色
    const selfPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${adminId}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { isActive: false },
    });
    expect(selfPatch.statusCode).toBe(403);
    expect(await me(adminToken)).toBe(200);
    expect(await raw.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({
      isActive: false,
      status: 'DISABLED',
    });
  });
});
