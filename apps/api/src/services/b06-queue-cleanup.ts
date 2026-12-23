/**
 * B-06 Phase 1：清理已离开排队阶段但仍为活动态的 QueueEntry（历史数据修复）。
 * - 只匹配 status IN (WAITING, SCHEDULED) 且关联申请 status NOT IN (PENDING, SCHEDULED)；
 * - 将队列项置 CANCELLED（不删除、不改变申请/预约/运行）；
 * - 同事务写 audit_log（action=ops.queue_cleanup），后续由 backfill:audit-chain 补哈希；
 * - 可重入：第二次执行目标数为 0，不重复写审计。
 */
import type { Db } from '../db/prisma';

export interface QueueCleanupOptions {
  /** 仅处理这些申请（测试/局部演练用）；不传则按全部匹配范围处理。 */
  applicationIds?: string[];
  /** 如果提供，要求本次目标数必须等于该值，否则抛出错误，防止误扩大范围。 */
  expectedCount?: number;
}

export interface QueueCleanupTarget {
  queueEntryId: string;
  applicationId: string;
  applicationCode: string;
  applicationStatus: string;
  previousQueueStatus: string;
}

export interface QueueCleanupResult {
  targetCount: number;
  targets: QueueCleanupTarget[];
  updated: number;
  auditInserted: number;
}

export class QueueCleanupCountMismatchError extends Error {
  constructor(
    public readonly expected: number,
    public readonly actual: number,
  ) {
    super(`B-06 Phase 1 目标数量不匹配：expected=${expected}, actual=${actual}；未做任何修改`);
    this.name = 'QueueCleanupCountMismatchError';
  }
}

function scopeWhere(applicationIds?: string[]) {
  return {
    status: { in: ['WAITING', 'SCHEDULED'] as string[] },
    application: {
      status: { notIn: ['PENDING', 'SCHEDULED'] as string[] },
      ...(applicationIds && applicationIds.length > 0 ? { id: { in: applicationIds } } : {}),
    },
  };
}

async function loadTargets(db: Pick<Db, 'queueEntry'>, applicationIds?: string[]): Promise<QueueCleanupTarget[]> {
  const rows = await db.queueEntry.findMany({
    where: scopeWhere(applicationIds),
    include: { application: { select: { id: true, code: true, status: true } } },
    orderBy: [{ id: 'asc' }],
  });
  return rows
    .map((row) => ({
      queueEntryId: row.id,
      applicationId: row.applicationId,
      applicationCode: row.application.code,
      applicationStatus: row.application.status,
      previousQueueStatus: row.status,
    }))
    .sort((a, b) => a.applicationCode.localeCompare(b.applicationCode) || a.queueEntryId.localeCompare(b.queueEntryId));
}

/** 只读预检：不修改数据。 */
export async function planQueueCleanup(db: Pick<Db, 'queueEntry'>, options: QueueCleanupOptions = {}): Promise<QueueCleanupTarget[]> {
  const targets = await loadTargets(db, options.applicationIds);
  if (options.expectedCount !== undefined && targets.length !== options.expectedCount) {
    throw new QueueCleanupCountMismatchError(options.expectedCount, targets.length);
  }
  return targets;
}

/** 执行清理：单事务完成更新 + 审计；可重入。 */
export async function applyQueueCleanup(db: Db, options: QueueCleanupOptions = {}): Promise<QueueCleanupResult> {
  return db.$transaction(async (tx) => {
    const targets = await loadTargets(tx, options.applicationIds);
    if (options.expectedCount !== undefined && targets.length !== options.expectedCount) {
      throw new QueueCleanupCountMismatchError(options.expectedCount, targets.length);
    }
    if (targets.length === 0) return { targetCount: 0, targets: [], updated: 0, auditInserted: 0 };

    const now = new Date();
    const ids = targets.map((target) => target.queueEntryId);
    const updated = await tx.queueEntry.updateMany({
      where: { id: { in: ids }, status: { in: ['WAITING', 'SCHEDULED'] } },
      data: { status: 'CANCELLED', updatedAt: now },
    });
    if (updated.count !== targets.length) {
      throw new Error(`B-06 Phase 1 并发变更：计划 ${targets.length} 行，实际更新 ${updated.count} 行；事务回滚`);
    }

    const auditInserted = await tx.auditLog.createMany({
      data: targets.map((target) => ({
        actorId: null,
        actorName: 'B-06 Phase 1 迁移脚本',
        actorRole: 'SYSTEM',
        action: 'ops.queue_cleanup',
        entityType: 'ExperimentApplication',
        entityId: target.applicationId,
        summary: `B-06 Phase 1 清理历史活动队列项：申请 ${target.applicationCode}（${target.applicationStatus}）的旧队列项置为 CANCELLED`,
        details: {
          queueEntryId: target.queueEntryId,
          previousQueueStatus: target.previousQueueStatus,
          newQueueStatus: 'CANCELLED',
          applicationCode: target.applicationCode,
          applicationStatus: target.applicationStatus,
          reason: 'B-06 Phase 1 historical queue cleanup',
        },
      })),
    });
    return { targetCount: targets.length, targets, updated: updated.count, auditInserted: auditInserted.count };
  });
}
