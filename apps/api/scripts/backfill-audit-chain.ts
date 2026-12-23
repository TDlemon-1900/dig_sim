import 'dotenv/config';
import { createPrismaClient } from '../src/db/prisma';
import { processAuditChain } from '../src/services/audit-chain-worker';

const prisma = createPrismaClient();
let processed = 0;
let lastSeq = 0;
try {
  for (let batch = 0; batch < 1000; batch += 1) {
    const result = await processAuditChain(prisma, { limit: 500 });
    processed += result.processed;
    lastSeq = result.lastSeq;
    if (result.processed === 0) break;
  }
  console.log(`[backfill-audit-chain] processed=${processed} lastSeq=${lastSeq}`);
} finally {
  await prisma.$disconnect();
}
