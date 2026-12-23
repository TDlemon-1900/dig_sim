/**
 * T2-15：Worker/调度积压状态只读接口。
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

describeIfDb('T2-15 Worker/调度积压状态', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: ReturnType<typeof createPrismaClient>;
  let token = '';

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
    if (raw) await raw.$disconnect();
    if (app) await app.close();
  });

  it('未登录 401；管理员读取 Outbox / 审计链 / 队列 / 会话计数（只读）', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/ops/worker-status' })).statusCode).toBe(401);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/ops/worker-status',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode, res.body.slice(0, 500)).toBe(200);
    const data = res.json().data;
    expect(Number.isNaN(new Date(data.generatedAt).getTime())).toBe(false);
    expect(data.outbox).toBeTypeOf('object');
    expect(data.outbox.pending).toBeTypeOf('number');
    expect(data.outbox.processing).toBeTypeOf('number');
    expect(data.outbox.published).toBeTypeOf('number');
    expect(data.outbox.deadLetter).toBeTypeOf('number');
    expect(data.outbox.byStatus).toBeTypeOf('object');
    expect(data.outbox.oldestPendingAt === null || typeof data.outbox.oldestPendingAt === 'string').toBe(true);
    expect(data.outbox.oldestPendingAgeSeconds === null || typeof data.outbox.oldestPendingAgeSeconds === 'number').toBe(true);
    expect(data.auditChain.lastSeq).toBeTypeOf('number');
    expect(data.auditChain.unhashedRows).toBeTypeOf('number');
    expect(data.auditChain.lastSeq).toBeGreaterThanOrEqual(0);
    expect(data.queue).toBeTypeOf('object');
    expect(data.applications).toBeTypeOf('object');
    expect(data.idempotency).toBeTypeOf('object');
    expect(data.sessions.active).toBeTypeOf('number');
    expect(data.sessions.active).toBeGreaterThanOrEqual(1);
  });
});
