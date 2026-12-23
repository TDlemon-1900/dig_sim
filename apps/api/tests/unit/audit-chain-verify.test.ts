/**
 * T2-36：DB 审计链校验服务（用内存桩验证判断逻辑）。
 */
import { describe, expect, it } from 'vitest';
import { buildAuditChain, type AuditChainFields } from '../../src/lib/audit-chain';
import { verifyAuditChainInDb } from '../../src/services/audit-chain-verify';

function rows(): AuditChainFields[] {
  return buildAuditChain([
    {
      actorId: 'u1',
      actorName: '测试员',
      actorRole: 'OPERATOR',
      action: 'test.a',
      entityType: 'Test',
      entityId: 'e1',
      summary: 'a',
      details: null,
      createdAt: '2026-12-23T02:00:00.000Z',
    },
    {
      actorId: 'u1',
      actorName: '测试员',
      actorRole: 'OPERATOR',
      action: 'test.b',
      entityType: 'Test',
      entityId: 'e2',
      summary: 'b',
      details: { a: 1, b: 2 },
      createdAt: '2026-12-23T02:00:01.000Z',
    },
  ]);
}

function fakeDb(input: { fields: AuditChainFields[]; unhashed?: number; head?: { lastSeq: number; lastHash: string } | null }) {
  return {
    auditLog: {
      count: async (args?: { where?: { seq?: null } }) =>
        args?.where?.seq === null ? (input.unhashed ?? 0) : input.fields.length + (input.unhashed ?? 0),
      findMany: async () => input.fields,
    },
    auditChainHead: { findUnique: async () => input.head ?? null },
  } as unknown as Parameters<typeof verifyAuditChainInDb>[0];
}

describe('T2-36 verifyAuditChainInDb', () => {
  it('完整链、链头一致 → valid', async () => {
    const fields = rows();
    const last = fields.at(-1)!;
    const result = await verifyAuditChainInDb(
      fakeDb({ fields, head: { lastSeq: last.seq, lastHash: last.entryHash } }),
    );
    expect(result).toMatchObject({ valid: true, total: 2, hashed: 2, unhashed: 0, checked: 2, headOk: true });
  });

  it('存在未链化行 → UNHASHED_ROWS（即使已链化部分有效）', async () => {
    const fields = rows();
    const last = fields.at(-1)!;
    const result = await verifyAuditChainInDb(
      fakeDb({ fields, unhashed: 3, head: { lastSeq: last.seq, lastHash: last.entryHash } }),
    );
    expect(result).toMatchObject({ valid: false, unhashed: 3, reason: 'UNHASHED_ROWS' });
  });

  it('篡改内容 → 链校验失败；链头不一致 → HEAD_MISMATCH', async () => {
    const fields = rows();
    const tampered = fields.map((row, index) =>
      index === 1 ? { ...row, summary: '被篡改' } : row,
    );
    const last = fields.at(-1)!;
    const tamperedResult = await verifyAuditChainInDb(
      fakeDb({ fields: tampered, head: { lastSeq: last.seq, lastHash: last.entryHash } }),
    );
    expect(tamperedResult.valid).toBe(false);
    expect(tamperedResult.chainReason).toBe('ENTRY_HASH_MISMATCH');
    expect(tamperedResult.brokenAtSeq).toBe(2);

    const badHead = await verifyAuditChainInDb(
      fakeDb({ fields, head: { lastSeq: last.seq + 1, lastHash: last.entryHash } }),
    );
    expect(badHead.valid).toBe(false);
    expect(badHead.reason).toBe('HEAD_MISMATCH');
    expect(badHead.headOk).toBe(false);
  });
});
