/**
 * T2-30/T2-29：实验区列表与项目下创建实验区。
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
const code = `P2A${suffix.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12)}`;

describeIfDb('T2-30/T2-29 实验区列表与创建', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let token = '';
  let projectId = '';
  let areaId = '';

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'Admin@12345' },
    });
    token = (login.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
    const seedArea = await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } });
    projectId = seedArea.projectId;
  });

  afterAll(async () => {
    if (raw) {
      if (areaId) {
        await raw.auditLog.deleteMany({ where: { entityType: 'LabArea', entityId: areaId } });
        await raw.labArea.deleteMany({ where: { id: areaId } });
      }
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('GET /lab-areas 需登录并返回种子实验区；POST 创建实验区（201、审计）且重复编码 409', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/lab-areas' })).statusCode).toBe(401);
    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/lab-areas',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(list.statusCode, list.body).toBe(200);
    const areas = list.json().data as Array<{ code: string }>;
    expect(areas.length).toBeGreaterThanOrEqual(2);
    expect(areas.some((area) => area.code === 'AREA-A')).toBe(true);

    const created = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/lab-areas`,
      headers: { authorization: `Bearer ${token}` },
      payload: { code, name: '自动化测试-新建实验区' },
    });
    expect(created.statusCode, created.body).toBe(201);
    areaId = created.json().data.id;
    expect(created.json().data).toMatchObject({ code, projectId, status: 'ACTIVE' });
    expect(await raw.auditLog.findFirst({ where: { entityType: 'LabArea', entityId: areaId, action: 'lab_area.create' } })).toBeTruthy();
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/v1/lab-areas/${areaId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { name: '自动化测试-实验区更新' },
    });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(patched.json().data.name).toBe('自动化测试-实验区更新');
    expect(await raw.auditLog.findFirst({ where: { entityType: 'LabArea', entityId: areaId, action: 'lab_area.update' } })).toBeTruthy();

    const duplicate = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/lab-areas`,
      headers: { authorization: `Bearer ${token}` },
      payload: { code, name: '重复实验区' },
    });
    expect(duplicate.statusCode).toBe(409);
  });
});
