/**
 * B-06 Phase 3 共享区旧派生缓存清理：仅清旧缓存、不触碰预约/状态；审计 + 幂等 + expectedCount 防误改。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from '../../src/db/prisma';
import {
  applySharedCacheCleanup,
  planSharedCacheCleanup,
  SharedCacheCleanupCountMismatchError,
} from '../../src/services/b06-shared-cache-cleanup';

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

describeIfDb('B-06 Phase 3 共享区旧派生缓存清理', () => {
  let raw: ReturnType<typeof createPrismaClient>;
  let regionId = '';
  const regionCode = `TST-B06-SR-${Date.now()}`;

  beforeAll(async () => {
    raw = createPrismaClient();
    const area = await raw.labArea.findFirstOrThrow({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const region = await raw.sharedRegion.create({
      data: {
        code: regionCode,
        name: 'B06 Phase 3 缓存清理测试区域',
        labAreaId: area.id,
        status: 'MAINTENANCE',
        capacity: 2,
        occupantCount: 1,
        currentRunIds: ['stale-run-id'],
      },
    });
    regionId = region.id;
  });

  afterAll(async () => {
    if (raw && regionId) {
      await raw.auditLog.deleteMany({ where: { entityType: 'SharedRegion', entityId: regionId, action: 'ops.shared_cache_cleanup' } });
      await raw.sharedRegion.deleteMany({ where: { id: regionId } });
    }
    if (raw) await raw.$disconnect();
  });

  it('计划只命中非空旧缓存；expectedCount 不符不改；apply 清零 + 审计；二次执行幂等', async () => {
    const planned = await planSharedCacheCleanup(raw, { regionIds: [regionId] });
    expect(planned).toEqual([
      { regionId, code: regionCode, name: 'B06 Phase 3 缓存清理测试区域', occupantCount: 1, currentRunIds: ['stale-run-id'] },
    ]);
    await expect(applySharedCacheCleanup(raw, { regionIds: [regionId], expectedCount: 2 })).rejects.toBeInstanceOf(
      SharedCacheCleanupCountMismatchError,
    );
    const unchanged = await raw.sharedRegion.findUniqueOrThrow({ where: { id: regionId } });
    expect(unchanged.occupantCount).toBe(1);
    expect(unchanged.currentRunIds).toEqual(['stale-run-id']);

    const first = await applySharedCacheCleanup(raw, { regionIds: [regionId], expectedCount: 1 });
    expect(first).toMatchObject({ targetCount: 1, updated: 1, auditInserted: 1 });
    const region = await raw.sharedRegion.findUniqueOrThrow({ where: { id: regionId } });
    expect(region.occupantCount).toBe(0);
    expect(region.currentRunIds).toEqual([]);
    expect(region.status).toBe('MAINTENANCE');
    const audit = await raw.auditLog.findFirst({
      where: { entityType: 'SharedRegion', entityId: regionId, action: 'ops.shared_cache_cleanup' },
    });
    expect(audit).toBeTruthy();
    expect(audit?.details).toMatchObject({
      previousOccupantCount: 1,
      previousCurrentRunIds: ['stale-run-id'],
      newOccupantCount: 0,
      newCurrentRunIds: [],
    });

    const second = await applySharedCacheCleanup(raw, { regionIds: [regionId] });
    expect(second).toMatchObject({ targetCount: 0, updated: 0, auditInserted: 0 });
    expect(await raw.auditLog.count({ where: { entityType: 'SharedRegion', entityId: regionId, action: 'ops.shared_cache_cleanup' } })).toBe(1);
  });
});
