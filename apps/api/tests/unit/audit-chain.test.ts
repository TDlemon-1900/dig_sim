/**
 * T2-36 单元：审计哈希链纯函数（构建/校验/篡改检测）。
 */
import { describe, expect, it } from 'vitest';
import {
  buildAuditChain,
  computeAuditEntryHash,
  verifyAuditChain,
} from '../../src/lib/audit-chain';

function entries() {
  const base = {
    actorId: 'u-1',
    actorName: '测试员',
    actorRole: 'OPERATOR',
    entityType: 'ExperimentApplication',
    entityId: 'app-1',
    createdAt: '2026-12-23T02:00:00.000Z',
  };
  return [
    { ...base, action: 'app.create', summary: '创建申请', details: { b: 2, a: 1 } },
    { ...base, action: 'app.submit', summary: '提交申请', details: { status: 'PENDING' } },
    { ...base, action: 'app.schedule', summary: '排期', details: null },
  ];
}

describe('T2-36 audit hash chain（纯函数）', () => {
  it('构建 3 条链：seq 连续、prevHash 串联、entryHash 匹配 → valid', () => {
    const chain = buildAuditChain(entries());
    expect(chain.map((row) => row.seq)).toEqual([1, 2, 3]);
    expect(chain[0]!.prevHash).toBe('');
    expect(chain[1]!.prevHash).toBe(chain[0]!.entryHash);
    expect(chain[2]!.prevHash).toBe(chain[1]!.entryHash);
    expect(verifyAuditChain(chain)).toEqual({ valid: true, checked: 3 });
  });

  it('篡改 summary/details → ENTRY_HASH_MISMATCH；改动 prevHash → PREV_HASH_MISMATCH', () => {
    const chain = buildAuditChain(entries());
    const tamperedSummary = chain.map((row, index) =>
      index === 1 ? { ...row, summary: '被篡改的摘要' } : row,
    );
    expect(verifyAuditChain(tamperedSummary)).toMatchObject({
      valid: false,
      brokenAtSeq: 2,
      reason: 'ENTRY_HASH_MISMATCH',
    });
    const tamperedPrev = chain.map((row, index) =>
      index === 2 ? { ...row, prevHash: 'f'.repeat(64) } : row,
    );
    expect(verifyAuditChain(tamperedPrev)).toMatchObject({
      valid: false,
      brokenAtSeq: 3,
      reason: 'PREV_HASH_MISMATCH',
    });
  });

  it('删除中间记录 → SEQ_GAP；details 键顺序不影响哈希（规范化）', () => {
    const chain = buildAuditChain(entries());
    expect(verifyAuditChain([chain[0]!, chain[2]!])).toMatchObject({
      valid: false,
      brokenAtSeq: 3,
      reason: 'SEQ_GAP',
    });
    const a = computeAuditEntryHash({ ...chain[0]!, details: { b: 2, a: 1 } });
    const b = computeAuditEntryHash({ ...chain[0]!, details: { a: 1, b: 2 } });
    expect(a).toBe(b);
    expect(a).toBe(chain[0]!.entryHash);
  });
});
