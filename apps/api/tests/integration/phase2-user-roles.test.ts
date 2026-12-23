/**
 * T2-29/T2-30：附加角色授予/撤销（GLOBAL user_role）与即时会话撤销、权限生效。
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
const username = `p2_role_${suffix}`;
const password = 'Operator@12345';

describeIfDb('T2-29/T2-30 附加角色授予/撤销（user_role GLOBAL）', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let adminToken = '';
  let userId = '';
  let fieldRoleId = '';

  async function login(name: string, pass: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: name, password: pass },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
  }

  async function me(token: string): Promise<{ status: number; permissions: string[] }> {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: res.statusCode, permissions: res.statusCode === 200 ? res.json().data.user.permissions : [] };
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    adminToken = await login('admin', 'Admin@12345');
    const operator = await raw.user.findUniqueOrThrow({ where: { username: 'operator' } });
    const fieldRole = await raw.role.findUniqueOrThrow({ where: { code: 'FIELD' } });
    fieldRoleId = fieldRole.id;
    userId = (
      await raw.user.create({
        data: {
          username,
          displayName: '自动化测试-附加角色用户',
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
      await raw.auditLog.deleteMany({ where: { entityId: userId } });
      await raw.authSession.deleteMany({ where: { userId } });
      await raw.userRole.deleteMany({ where: { userId } });
      await raw.user.deleteMany({ where: { id: userId } });
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('授予 FIELD 附加角色 → 旧会话 401 → 重新登录后获得 device:write；重复授予 409；撤销后权限回收且旧会话 401', async () => {
    const token1 = await login(username, password);
    expect((await me(token1)).permissions).not.toContain('device:write');

    const assign = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${userId}/roles`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { roleId: fieldRoleId },
    });
    expect(assign.statusCode, assign.body).toBe(200);
    expect((await me(token1)).status).toBe(401);
    expect(
      await raw.auditLog.findFirst({ where: { entityId: userId, action: 'user.role.assign' } }),
    ).toBeTruthy();

    const token2 = await login(username, password);
    const afterAssign = await me(token2);
    expect(afterAssign.status).toBe(200);
    expect(afterAssign.permissions).toContain('device:write');

    const duplicate = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${userId}/roles`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { roleId: fieldRoleId },
    });
    expect(duplicate.statusCode).toBe(409);

    const revoke = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${userId}/roles/${fieldRoleId}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(revoke.statusCode, revoke.body).toBe(200);
    expect((await me(token2)).status).toBe(401);
    expect(
      await raw.auditLog.findFirst({ where: { entityId: userId, action: 'user.role.revoke' } }),
    ).toBeTruthy();
    const token3 = await login(username, password);
    expect((await me(token3)).permissions).not.toContain('device:write');
    expect(await raw.userRole.count({ where: { userId, revokedAt: null } })).toBe(0);
  });
});
