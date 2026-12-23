/**
 * Phase 2 / T2-36：审计哈希链异步追加/历史回填 Worker。
 *
 * 采用「先插入审计、Worker 再按 createdAt/id 顺序追加哈希」的模型（避免在业务事务里抢链头锁）：
 *  - 事务内 pg_advisory_xact_lock 串行链追加；
 *  - 选 audit_log.seq IS NULL 的最早记录，按 lib/audit-chain 的 canonical 哈希口径计算
 *    seq/prevHash/entryHash；更新 audit_chain_head.lastSeq/lastHash；
 *  - 每次最多 limit 条（默认 200）；Worker tick 周期调用即可自动历史回填。
 * 注：本模型与 DB 触发器互斥（若后续启用触发器需停用本 Worker）。
 */
import type { PrismaClient } from '../../generated/prisma/client';
import { computeAuditEntryHash } from '../lib/audit-chain';

export interface AuditChainWorkerResult {
  processed: number;
  lastSeq: number;
  lastHash: string;
}

export async function processAuditChain(
  db: PrismaClient,
  options: { limit?: number } = {},
): Promise<AuditChainWorkerResult> {
  const limit = Math.max(1, Math.min(1000, options.limit ?? 200));
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(72619365)`;
    let head = await tx.auditChainHead.findUnique({ where: { chainId: 'default' } });
    if (!head) {
      head = await tx.auditChainHead.create({
        data: { chainId: 'default', lastSeq: 0, lastHash: '' },
      });
    }
    let lastSeq = head.lastSeq;
    let lastHash = head.lastHash;
    const rows = await tx.auditLog.findMany({
      where: { seq: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    for (const row of rows) {
      const seq = lastSeq + 1;
      const entryHash = computeAuditEntryHash({
        seq,
        prevHash: lastHash,
        actorId: row.actorId,
        actorName: row.actorName,
        actorRole: row.actorRole,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        summary: row.summary,
        details: row.details ?? undefined,
        createdAt: row.createdAt,
      });
      await tx.auditLog.update({
        where: { id: row.id },
        data: { seq, prevHash: lastHash, entryHash },
      });
      lastSeq = seq;
      lastHash = entryHash;
    }
    if (rows.length > 0) {
      await tx.auditChainHead.update({
        where: { chainId: 'default' },
        data: { lastSeq, lastHash },
      });
    }
    return { processed: rows.length, lastSeq, lastHash };
  });
}
