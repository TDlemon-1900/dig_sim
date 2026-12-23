/**
 * T2-33/T2-35：过期会话与幂等记录清理任务。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from '../../src/db/prisma';
import { purgeExpiredSessionArtifacts } from '../../src/services/session-cleanup';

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

describeIfDb('T2-33/T2-35 过期会话与幂等记录清理', () => {
  let raw: ReturnType<typeof createPrismaClient>;
  let userId = '';
  const sessionIds: string[] = [];
  const idempotencyIds: string[] = [];

  beforeAll(async () => {
    raw = createPrismaClient();
    userId = (await raw.user.findUniqueOrThrow({ where: { username: 'operator' } })).id;
  });

  afterAll(async () => {
    if (raw) {
      if (sessionIds.length > 0) await raw.authSession.deleteMany({ where: { id: { in: sessionIds } } });
      if (idempotencyIds.length > 0) {
        await raw.idempotencyRecord.deleteMany({ where: { id: { in: idempotencyIds } } });
      }
      await raw.$disconnect();
    }
  });

  it('删除过期 session 与超保留期已撤销 session，保留活跃/近期撤销；删除过期 idempotency 记录', async () => {
    const now = new Date('2026-12-23T08:00:00.000Z');
    const mkSession = async (data: {
      issuedAt: Date;
      expiresAt: Date;
      revokedAt?: Date;
    }): Promise<string> => {
      const id = randomUUID();
      sessionIds.push(id);
      await raw.authSession.create({
        data: {
          id,
          userId,
          familyId: id,
          refreshTokenHash: randomUUID().replace(/-/g, '') + suffix,
          tokenVersion: 0,
          issuedAt: data.issuedAt,
          expiresAt: data.expiresAt,
          ...(data.revokedAt ? { revokedAt: data.revokedAt, revokeReason: 'LOGOUT' } : {}),
        },
      });
      return id;
    };
    const hours = (n: number) => new Date(now.getTime() + n * 60 * 60 * 1000);
    const expiredId = await mkSession({ issuedAt: hours(-2), expiresAt: hours(-1) });
    const oldRevokedId = await mkSession({ issuedAt: hours(-24 * 10), expiresAt: hours(24), revokedAt: hours(-24 * 8) });
    const recentRevokedId = await mkSession({ issuedAt: hours(-1), expiresAt: hours(24), revokedAt: hours(-0.5) });
    const activeId = await mkSession({ issuedAt: hours(0), expiresAt: hours(24) });

    const mkIdem = async (key: string, expiresAt: Date): Promise<string> => {
      const record = await raw.idempotencyRecord.create({
        data: {
          actorId: userId,
          method: 'POST',
          routeKey: `TEST-CLEANUP-${suffix}`,
          idempotencyKey: key,
          requestHash: randomUUID(),
          status: 'COMPLETED',
          expiresAt,
        },
      });
      idempotencyIds.push(record.id);
      return record.id;
    };
    const expiredIdem = await mkIdem(`expired-${suffix}`, hours(-1));
    const activeIdem = await mkIdem(`active-${suffix}`, hours(24));

    const result = await purgeExpiredSessionArtifacts(raw, { now });
    expect(result.deletedSessions).toBeGreaterThanOrEqual(2);
    expect(result.deletedIdempotencyRecords).toBeGreaterThanOrEqual(1);

    const sessions = await raw.authSession.findMany({ where: { id: { in: sessionIds } }, select: { id: true } });
    const remainingSessions = new Set(sessions.map((row) => row.id));
    expect(remainingSessions.has(expiredId)).toBe(false);
    expect(remainingSessions.has(oldRevokedId)).toBe(false);
    expect(remainingSessions.has(recentRevokedId)).toBe(true);
    expect(remainingSessions.has(activeId)).toBe(true);

    const records = await raw.idempotencyRecord.findMany({
      where: { id: { in: [expiredIdem, activeIdem] } },
      select: { id: true },
    });
    expect(records.map((row) => row.id)).toEqual([activeIdem]);
  });
});
