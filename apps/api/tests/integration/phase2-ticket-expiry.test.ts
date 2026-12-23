/**
 * T2-31/T2-33：到期 access_ticket → EXPIRED + system audit + 撤销 requester 会话。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { createPrismaClient } from '../../src/db/prisma';
import { expireAccessTickets } from '../../src/services/ticket-expiry';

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
const username = `p2_tkt_${suffix}`;

describeIfDb('T2-31/T2-33 工单到期 → EXPIRED + 撤销会话', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let userId = '';
  let ticketId = '';

  async function login(): Promise<{ status: number; token: string }> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password: 'Operator@12345' },
    });
    return {
      status: res.statusCode,
      token: (res.cookies ?? []).find((cookie) => cookie.name === 'lab_session')?.value ?? '',
    };
  }

  beforeAll(async () => {
    raw = createPrismaClient();
    app = await buildApp({ logger: false, rateLimitMax: 100_000 });
    const operator = await raw.user.findUniqueOrThrow({ where: { username: 'operator' } });
    userId = (
      await raw.user.create({
        data: {
          username,
          displayName: '自动化测试-工单到期用户',
          email: `${username}@lab-twin.local`,
          passwordHash: operator.passwordHash,
          authSource: 'LOCAL',
          status: 'ACTIVE',
          isActive: true,
          roleId: operator.roleId,
        },
      })
    ).id;
    ticketId = (
      await raw.accessTicket.create({
        data: {
          ticketNo: `TKT-EXP-${suffix}`,
          requesterId: userId,
          reason: '自动化测试工单',
          status: 'APPROVED',
          expiresAt: new Date(Date.now() - 60_000),
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (raw) {
      await raw.auditLog.deleteMany({ where: { entityType: 'AccessTicket', entityId: ticketId } });
      await raw.accessTicket.deleteMany({ where: { id: ticketId } });
      await raw.authSession.deleteMany({ where: { userId } });
      await raw.user.deleteMany({ where: { id: userId } });
      await raw.$disconnect();
    }
    if (app) await app.close();
  });

  it('到期工单置 EXPIRED、写系统审计、requester 全部会话 TICKET_EXPIRED；旧 token 401；再次 sweeping 幂等', async () => {
    const first = await login();
    expect(first.status).toBe(200);
    const meBefore = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${first.token}` },
    });
    expect(meBefore.statusCode).toBe(200);

    const result = await expireAccessTickets(raw, { now: new Date(), ticketIds: [ticketId] });
    expect(result.expiredTicketIds).toContain(ticketId);
    expect(result.revokedSessions).toBeGreaterThanOrEqual(1);
    expect((await raw.accessTicket.findUniqueOrThrow({ where: { id: ticketId } })).status).toBe('EXPIRED');
    expect(
      await raw.auditLog.findFirst({ where: { entityType: 'AccessTicket', entityId: ticketId, action: 'access_ticket.expire' } }),
    ).toBeTruthy();
    expect(
      await raw.authSession.count({ where: { userId, revokedAt: null } }),
    ).toBe(0);
    expect(
      await raw.authSession.count({ where: { userId, revokeReason: 'TICKET_EXPIRED' } }),
    ).toBeGreaterThanOrEqual(1);
    const meAfter = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${first.token}` },
    });
    expect(meAfter.statusCode).toBe(401);

    const again = await expireAccessTickets(raw, { now: new Date(), ticketIds: [ticketId] });
    expect(again.expiredTicketIds).not.toContain(ticketId);
  });
});
