/**
 * B-06 Phase 3：清理共享区旧派生缓存（occupantCount / currentRunIds）。
 * Phase 3 起这两个字段不再由业务写入；占用/run 集合以 ACTIVE/HELD 预约为权威。
 * - plan：只读找出仍含非空旧缓存的 SharedRegion；
 * - apply：单事务清零 + 写 audit_log（ops.shared_cache_cleanup），可重入。
 */
import type { Db } from '../db/prisma';

export interface SharedCacheCleanupTarget {
  regionId: string;
  code: string;
  name: string;
  occupantCount: number;
  currentRunIds: string[];
}

export interface SharedCacheCleanupResult {
  targetCount: number;
  targets: SharedCacheCleanupTarget[];
  updated: number;
  auditInserted: number;
}

export class SharedCacheCleanupCountMismatchError extends Error {
  constructor(
    public readonly expected: number,
    public readonly actual: number,
  ) {
    super(`B-06 Phase 3 共享区缓存目标数量不匹配：expected=${expected}, actual=${actual}；未做任何修改`);
    this.name = 'SharedCacheCleanupCountMismatchError';
  }
}

function toTarget(region: {
  id: string;
  code: string;
  name: string;
  occupantCount: number;
  currentRunIds: unknown;
}): SharedCacheCleanupTarget | null {
  const runIds = Array.isArray(region.currentRunIds)
    ? region.currentRunIds.filter((id): id is string => typeof id === 'string')
    : [];
  if (region.occupantCount === 0 && runIds.length === 0) return null;
  return { regionId: region.id, code: region.code, name: region.name, occupantCount: region.occupantCount, currentRunIds: runIds };
}

async function loadTargets(db: Pick<Db, 'sharedRegion'>, regionIds?: string[]): Promise<SharedCacheCleanupTarget[]> {
  const regions = await db.sharedRegion.findMany({
    where: {
      deletedAt: null,
      ...(regionIds && regionIds.length > 0 ? { id: { in: regionIds } } : {}),
    },
    select: { id: true, code: true, name: true, occupantCount: true, currentRunIds: true },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
  });
  return regions.map(toTarget).filter((target): target is SharedCacheCleanupTarget => target !== null);
}

export async function planSharedCacheCleanup(
  db: Pick<Db, 'sharedRegion'>,
  options: { regionIds?: string[] } = {},
): Promise<SharedCacheCleanupTarget[]> {
  return loadTargets(db, options.regionIds);
}

export async function applySharedCacheCleanup(
  db: Db,
  options: { expectedCount?: number; regionIds?: string[] } = {},
): Promise<SharedCacheCleanupResult> {
  return db.$transaction(async (tx) => {
    const targets = await loadTargets(tx, options.regionIds);
    if (options.expectedCount !== undefined && targets.length !== options.expectedCount) {
      throw new SharedCacheCleanupCountMismatchError(options.expectedCount, targets.length);
    }
    if (targets.length === 0) return { targetCount: 0, targets: [], updated: 0, auditInserted: 0 };

    const ids = targets.map((target) => target.regionId);
    const updated = await tx.sharedRegion.updateMany({
      where: { id: { in: ids } },
      data: { occupantCount: 0, currentRunIds: [] },
    });
    if (updated.count !== targets.length) {
      throw new Error(`B-06 Phase 3 共享区缓存并发变更：计划 ${targets.length} 行，实际更新 ${updated.count} 行；事务回滚`);
    }
    const auditInserted = await tx.auditLog.createMany({
      data: targets.map((target) => ({
        actorId: null,
        actorName: 'B-06 Phase 3 迁移脚本',
        actorRole: 'SYSTEM',
        action: 'ops.shared_cache_cleanup',
        entityType: 'SharedRegion',
        entityId: target.regionId,
        summary: `B-06 Phase 3 清理共享区旧派生缓存：${target.code}（${target.name}）occupantCount/currentRunIds 置空`,
        details: {
          previousOccupantCount: target.occupantCount,
          previousCurrentRunIds: target.currentRunIds,
          newOccupantCount: 0,
          newCurrentRunIds: [],
          reason: 'B-06 Phase 3 deprecated shared region cache cleanup',
        },
      })),
    });
    return { targetCount: targets.length, targets, updated: updated.count, auditInserted: auditInserted.count };
  });
}
