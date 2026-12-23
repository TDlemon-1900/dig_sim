import 'dotenv/config';
import { createPrismaClient } from '../src/db/prisma';
import { verifyAuditChainInDb } from '../src/services/audit-chain-verify';

const prisma = createPrismaClient();
try {
  const result = await verifyAuditChainInDb(prisma);
  console.log('[verify-audit-chain]', JSON.stringify(result));
  if (!result.valid) {
    console.error('[verify-audit-chain] INVALID: audit hash chain has not been fully backfilled or is broken.');
    process.exitCode = 1;
  }
} finally {
  await prisma.$disconnect();
}
