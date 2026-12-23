/**
 * Phase 2 Worker（v1）：周期执行 Scheduler tick。
 * DB-first：pg_advisory_xact_lock 保证同区串行；所有状态/预约/审计在事务内落库。
 * 默认 tick 5s（WORKER_TICK_MS 可配）；AUTO_START 默认关闭（当前只做 PENDING→SCHEDULED）。
 * 启动方式：pnpm --filter @lab/worker dev / start（cwd=apps/worker）。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
try {
  // 复用 apps/api/.env（本机开发）；容器/生产可通过环境变量覆盖
  process.loadEnvFile(path.resolve(here, '../../api/.env'));
} catch {
  // 环境变量已由外部提供时忽略
}

const [{ createPrismaClient }, { runSchedulerTick }, { processSchedulingOutbox }] = await Promise.all([
  import('../../api/src/db/prisma.ts'),
  import('../../api/src/services/scheduler.ts'),
  import('../../api/src/lib/outbox.ts'),
]);

const tickMs = Number(process.env['WORKER_TICK_MS'] ?? 5000);
const prisma = createPrismaClient();

let running = false;
let stopping = false;
let timer: NodeJS.Timeout | undefined;

async function tick(): Promise<void> {
  if (running || stopping) return;
  running = true;
  try {
    const result = await runSchedulerTick(prisma);
    const outbox = await processSchedulingOutbox(prisma);
    if (result.scheduled.length > 0 || result.waiting > 0 || outbox.processed > 0) {
      console.log(
        `[worker] scheduler tick: areas=${result.areas} scanned=${result.scanned} scheduled=${result.scheduled.length} waiting=${result.waiting} skipped=${result.skipped} outbox=${outbox.processed}/${outbox.published}/${outbox.failed}`,
      );
    }
  } catch (error) {
    console.error('[worker] scheduler tick failed', error);
  } finally {
    running = false;
  }
}

async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  if (timer) clearInterval(timer);
  console.log(`[worker] ${signal} received, closing...`);
  await prisma.$disconnect();
  process.exit(0);
}

console.log(`[worker] Phase 2 scheduler worker started (tick=${tickMs}ms)`);
await tick();
timer = setInterval(() => void tick(), tickMs);
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
