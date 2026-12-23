/**
 * Phase 2 / T2-15/16：事务性 Outbox 最小实现（scheduling.replan）。
 * 业务事务内 enqueueOutbox；Worker（或测试）调用 processSchedulingOutbox 领取并重排。
 * 消费以状态条件更新（PENDING→PROCESSING→PUBLISHED）防重复；失败有限重试后 DEAD_LETTER。
 */
import type { Prisma, PrismaClient } from '../../generated/prisma/client';
import { runSchedulerTick } from '../services/scheduler';

type Db = PrismaClient | Prisma.TransactionClient;
const MAX_ATTEMPTS = 5;

export interface OutboxInput {
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: Prisma.InputJsonValue;
  dedupeKey?: string | null;
  traceId?: string | null;
}

/** 业务事务内写 Outbox（同事务，失败回滚）；同 dedupeKey 已存在则跳过 */
export async function enqueueOutbox(tx: Db, input: OutboxInput): Promise<string | null> {
  if (input.dedupeKey) {
    const existing = await tx.outboxEvent.findFirst({
      where: {
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        eventType: input.eventType,
        dedupeKey: input.dedupeKey,
      },
      select: { id: true },
    });
    if (existing) return null;
  }
  const created = await tx.outboxEvent.create({
    data: {
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      eventType: input.eventType,
      payload: input.payload,
      dedupeKey: input.dedupeKey ?? null,
      traceId: input.traceId ?? null,
    },
    select: { id: true },
  });
  return created.id;
}

export interface SchedulingOutboxResult {
  processed: number;
  published: number;
  failed: number;
}

/** 领取并处理 scheduling.replan 事件；其他事件类型保留给后续 Outbox Dispatcher */
export async function processSchedulingOutbox(
  db: PrismaClient,
  now: Date = new Date(),
): Promise<SchedulingOutboxResult> {
  const result: SchedulingOutboxResult = { processed: 0, published: 0, failed: 0 };
  const events = await db.outboxEvent.findMany({
    where: { status: 'PENDING', eventType: 'scheduling.replan', availableAt: { lte: now } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 20,
  });
  for (const event of events) {
    // 认领：只有仍为 PENDING 时才能处理（多 Worker 不重复消费）
    const claimed = await db.outboxEvent.updateMany({
      where: { id: event.id, status: 'PENDING' },
      data: { status: 'PROCESSING', lockedAt: new Date(), lockedBy: 'worker' },
    });
    if (claimed.count === 0) continue;
    result.processed += 1;
    try {
      const payload = (event.payload ?? {}) as { areaId?: string; applicationIds?: string[] };
      if (payload.areaId) {
        await runSchedulerTick(db, {
          areaId: payload.areaId,
          applicationIds: Array.isArray(payload.applicationIds) ? payload.applicationIds : undefined,
          now,
        });
      }
      await db.outboxEvent.updateMany({
        where: { id: event.id, status: 'PROCESSING' },
        data: { status: 'PUBLISHED', publishedAt: new Date(), attempts: { increment: 1 } },
      });
      result.published += 1;
    } catch (error) {
      const attempts = event.attempts + 1;
      await db.outboxEvent.update({
        where: { id: event.id },
        data: {
          status: attempts >= MAX_ATTEMPTS ? 'DEAD_LETTER' : 'PENDING',
          attempts,
          lastError: error instanceof Error ? error.message : String(error),
          availableAt: new Date(Date.now() + Math.min(60_000, attempts * 1000)),
        },
      });
      result.failed += 1;
    }
  }
  return result;
}
