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

const [
  { createPrismaClient },
  { runSchedulerTick },
  { processSchedulingOutbox },
  { dispatchPendingTasks },
  { SimulatorIf01Adapter },
  { purgeExpiredSessionArtifacts },
  { processAuditChain },
  { runLinkSweeper },
  { expireAccessTickets },
] = await Promise.all([
  import('../../api/src/db/prisma.ts'),
  import('../../api/src/services/scheduler.ts'),
  import('../../api/src/lib/outbox.ts'),
  import('../../api/src/services/dispatch-sender.ts'),
  import('../../api/src/services/if01/simulator.ts'),
  import('../../api/src/services/session-cleanup.ts'),
  import('../../api/src/services/audit-chain-worker.ts'),
  import('../../api/src/services/link-sweeper.ts'),
  import('../../api/src/services/ticket-expiry.ts'),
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
    if (process.env['WORKER_LINK_SWEEP'] !== '0') {
      // 心跳超时 sweeper：默认开启；WORKER_LINK_SWEEP=0 可临时关闭（联调/维护）
      const sweep = await runLinkSweeper(prisma);
      if (sweep.markedLost.length > 0) {
        console.log(
          `[worker] link sweep: markedLost=${sweep.markedLost.length} interruptedApps=${sweep.interruptedApplications.length}`,
        );
      }
    }
    const cleanup = await purgeExpiredSessionArtifacts(prisma);
    if (cleanup.deletedSessions > 0 || cleanup.deletedIdempotencyRecords > 0) {
      console.log(
        `[worker] session cleanup: sessions=${cleanup.deletedSessions} idempotency=${cleanup.deletedIdempotencyRecords}`,
      );
    }
    const ticketExpiry = await expireAccessTickets(prisma);
    if (ticketExpiry.expired > 0) {
      console.log(
        `[worker] ticket expiry: expired=${ticketExpiry.expired} revokedSessions=${ticketExpiry.revokedSessions}`,
      );
    }
    const auditChain = await processAuditChain(prisma);
    if (auditChain.processed > 0) {
      console.log(
        `[worker] audit chain append: processed=${auditChain.processed} lastSeq=${auditChain.lastSeq}`,
      );
    }
    if (result.scheduled.length > 0 || result.waiting > 0 || outbox.processed > 0) {
      console.log(
        `[worker] scheduler tick: areas=${result.areas} scanned=${result.scanned} scheduled=${result.scheduled.length} waiting=${result.waiting} skipped=${result.skipped} outbox=${outbox.processed}/${outbox.published}/${outbox.failed}`,
      );
    }
    if (process.env['WORKER_IF01_SIMULATOR'] === '1') {
      // 本地联调模拟器：默认关闭；仅显式开启时用内存模拟器发送 M04 并处理 M05 回执
      const devices = await prisma.device.findMany({
        where: { deletedAt: null },
        select: { id: true, linkId: true, connectivity: true },
      });
      const simulator = new SimulatorIf01Adapter({
        devices: devices.map((device) => ({
          deviceId: device.id,
          ...(device.linkId ? { linkId: device.linkId } : {}),
          state:
            device.connectivity === 'ONLINE'
              ? ('ONLINE' as const)
              : device.connectivity === 'LOST'
                ? ('LOST' as const)
                : ('OFFLINE' as const),
        })),
      });
      const send = await dispatchPendingTasks(prisma, simulator, { workerId: 'worker' });
      if (send.claimed > 0 || send.exhausted > 0) {
        console.log(
          `[worker] IF-01 simulator dispatch: claimed=${send.claimed} sent=${send.sent} accepted=${send.accepted} rejected=${send.rejected} failed=${send.failed} exhausted=${send.exhausted}`,
        );
      }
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
