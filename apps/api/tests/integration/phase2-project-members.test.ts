/**
 * T2-29/T2-30：项目成员管理（ProjectMember）→ data_scope 即时生效/回收。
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
const username = `p2_pm_${suffix}`;

describeIfDb('T2-29/T2-30 项目成员管理与 data_scope 即时生效', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let adminToken = '';
  let userId = '';
  let projectId = '';
  let areaId = '';
  const memberIds: string[] = [];

  async function login(name: string, password: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: name, password },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
  }

  async function deviceCount(token: string): Promise<number> {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/devices?labAreaId=${areaId}&pageSize=100`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json().data as unknown[]).length;
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    adminToken = await login('admin', 'Admin@12345');
    const area = await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } });
    areaId = area.id;
    projectId = area.projectId;
    const fieldUser = await raw.user.findUniqueOrThrow({ where: { username: 'field' } });
    userId = (
      await raw.user.create({
        data: {
          username,
          displayName: '自动化测试-项目成员',
          email: `${username}@lab-twin.local`,
          passwordHash: fieldUser.passwordHash,
          authSource: 'LOCAL',
          status: 'ACTIVE',
          isActive: true,
          roleId: fieldUser.roleId,
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (raw) {
      const members = await raw.projectMember.findMany({ where: { userId }, select: { id: true } });
      const ids = [...new Set([...memberIds, ...members.map((row) => row.id)])];
      if (ids.length > 0) {
        await raw.auditLog.deleteMany({
          where: {
            OR: [
              { entityType: 'ProjectMember', entityId: { in: ids } },
              { actorId: userId },
            ],
          },
        });
      }
      await raw.projectMember.deleteMany({ where: { userId } });
      await raw.authSession.deleteMany({ where: { userId } });
      await raw.user.deleteMany({ where: { id: userId } });
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('未加入项目时 FIELD 无设备范围；授予项目成员+实验区 → 设备可见；成员列表可读；移除后范围立即回收', async () => {
    const userToken = await login(username, 'Field@12345');
    expect(await deviceCount(userToken)).toBe(0);

    const add = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/members`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { userId, labAreaIds: [areaId] },
    });
    expect(add.statusCode, add.body).toBe(200);
    memberIds.push(add.json().data.id);
    expect(add.json().data.status).toBe('ACTIVE');
    expect(add.json().data.labAreaIds).toContain(areaId);
    expect(await deviceCount(userToken)).toBeGreaterThan(0); // 下一次请求即时生效（无需重新登录）

    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/members`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(list.statusCode, list.body).toBe(200);
    expect(
      (list.json().data as Array<{ userId: string; labAreaIds: string[] }>).some(
        (member) => member.userId === userId && member.labAreaIds.includes(areaId),
      ),
    ).toBe(true);

    const remove = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${projectId}/members/${userId}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(remove.statusCode, remove.body).toBe(200);
    expect((await raw.projectMember.findFirstOrThrow({ where: { projectId, userId } })).status).toBe('REMOVED');
    expect(await deviceCount(userToken)).toBe(0); // 下一次请求即时回收

    const badArea = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/members`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { userId, labAreaIds: ['00000000-0000-4000-8000-000000000000'] },
    });
    expect(badArea.statusCode).toBe(400);
  });
});
