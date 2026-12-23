/**
 * Phase 2 / T2-36 起步：审计哈希链（纯函数，供未来 DB 触发器/回填脚本/校验命令共享口径）。
 *
 * 哈希输入（UTF-8 JSON 数组，键顺序固定）：
 *   [seq, prevHash, actorId, actorName, actorRole, action, entityType, entityId, summary,
 *    canonicalJson(details), createdAt(ISO)]
 * entryHash = sha256(above).hex；首条 prevHash = 空串（genesis）。
 * 注意：本文件尚未接入所有 auditLog.create（DB 触发器/历史回填仍待后续）；verifyAuditChain
 * 仅用于已有 seq/prevHash/entryHash 的记录集合。
 */
import { createHash } from 'node:crypto';

export interface AuditChainFields {
  seq: number;
  prevHash: string;
  entryHash: string;
  actorId: string | null;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
  details?: unknown;
  createdAt: string | Date;
}

export interface AuditChainBuildInput extends Omit<AuditChainFields, 'seq' | 'prevHash' | 'entryHash'> {}

export interface AuditChainVerifyResult {
  valid: boolean;
  checked: number;
  brokenAtSeq?: number;
  reason?: 'MISSING_SEQ' | 'SEQ_GAP' | 'PREV_HASH_MISMATCH' | 'ENTRY_HASH_MISMATCH';
}

export function canonicalAuditDetails(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalAuditDetails).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalAuditDetails(obj[key])}`)
    .join(',')}}`;
}

export function computeAuditEntryHash(
  entry: Omit<AuditChainFields, 'entryHash'>,
): string {
  const createdAt = entry.createdAt instanceof Date ? entry.createdAt.toISOString() : entry.createdAt;
  const payload = JSON.stringify([
    entry.seq,
    entry.prevHash,
    entry.actorId,
    entry.actorName,
    entry.actorRole,
    entry.action,
    entry.entityType,
    entry.entityId,
    entry.summary,
    canonicalAuditDetails(entry.details),
    createdAt,
  ]);
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

/** 从给定日志（按调用方顺序）生成 seq/prevHash/entryHash，用于回填/测试夹具 */
export function buildAuditChain(
  entries: AuditChainBuildInput[],
  genesisHash = '',
): AuditChainFields[] {
  let prevHash = genesisHash;
  return entries.map((entry, index) => {
    const base = { ...entry, seq: index + 1, prevHash };
    const entryHash = computeAuditEntryHash(base);
    prevHash = entryHash;
    return { ...base, entryHash };
  });
}

/**
 * 校验 seq 从 1 连续递增、prevHash 串联、entryHash 与内容一致。
 * 允许传入 expectedStartSeq（分页校验）；未提供时要求从 1 开始。
 */
export function verifyAuditChain(
  records: AuditChainFields[],
  options: { genesisHash?: string; expectedStartSeq?: number } = {},
): AuditChainVerifyResult {
  const sorted = [...records].sort((a, b) => a.seq - b.seq);
  let prevHash = options.genesisHash ?? '';
  let expectedSeq = options.expectedStartSeq ?? 1;
  for (const record of sorted) {
    if (!Number.isInteger(record.seq)) return { valid: false, checked: 0, reason: 'MISSING_SEQ' };
    if (record.seq !== expectedSeq) {
      return { valid: false, checked: expectedSeq - 1, brokenAtSeq: record.seq, reason: 'SEQ_GAP' };
    }
    if (record.prevHash !== prevHash) {
      return { valid: false, checked: expectedSeq - 1, brokenAtSeq: record.seq, reason: 'PREV_HASH_MISMATCH' };
    }
    if (computeAuditEntryHash(record) !== record.entryHash) {
      return { valid: false, checked: expectedSeq - 1, brokenAtSeq: record.seq, reason: 'ENTRY_HASH_MISMATCH' };
    }
    prevHash = record.entryHash;
    expectedSeq += 1;
  }
  return { valid: true, checked: sorted.length };
}
