/**
 * Phase 2 / T2-19 起步：心跳超时 sweeper（设备级 LOST + 告警；不自动派发、不自动恢复）。
 *
 * 口径：以平台接收时钟判定（lastHeartbeatAt 由 M01 入站更新）。
 *  - 仅处理 connectivity=ONLINE、未阻断、lastHeartbeatAt 早于阈值（默认 15s，B03 默认假设）的设备；
 *  - 置 LOST + dispatchBlocked=true/blockReason=LOST，保留可用状态/占用（不释放资源）；
 *  - raiseAlert 去重（dedupeKey=link_lost:<deviceId>），不自动解除；
 *  - 后续由 R4 核实与领域处理器完成 RUN→INTERRUPTED / 资源 HELD（本文件为设备级第一步）。
 */
import type { Prisma, PrismaClient } from '../../generated/prisma/client';
import { raiseAlert } from '../lib/alerts';
import { nextDailyCode } from '../lib/ids';

export const LOST_HEARTBEAT_TIMEOUT_MS = 15_000;

export interface LinkSweeperOptions {
  now?: Date;
  timeoutMs?: number;
  /** 定向扫描（测试/单区运维） */
  deviceIds?: string[];
  /** 一次最多处理设备数 */
  limit?: number;
}

export interface LinkSweeperResult {
  scanned: number;
  markedLost: Array<{ deviceId: string; code: string; alertId: string }>;
  interruptedApplications: Array<{ applicationId: string; code: string; interruptionId: string }>;
}

/**
 * 设备 LOST 后的事务内领域投影（相当于系统触发 INTERRUPT）：
 * RUNNING 申请 → INTERRUPTED；RUN/步骤 → 待核实；预约/工位/共享区 → HELD；派发 → verificationRequired；
 * 创建 InterruptionRecord（PENDING_VERIFY）。非 RUNNING 申请不改（已中断/已结束不重复处理）。
 */
