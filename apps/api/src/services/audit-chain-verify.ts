/**
 * Phase 2 / T2-36：校验当前数据库审计哈希链完整性（只读）。
 * - 有 seq IS NULL 的未链化行 → 无效（UNHASHED_ROWS，提示先运行审计链 Worker）；
 * - 读取所有已链化 audit_log（seq 升序）→ 复用 verifyAuditChain；
 * - 校验 audit_chain_head 的 lastSeq/lastHash 与最后一条一致。
 */
import type { PrismaClient } from '../../generated/prisma/client';
import { verifyAuditChain, type AuditChainFields } from '../lib/audit-chain';

export interface AuditChainDbVerification {
  valid: boolean;
  total: number;
  hashed: number;
  unhashed: number;
  checked: number;
  brokenAtSeq?: number;
  chainReason?: string;
  headOk: boolean;
  reason?: 'UNHASHED_ROWS' | 'HEAD_MISMATCH' | string;
}

export async function verifyAuditChainInDb(
  db: Pick<PrismaClient, 'auditLog' | 'auditChainHead'>,
): Promise<AuditChainDbVerification> {
  const [head, total, unhashed, rows] = await Promise.all([
    db.auditChainHead.findUnique({ where: { chainId: 'default' } }),
    db.auditLog.count(),
    db.auditLog.count({ where: { seq: null } }),
    db.auditLog.findMany({
      where: { seq: { not: null } },
      orderBy: [{ seq: 'asc' }],
      select: {
        seq: true,
        prevHash: true,
        entryHash: true,
        actorId: true,
        actorName: true,
        actorRole: true,
        action: true,
        entityType: true,
        entityId: true,
        summary: true,
        details: true,
        createdAt: true,
      },
    }),
  ]);
  const fields: AuditChainFields[] = rows
    .filter((row) => row.seq !== null)
    .map((row) => ({
      seq: row.seq as number,
      prevHash: row.prevHash ?? '',
      entryHash: row.entryHash ?? '',
      actorId: row.actorId,
      actorName: row.actorName,
      actorRole: row.actorRole,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      summary: row.summary,
      details: row.details ?? undefined,
      createdAt: row.createdAt,
    }));
  const chain = verifyAuditChain(fields);
  const last = fields.at(-1);
  const headOk = head
    ? head.lastSeq === (last?.seq ?? 0) && head.lastHash === (last?.entryHash ?? '')
    : fields.length === 0;
  let reason: string | undefined;
  if (unhashed > 0) reason = 'UNHASHED_ROWS';
  else if (!chain.valid) reason = chain.reason;
  else if (!headOk) reason = 'HEAD_MISMATCH';
  return {
    valid: unhashed === 0 && chain.valid && headOk,
    total,
    hashed: fields.length,
    unhashed,
    checked: chain.checked,
    ...(chain.brokenAtSeq !== undefined ? { brokenAtSeq: chain.brokenAtSeq } : {}),
    ...(chain.reason ? { chainReason: chain.reason } : {}),
    headOk,
    ...(reason ? { reason } : {}),
  };
}
