/**
 * Phase 2 / T2-15：Worker 与调度积压可观测性（只读）。
 * 不引入新的 heartbeat 表：用 Outbox 最近发布、审计链头更新时间与待处理/异常计数推断积压情况。
 */
import type { PrismaClient } from '../../generated/prisma/client';

export interface WorkerStatusDTO {
  generatedAt: string;
  outbox: {
    pending: number;
    processing: number;
    published: number;
    deadLetter: number;
    byStatus: Record<string, number>;
    oldestPendingAt: string | null;
    oldestPendingAgeSeconds: number | null;
    lastPublishedAt: string | null;
  };
  auditChain: {
    lastSeq: number;
    headUpdatedAt: string | null;
    unhashedRows: number;
  };
  queue: Record<string, number>;
  applications: Record<string, number>;
  idempotency: Record<string, number>;
  sessions: { active: number };
}

type GroupRow = { status: string; _count: { _all: number } };

const countMap = (rows: GroupRow[]): Record<string, number> =>
  Object.fromEntries(rows.map((row) => [row.status, row._count._all]));

export async function getWorkerStatus(db: PrismaClient, now: Date = new Date()): Promise<WorkerStatusDTO> {
  const [outboxGroups, oldestPending, lastPublished, head, unhashedRows, queueGroups, appGroups, idempotencyGroups, activeSessions] =
    await Promise.all([
      db.outboxEvent.groupBy({ by: ['status'], _count: { _all: true } }),
      db.outboxEvent.findFirst({
        where: { status: 'PENDING' },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      db.outboxEvent.findFirst({
        where: { publishedAt: { not: null } },
        orderBy: { publishedAt: 'desc' },
        select: { publishedAt: true },
      }),
      db.auditChainHead.findUnique({ where: { chainId: 'default' } }),
      db.auditLog.count({ where: { seq: null } }),
      db.queueEntry.groupBy({ by: ['status'], _count: { _all: true } }),
      db.experimentApplication.groupBy({ by: ['status'], _count: { _all: true } }),
      db.idempotencyRecord.groupBy({ by: ['status'], _count: { _all: true } }),
      db.authSession.count({ where: { revokedAt: null, expiresAt: { gt: now } } }),
    ]);

  const outbox = countMap(outboxGroups);
  return {
    generatedAt: now.toISOString(),
    outbox: {
      pending: outbox['PENDING'] ?? 0,
      processing: outbox['PROCESSING'] ?? 0,
      published: outbox['PUBLISHED'] ?? 0,
      deadLetter: outbox['DEAD_LETTER'] ?? 0,
      byStatus: outbox,
      oldestPendingAt: oldestPending?.createdAt.toISOString() ?? null,
      oldestPendingAgeSeconds: oldestPending
        ? Math.max(0, Math.floor((now.getTime() - oldestPending.createdAt.getTime()) / 1000))
        : null,
      lastPublishedAt: lastPublished?.publishedAt?.toISOString() ?? null,
    },
    auditChain: {
      lastSeq: head?.lastSeq ?? 0,
      headUpdatedAt: head?.updatedAt.toISOString() ?? null,
      unhashedRows,
    },
    queue: countMap(queueGroups),
    applications: countMap(appGroups),
    idempotency: countMap(idempotencyGroups),
    sessions: { active: activeSessions },
  };
}
