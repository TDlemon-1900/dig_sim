/**
 * T2-30 动态授权证据：user_role 增删即时生效、活动工单授予白名单权限与项目范围、过期/管理权限拒绝即时生效。
 * 测试用户与工单在 afterAll 彻底清理。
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

const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

describeIfDb('T2-30 动态授权：user_role 即时生效 + 活动工单白名单/范围/过期', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let userId = '';
  let ticketId = '';
  let userRoleId = '';
  let token = '';
  let projectId = '';
  let managerRoleId = '';

  async function mePermissions(): Promise<string[]> {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().data.user.permissions as string[];
  }

  async function listApplicationsStatus(): Promise<number> {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/experiment-applications?page=1&pageSize=5',
      headers: { authorization: `Bearer ${token}` },
    });
    return res.statusCode;
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    const [implementer, manager, experimenter, project] = await Promise.all([
      raw.role.findUniqueOrThrow({ where: { code: 'IMPLEMENTER' } }),
      raw.role.findUniqueOrThrow({ where: { code: 'MANAGER' } }),
      raw.user.findUniqueOrThrow({ where: { username: 'experimenter' } }),
      raw.project.findFirstOrThrow({ where: { code: 'PRJ-001' } }),
    ]);
    managerRoleId = manager.id;
    projectId = project.id;
    userId = (
      await raw.user.create({
        data: {
          username: `p2_authz_${suffix}`,
          displayName: '自动化测试-动态授权',
          email: `p2_authz_${suffix}@lab-twin.local`,
          passwordHash: experimenter.passwordHash,
          authSource: 'LOCAL',
          status: 'ACTIVE',
          isActive: true,
          roleId: implementer.id,
        },
      })
    ).id;
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: `p2_authz_${suffix}`, password: 'Experimenter@12345' },
    });
    expect(login.statusCode, login.body).toBe(200);
    token = (login.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '';
  });

  afterAll(async () => {
    if (raw) {
      if (ticketId) await raw.accessTicket.deleteMany({ where: { id: ticketId } });
      if (userRoleId) await raw.userRole.deleteMany({ where: { id: userRoleId } });
      if (userId) await raw.user.deleteMany({ where: { id: userId } });
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('IMPLEMENTER 初始仅 ticket:request 且无业务数据读权限（403）', async () => {
    expect(await mePermissions()).toEqual(['ticket:request']);
    expect(await listApplicationsStatus()).toBe(403);
  });

  it('新增 user_role(MANAGER) 下一次请求即合并权限；撤销后下一次请求即失效', async () => {
    const now = new Date();
    const assignment = await raw.userRole.create({
      data: {
        userId,
        roleId: managerRoleId,
        scopeType: 'GLOBAL',
        scopeId: null,
        validFrom: new Date(now.getTime() - 60_000),
        grantedBy: userId,
      },
    });
    userRoleId = assignment.id;
    const withManager = await mePermissions();
    expect(withManager).toContain('ticket:request');
    expect(withManager).toContain('user:read');
    expect(withManager).toContain('audit:read');
    expect(await listApplicationsStatus()).toBe(200);

    await raw.userRole.update({ where: { id: assignment.id }, data: { revokedAt: new Date() } });
    userRoleId = '';
    await raw.userRole.deleteMany({ where: { id: assignment.id } });
    expect(await mePermissions()).toEqual(['ticket:request']);
    expect(await listApplicationsStatus()).toBe(403);
  });

  it('活动工单：仅合并白名单业务权限（user:manage 被忽略）+ 项目范围可读；过期下一次请求即失效', async () => {
    const now = new Date();
    const ticket = await raw.accessTicket.create({
      data: {
        ticketNo: `TKT-TEST-${suffix}`,
        requesterId: userId,
        reason: '自动化测试：临时只读权限',
        status: 'ACTIVE',
        approvedById: userId,
        approvedAt: now,
        startsAt: new Date(now.getTime() - 60_000),
        expiresAt: new Date(now.getTime() + 10 * 60_000),
        grants: {
          create: [
            { permissionCode: 'experiment:read', projectId },
            { permissionCode: 'user:manage', projectId },
          ],
        },
      },
    });
    ticketId = ticket.id;

    const perms = await mePermissions();
    expect(perms).toContain('experiment:read');
    expect(perms).toContain('ticket:request');
    expect(perms).not.toContain('user:manage');
    expect(await listApplicationsStatus()).toBe(200);

    await raw.accessTicket.update({ where: { id: ticket.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await mePermissions()).toEqual(['ticket:request']);
    expect(await listApplicationsStatus()).toBe(403);
  });
});
