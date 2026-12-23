/**
 * T2-31 最小工单生命周期：申请 → 审批/拒绝（非自审）→ 权限生效 → 撤销并撤会话。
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
const username = `p2_imp_${suffix}`;
const password = 'Operator@12345';

describeIfDb('T2-31 AccessTicket 申请/审批/拒绝/撤销', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let adminToken = '';
  let requesterToken = '';
  let userId = '';
  let areaId = '';
  let projectId = '';
  const ticketIds: string[] = [];

  async function login(name: string, pass: string): Promise<{ status: number; token: string }> {
    const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: name, password: pass } });
    return {
      status: res.statusCode,
      token: (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '',
    };
  }

  async function permissions(token: string): Promise<string[]> {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    return res.statusCode === 200 ? res.json().data.user.permissions : [];
  }

  async function requestTicket(token: string) {
    return app.inject({
      method: 'POST',
      url: '/api/v1/access-tickets',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        reason: `自动化测试工单 ${suffix}`,
        grants: [{ permissionCode: 'device:read', projectId, labAreaId: areaId }],
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      },
    });
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    adminToken = (await login('admin', 'Admin@12345')).token;
    const area = await raw.labArea.findUniqueOrThrow({ where: { code: 'AREA-A' } });
    areaId = area.id;
    projectId = area.projectId;
    const implementerRole = await raw.role.findUniqueOrThrow({ where: { code: 'IMPLEMENTER' } });
    const operator = await raw.user.findUniqueOrThrow({ where: { username: 'operator' } });
    userId = (
      await raw.user.create({
        data: {
          username,
          displayName: '自动化测试-工单申请人',
          email: `${username}@lab-twin.local`,
          passwordHash: operator.passwordHash,
          authSource: 'LOCAL',
          status: 'ACTIVE',
          isActive: true,
          roleId: implementerRole.id,
        },
      })
    ).id;
    const firstLogin = await login(username, password);
    expect(firstLogin.status).toBe(200);
    requesterToken = firstLogin.token;
  });

  afterAll(async () => {
    if (raw) {
      const tickets = await raw.accessTicket.findMany({ where: { requesterId: userId }, select: { id: true } });
      const ids = [...new Set([...ticketIds, ...tickets.map((t) => t.id)])];
      if (ids.length > 0) {
        await raw.auditLog.deleteMany({
          where: { OR: [{ entityType: 'AccessTicket', entityId: { in: ids } }, { actorId: userId }] },
        });
      }
      await raw.accessTicket.deleteMany({ where: { requesterId: userId } });
      await raw.authSession.deleteMany({ where: { userId } });
      await raw.user.deleteMany({ where: { id: userId } });
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('申请（白名单）→ 审批通过 → device:read 生效；自审 403；拒绝；撤销 → 会话失效且权限回收', async () => {
    expect(await permissions(requesterToken)).not.toContain('device:read');
    const requested = await requestTicket(requesterToken);
    expect(requested.statusCode, requested.body).toBe(201);
    const ticket = requested.json().data;
    ticketIds.push(ticket.id);
    expect(ticket.status).toBe('PENDING');
    expect(ticket.grants).toHaveLength(1);
    expect(ticket.grants[0].permissionCode).toBe('device:read');
    const pendingList = await app.inject({
      method: 'GET',
      url: '/api/v1/access-tickets?status=PENDING',
      headers: { authorization: `Bearer ${requesterToken}` },
    });
    expect(pendingList.statusCode, pendingList.body).toBe(200);
    expect(
      (pendingList.json().data as Array<{ id: string }>).some((row) => row.id === ticket.id),
    ).toBe(true);

    const selfApprove = await app.inject({
      method: 'POST',
      url: `/api/v1/access-tickets/${ticket.id}/approve`,
      headers: { authorization: `Bearer ${requesterToken}` },
      payload: { note: '自审' },
    });
    expect(selfApprove.statusCode).toBe(403);

    const approve = await app.inject({
      method: 'POST',
      url: `/api/v1/access-tickets/${ticket.id}/approve`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { note: '自动化测试批准' },
    });
    expect(approve.statusCode, approve.body).toBe(200);
    expect(approve.json().data.status).toBe('APPROVED');
    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/access-tickets/${ticket.id}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json().data.status).toBe('APPROVED');
    expect(await permissions(requesterToken)).toContain('device:read');
    const devices = await app.inject({
      method: 'GET',
      url: `/api/v1/devices?labAreaId=${areaId}&pageSize=10`,
      headers: { authorization: `Bearer ${requesterToken}` },
    });
    expect(devices.statusCode, devices.body).toBe(200);
    expect(devices.json().data.length).toBeGreaterThan(0);

    const second = await requestTicket(requesterToken);
    expect(second.statusCode).toBe(201);
    const secondTicket = second.json().data;
    ticketIds.push(secondTicket.id);
    const reject = await app.inject({
      method: 'POST',
      url: `/api/v1/access-tickets/${secondTicket.id}/reject`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { note: '自动化测试拒绝' },
    });
    expect(reject.statusCode, reject.body).toBe(200);
    expect(reject.json().data.status).toBe('REJECTED');

    const revoke = await app.inject({
      method: 'POST',
      url: `/api/v1/access-tickets/${ticket.id}/revoke`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { note: '自动化测试撤销' },
    });
    expect(revoke.statusCode, revoke.body).toBe(200);
    expect(revoke.json().data.status).toBe('REVOKED');
    expect(await raw.authSession.count({ where: { userId, revokedAt: null } })).toBe(0);
    expect(await raw.authSession.count({ where: { userId, revokeReason: 'TICKET_REVOKED' } })).toBeGreaterThan(0);

    const relogin = await login(username, password);
    expect(relogin.status).toBe(200);
    expect(await permissions(relogin.token)).not.toContain('device:read');
  });
});