async function propagateLostToRunningApplication(
  tx: Prisma.TransactionClient,
  device: { id: string; code: string; name: string; currentApplicationId: string | null },
  now: Date,
  timeoutMs: number,
  result: LinkSweeperResult,
): Promise<{ applicationId: string; interruptionId: string } | null> {
  if (!device.currentApplicationId) return null;
  const appId = device.currentApplicationId;
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "experiment_application" WHERE id = ${appId} FOR UPDATE
  `;
  if (locked.length === 0) return null;
  const app = await tx.experimentApplication.findUnique({
    where: { id: appId },
    include: { run: true },
  });
  if (!app || app.status !== 'RUNNING' || !app.run) return null;
  const run = app.run;
  const reason = `设备 ${device.code}（${device.name}）超过 ${Math.round(timeoutMs / 1000)}s 无心跳（LOST）`;
  const runningStep = await tx.stepRecord.findFirst({
    where: { runId: run.id, status: 'RUNNING' },
    orderBy: [{ order: 'asc' }],
  });
  if (runningStep) {
    await tx.stepRecord.update({
      where: { id: runningStep.id },
      data: { status: 'WAITING_CONFIRM', result: `失联待核实：${reason}` },
    });
  }
  const ownedDevices = await tx.device.findMany({
    where: { currentApplicationId: app.id },
    select: { id: true, code: true, connectivity: true, dispatchBlocked: true, blockReason: true },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
  });
  for (const owned of ownedDevices) {
    if (owned.id === device.id) continue; // 已由 sweeper 置 LOST
    if (owned.connectivity === 'LOST') continue;
    if (owned.blockReason === 'MAINTENANCE' || owned.blockReason === 'DISABLED') continue;
    if (!owned.dispatchBlocked || owned.blockReason !== 'INTERRUPTED') {
      await tx.device.update({
        where: { id: owned.id },
        data: { dispatchBlocked: true, blockReason: 'INTERRUPTED' },
      });
    }
  }
  await tx.station.updateMany({
    where: { currentApplicationId: app.id },
    data: { status: 'HELD', holdReason: 'INTERRUPTED_LOST' },
  });
  await tx.sharedRegion.updateMany({
    where: { currentApplicationId: app.id },
    data: { status: 'HELD', holdReason: 'INTERRUPTED_LOST' },
  });
  await tx.resourceReservation.updateMany({
    where: { applicationId: app.id, status: { in: ['ACTIVE', 'RESERVED'] } },
    data: { status: 'HELD', heldAt: now },
  });
  await tx.dispatchTask.updateMany({
    where: { runId: run.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
    data: { verificationRequired: true },
  });
  await tx.experimentRun.update({
    where: { id: run.id },
    data: { status: 'INTERRUPTED', lastEventAt: now, lastEventReceivedAt: now },
  });
  await tx.experimentApplication.update({
    where: { id: app.id },
    data: { status: 'INTERRUPTED', statusUpdatedAt: now, version: { increment: 1 } },
  });
  const interruptionCode = await nextDailyCode(tx, 'INT', now);
  const interruption = await tx.interruptionRecord.create({
    data: {
      code: interruptionCode,
      runId: run.id,
      type: 'LINK_LOST',
      severity: 'HIGH',
      reason,
      status: 'PENDING_VERIFY',
      startedAt: now,
      handlerName: '系统失联检测',
      origin: 'SYSTEM_LINK_SWEEPER',
      resourceHoldFlag: true,
      alertDedupeKey: `link_lost:${device.id}`,
      lastKnownState: {
        runNo: run.runNo,
        applicationCode: app.code,
        step: runningStep ? `${runningStep.order} ${runningStep.name}` : null,
        source: 'link-sweeper',
      },
      affectedResources: ownedDevices.map((row) => ({ type: 'DEVICE', code: row.code, id: row.id })),
    },
  });
  result.interruptedApplications.push({ applicationId: app.id, code: app.code, interruptionId: interruption.id });
  return { applicationId: app.id, interruptionId: interruption.id };
}

export async function runLinkSweeper(
  db: PrismaClient,
  options: LinkSweeperOptions = {},
): Promise<LinkSweeperResult> {
  const now = options.now ?? new Date();
  const timeoutMs = options.timeoutMs ?? LOST_HEARTBEAT_TIMEOUT_MS;
  const cutoff = new Date(now.getTime() - timeoutMs);
  const result: LinkSweeperResult = { scanned: 0, markedLost: [], interruptedApplications: [] };

  const stale = await db.device.findMany({
    where: {
      ...(options.deviceIds ? { id: { in: options.deviceIds } } : {}),
      connectivity: 'ONLINE',
      dispatchBlocked: false,
      deletedAt: null,
      lastHeartbeatAt: { not: null, lt: cutoff },
    },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
    take: options.limit ?? 200,
    select: { id: true, code: true, name: true, linkId: true, currentApplicationId: true },
  });
  result.scanned = stale.length;
  if (stale.length === 0) return result;

  await db.$transaction(async (tx) => {
    for (const device of stale) {
      const updated = await tx.device.updateMany({
        where: {
          id: device.id,
          connectivity: 'ONLINE',
          dispatchBlocked: false,
          lastHeartbeatAt: { lt: cutoff },
        },
        data: {
          connectivity: 'LOST',
          dispatchBlocked: true,
          blockReason: 'LOST',
          blockedAt: now,
          blockedBy: 'system:link-sweeper',
        },
      });
      if (updated.count === 0) continue; // 并发中已被心跳/人工恢复或已处理
      if (device.linkId) {
        await tx.fieldLink.updateMany({
          where: { linkId: device.linkId },
          data: { state: 'DOWN' },
        });
      }
      const propagated = await propagateLostToRunningApplication(tx, device, now, timeoutMs, result);
      const alert = await raiseAlert(tx, {
        dedupeKey: `link_lost:${device.id}`,
        level: 'CRITICAL',
        title: `设备失联：${device.code}`,
        message: `设备 ${device.code}（${device.name}）超过 ${Math.round(timeoutMs / 1000)}s 无心跳；已阻断新派发并保留占用，等待 R4 核实恢复。`,
        source: 'SYSTEM',
        deviceId: device.id,
        applicationId: propagated?.applicationId ?? null,
        interruptionId: propagated?.interruptionId ?? null,
        now,
      });
      result.markedLost.push({ deviceId: device.id, code: device.code, alertId: alert.alert.id });
    }
  });
  return result;
}
