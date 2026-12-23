/**
 * Phase 2 / T2-33 / T2-35：清理任务（可由 Worker 周期调用 / 也可在 ops 手工调用）。
 *  - auth_session：过期（expiresAt < now）或已撤销且超过保留期（默认 7 天）→ 删除；
 *  - idempotency_record：expiresAt < now → 删除（过期后同键可重新使用）。
 */
import type { PrismaClient } from '../../generated/prisma/client';

export interface SessionCleanupResult {
  deletedSessions: number;
  deletedIdempotencyRecords: number;
}

export async function purgeExpiredSessionArtifacts(
  db: PrismaClient,
  options: { now?: Date; revokedRetentionMs?: number } = {},
): Promise<SessionCleanupResult> {
  const now = options.now ?? new Date();
  const revokedBefore = new Date(now.getTime() - (options.revokedRetentionMs ?? 7 * 24 * 60 * 60 * 1000));
  const [sessions, idempotency] = await Promise.all([
    db.authSession.deleteMany({
      where: {
        OR: [{ expiresAt: { lt: now } }, { revokedAt: { not: null, lt: revokedBefore } }],
      },
    }),
    db.idempotencyRecord.deleteMany({ where: { expiresAt: { lt: now } } }),
  ]);
  return { deletedSessions: sessions.count, deletedIdempotencyRecords: idempotency.count };
}
