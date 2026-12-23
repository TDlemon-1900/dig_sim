/**
 * B-06 Phase 1 清理服务：预检、expectedCount 防误改、单事务更新+审计、幂等。
 * 测试临时申请只用于队列项，不创建 Run/预约；afterAll 清理测试数据（含本次审计行）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from '../../src/db/prisma';
import {
  applyQueueCleanup,
  planQueueCleanup,
  QueueCleanupCountMismatchError,
} from '../../src/services/b06-queue-cleanup';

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

describeIfDb('B-06 Phase 1 历史队列清理服务', () => {
  let raw: ReturnType<typeof createPrismaClient>;
  let tempAppId = '';
  const tempCode = `TST-B06-${Date.now()}`;

  beforeAll(async () => {
    raw = createPrismaClient();
    const source = await raw.experimentApplication.findFirstOrThrow({
      where: { status: 'RUNNING' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const {
      id: _id,
      code: _code,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      configSnapshot: _configSnapshot,
      ...clone
    } = source;
    void _id;
    void _code;
    void _createdAt;
    void _updatedAt;
    void _configSnapshot;
    const temp = await raw.experimentApplication.create({
      data: {
        ...clone,
        code: tempCode,
        name: 'B06 队列清理测试临时申请',
        status: 'RUNNING',
        waitReasonCode: null,
        waitReasonDetail: null,
        statusUpdatedAt: new Date(),
      },
    });
    tempAppId = temp.id;
    await raw.queueEntry.create({
      data: {
        applicationId: tempAppId,
        priority: temp.priority,
        status: 'WAITING',
        enqueuedAt: new Date(),
        waitReasonCode: 'PENDING_SCHEDULE',
        waitReasonDetail: '测试临时活动队列项',
      },
    });
  });

  afterAll(async () => {
    if (raw && tempAppId) {
      await raw.auditLog.deleteMany({ where: { entityId: tempAppId, action: 'ops.queue_cleanup' } });
      await raw.queueEntry.deleteMany({ where: { applicationId: tempAppId } });
      await raw.experimentApplication.deleteMany({ where: { id: tempAppId } });
    }
    if (raw) await raw.$disconnect();
  });

  it('只命中已离开排队阶段的活动队列项；expectedCount 不符时不修改；apply 写审计且可重入', async () => {
    const planned = await planQueueCleanup(raw, { applicationIds: [tempAppId] });
    expect(planned).toHaveLength(1);
    expect(planned[0]).toMatchObject({
      applicationCode: tempCode,
      applicationStatus: 'RUNNING',
      previousQueueStatus: 'WAITING',
    });

    await expect(planQueueCleanup(raw, { applicationIds: [tempAppId], expectedCount: 2 })).rejects.toBeInstanceOf(
      QueueCleanupCountMismatchError,
    );
    await expect(applyQueueCleanup(raw, { applicationIds: [tempAppId], expectedCount: 2 })).rejects.toBeInstanceOf(
      QueueCleanupCountMismatchError,
    );
    expect((await raw.queueEntry.findFirstOrThrow({ where: { applicationId: tempAppId } })).status).toBe('WAITING');

    const first = await applyQueueCleanup(raw, { applicationIds: [tempAppId], expectedCount: 1 });
    expect(first).toMatchObject({ targetCount: 1, updated: 1, auditInserted: 1 });
    expect(first.targets[0]).toMatchObject({ applicationCode: tempCode, previousQueueStatus: 'WAITING' });

    const queue = await raw.queueEntry.findFirstOrThrow({ where: { applicationId: tempAppId } });
    expect(queue.status).toBe('CANCELLED');
    const app = await raw.experimentApplication.findUniqueOrThrow({ where: { id: tempAppId } });
    expect(app.status).toBe('RUNNING');
    const audit = await raw.auditLog.findFirst({
      where: { entityId: tempAppId, action: 'ops.queue_cleanup' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    expect(audit).toBeTruthy();
    expect(audit?.actorName).toBe('B-06 Phase 1 迁移脚本');
    expect(audit?.actorRole).toBe('SYSTEM');
    expect(audit?.details).toMatchObject({
      queueEntryId: queue.id,
      previousQueueStatus: 'WAITING',
      newQueueStatus: 'CANCELLED',
      applicationCode: tempCode,
    });

    const second = await applyQueueCleanup(raw, { applicationIds: [tempAppId] });
    expect(second).toMatchObject({ targetCount: 0, updated: 0, auditInserted: 0 });
    expect(await raw.queueEntry.count({ where: { applicationId: tempAppId } })).toBe(1);
  });
});
