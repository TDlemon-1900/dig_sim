/**
 * T2-30/T2-29：项目列表与项目创建最小 API。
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
const code = `P2P${suffix.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12)}`;

describeIfDb('T2-30/T2-29 项目列表与创建', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let token = '';
  let projectId = '';

  beforeAll(async () => {
    raw = createPrismaClient();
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
    if (raw) {
      if (projectId) {
        await raw.auditLog.deleteMany({ where: { entityType: 'Project', entityId: projectId } });
        await raw.project.deleteMany({ where: { id: projectId } });
      }
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('GET /projects 需登录且含实验区；POST 创建项目（201、审计、重复编码 409）', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/projects' })).statusCode).toBe(401);
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(list.statusCode, list.body).toBe(200);
    const seeded = list.json().data as Array<{ id: string; code: string; labAreas: unknown[] }>;
    expect(seeded.length).toBeGreaterThanOrEqual(1);
    expect(seeded.some((project) => project.labAreas.length >= 1)).toBe(true);

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${token}` },
      payload: { code, name: '自动化测试项目', description: 'project api test' },
    });
    expect(created.statusCode, created.body).toBe(201);
    projectId = created.json().data.id;
    expect(created.json().data.code).toBe(code);
    expect(created.json().data.status).toBe('ACTIVE');
    expect(
      await raw.auditLog.findFirst({ where: { entityType: 'Project', entityId: projectId, action: 'project.create' } }),
    ).toBeTruthy();
    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().data.code).toBe(code);
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/${projectId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { name: '自动化测试项目-更新', status: 'ARCHIVED' },
    });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(patched.json().data.name).toBe('自动化测试项目-更新');
    expect(patched.json().data.status).toBe('ARCHIVED');
    expect(
      await raw.auditLog.findFirst({ where: { entityType: 'Project', entityId: projectId, action: 'project.update' } }),
    ).toBeTruthy();

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${token}` },
      payload: { code, name: '重复项目' },
    });
    expect(duplicate.statusCode).toBe(409);
  });
});
