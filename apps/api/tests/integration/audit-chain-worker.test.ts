/**
 * T2-36：异步审计链 Worker 的单元/集成最小验证（历史回填一条最老测试记录）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from '../../src/db/prisma';
import { computeAuditEntryHash } from '../../src/lib/audit-chain';
import { processAuditChain } from '../../src/services/audit-chain-worker';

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

describeIfDb('T2-36 audit chain worker（异步追加/历史回填）', () => {
  let raw: ReturnType<typeof createPrismaClient>;
  let auditId = '';
  let beforeHead: { chainId: string; lastSeq: number; lastHash: string } | null = null;

  beforeAll(async () => {
    raw = createPrismaClient();
    beforeHead = await raw.auditChainHead.findUnique({ where: { chainId: 'default' } });
  });

  afterAll(async () => {
    if (raw) {
      if (auditId) await raw.auditLog.deleteMany({ where: { id: auditId } });
      // 恢复链头，避免本测试的临时链污染后续（测试会清理审计行）
      if (beforeHead) {
        await raw.auditChainHead.update({
          where: { chainId: 'default' },
          data: { lastSeq: beforeHead.lastSeq, lastHash: beforeHead.lastHash },
        });
      } else {
        await raw.auditChainHead.deleteMany({ where: { chainId: 'default' } });
      }
      await raw.$disconnect();
    }
  });

  it('最老的未链化审计行被追加：seq=头+1、prevHash=头 lastHash、entryHash 与 canonical 口径一致', async () => {
    const row = await raw.auditLog.create({
      data: {
        actorId: null,
        actorName: '自动化测试-审计链',
        actorRole: 'TEST',
        action: 'test.audit.chain',
        entityType: 'TestEntity',
        entityId: suffix,
        summary: `审计链 worker 测试 ${suffix}`,
        details: { b: 2, a: 1 },
        createdAt: new Date('2000-01-01T00:00:00.000Z'),
      },
    });
    auditId = row.id;
    const result = await processAuditChain(raw, { limit: 1 });
    expect(result.processed).toBe(1);
    const after = await raw.auditLog.findUniqueOrThrow({ where: { id: auditId } });
    expect(after.seq).toBe((beforeHead?.lastSeq ?? 0) + 1);
    expect(after.prevHash).toBe(beforeHead?.lastHash ?? '');
    const expected = computeAuditEntryHash({
      seq: after.seq!,
      prevHash: after.prevHash!,
      actorId: after.actorId,
      actorName: after.actorName,
      actorRole: after.actorRole,
      action: after.action,
      entityType: after.entityType,
      entityId: after.entityId,
      summary: after.summary,
      details: after.details ?? undefined,
      createdAt: after.createdAt,
    });
    expect(after.entryHash).toBe(expected);
    const head = await raw.auditChainHead.findUniqueOrThrow({ where: { chainId: 'default' } });
    expect(head.lastSeq).toBe(after.seq);
    expect(head.lastHash).toBe(after.entryHash);
  });
});
