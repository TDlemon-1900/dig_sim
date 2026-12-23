/**
 * T2-30/T2-29：角色/权限只读目录 API。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';

const dbReady = await (async () => {
  try {
    const { createPrismaClient } = await import('../../src/db/prisma');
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

describeIfDb('T2-30/T2-29 角色与权限目录 API', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let token = '';

  beforeAll(async () => {
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'Admin@12345' },
    });
    expect(login.statusCode).toBe(200);
    token = (login.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('GET /roles：8 角色、权限码合并 80 条、含新角色 R7/R8；GET /permissions：31 项；未登录 401', async () => {
    const unauthorized = await app.inject({ method: 'GET', url: '/api/v1/roles' });
    expect(unauthorized.statusCode).toBe(401);

    const rolesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/roles',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(rolesRes.statusCode, rolesRes.body).toBe(200);
    const roles = rolesRes.json().data as Array<{ code: string; permissions: string[] }>;
    expect(roles).toHaveLength(8);
    expect(roles.map((role) => role.code)).toEqual(expect.arrayContaining(['ADMIN', 'DELIVERY_LEAD', 'IMPLEMENTER']));
    expect(roles.reduce((total, role) => total + role.permissions.length, 0)).toBe(80);
    expect(roles.find((role) => role.code === 'ADMIN')?.permissions).toContain('user:manage');

    const permsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/permissions',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(permsRes.statusCode, permsRes.body).toBe(200);
    const permissions = permsRes.json().data as Array<{ code: string; name: string }>;
    expect(permissions).toHaveLength(31);
    expect(permissions.map((row) => row.code)).toEqual(expect.arrayContaining(['user:manage', 'ticket:request', 'ops:manage']));
    expect(permissions.every((row) => row.name.length > 0)).toBe(true);
  });

  it('GET /audit-logs/chain/verify：未登录 401；audit:read 返回链校验对象', async () => {
    const denied = await app.inject({ method: 'GET', url: '/api/v1/audit-logs/chain/verify' });
    expect(denied.statusCode).toBe(401);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs/chain/verify',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode, res.body).toBe(200);
    const data = res.json().data;
    expect(typeof data.valid).toBe('boolean');
    expect(typeof data.total).toBe('number');
    expect(typeof data.hashed).toBe('number');
    expect(typeof data.unhashed).toBe('number');
    expect(typeof data.headOk).toBe('boolean');
    expect(data.checked).toBeLessThanOrEqual(data.hashed);
  });

  it('GET /audit-logs/export：未登录 401；audit:export 导出 CSV（含 auth.login 事件），并写 audit.export', async () => {
    const denied = await app.inject({ method: 'GET', url: '/api/v1/audit-logs/export' });
    expect(denied.statusCode).toBe(401);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs/export?entityType=User',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
    expect(String(res.headers['content-type'])).toContain('text/csv');
    expect(String(res.headers['content-disposition'])).toContain('attachment');
    expect(res.body.split('\n')[0]).toContain('"action"');
    expect(res.body).toContain('"auth.login"');
    const auditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?entityType=AuditLog&search=' + encodeURIComponent('导出审计日志'),
      headers: { authorization: `Bearer ${token}` },
    });
    expect(auditRes.statusCode).toBe(200);
    expect((auditRes.json().data as Array<{ action: string }>).some((row) => row.action === 'audit.export')).toBe(true);
  });
});
