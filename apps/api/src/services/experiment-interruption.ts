/**
 * Phase 2 / T2-19 + T2-22：运行中申请的系统性中断通用领域事务。
 * 调用方必须已在事务内；行锁 application；仅当 RUNNING 且已有 run 时生效（幂等/非 RUNNING 返回 null）。
 * 动作：RUN/申请→INTERRUPTED；步骤（可选）→WAITING_CONFIRM；预约/工位/共享区→HELD；
 * 活动派发→verificationRequired；占用设备→dispatchBlocked INTERRUPTED（保留 LOST/维护阻断）；
 * 创建 InterruptionRecord（PENDING_VERIFY）。告警由调用方 raiseAlert（带 applicationId/interruptionId）。
 */
import type { Prisma } from '../../generated/prisma/client';
import { nextDailyCode } from '../lib/ids';
import { loadApplicationLiveResourceIds } from './resource-occupancy';

export interface InterruptRunningApplicationInput {
  applicationId: string;
  now: Date;
  /** 中断类型（InterruptionRecord.type） */
  type: string;
  reason: string;
  origin: string;
  handlerName: string;
  alertDedupeKey?: string | null;
  /** 已经由调用方置为 LOST 的设备，不变更其阻断原因 */
  skipBlockDeviceId?: string | null;
  /** 设备级 LOST 时保留原阻断；其它情况下设备阻断原因统一为 INTERRUPTED */
  holdReason: string;
  /** 若为 true：把当前 RUNNING 步骤置 WAITING_CONFIRM（失联/外部中断）；步骤失败场景已由调用方置 FAILED */
  updateRunningStep: boolean;
  stepRemark?: string;
  source: string;
}

export interface InterruptedApplication {
  applicationId: string;
  code: string;
  interruptionId: string;
  runId: string;
}

export async function interruptRunningApplication(
  tx: Prisma.TransactionClient,
  input: InterruptRunningApplicationInput,
): Promise<InterruptedApplication | null> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "experiment_application" WHERE id = ${input.applicationId} FOR UPDATE
  `;
  if (locked.length === 0) return null;
  const app = await tx.experimentApplication.findUnique({
    where: { id: input.applicationId },
    include: { run: true },
  });
  if (!app || app.status !== 'RUNNING' || !app.run) return null;
  const run = app.run;
  const now = input.now;

  const runningStep = await tx.stepRecord.findFirst({
    where: { runId: run.id, status: 'RUNNING' },
    orderBy: [{ order: 'asc' }],
  });
  if (runningStep && input.updateRunningStep) {
    await tx.stepRecord.update({
      where: { id: runningStep.id },
      data: { status: 'WAITING_CONFIRM', result: input.stepRemark ?? input.reason },
    });
  }
  // B-06 Phase 3：本申请占用资源从 ACTIVE/HELD 预约派生，不依赖 currentApplicationId 投影。
  const liveIds = await loadApplicationLiveResourceIds(tx, app.id);
  const ownedDevices = await tx.device.findMany({
    where: { id: { in: liveIds.deviceIds } },
    select: { id: true, code: true, connectivity: true, dispatchBlocked: true, blockReason: true },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
  });
  for (const owned of ownedDevices) {
    if (input.skipBlockDeviceId && owned.id === input.skipBlockDeviceId) continue;
    if (owned.connectivity === 'LOST') continue;
    if (
      owned.blockReason === 'MAINTENANCE' ||
      owned.blockReason === 'DISABLED' ||
      owned.blockReason === 'SAFETY_INTERLOCK' ||
      owned.blockReason === 'MANUAL_TAKEOVER'
    ) {
      // 保留更具体的安全阻断原因；恢复须由 R4 recovery-confirm 确认
      continue;
    }
    if (!owned.dispatchBlocked || owned.blockReason !== 'INTERRUPTED') {
      await tx.device.update({
        where: { id: owned.id },
        data: { dispatchBlocked: true, blockReason: 'INTERRUPTED' },
      });
    }
  }
  await tx.station.updateMany({
    where: { id: { in: liveIds.stationIds } },
    data: { status: 'HELD', holdReason: input.holdReason },
  });
  await tx.sharedRegion.updateMany({
    where: { id: { in: liveIds.regionIds } },
    data: { status: 'HELD', holdReason: input.holdReason },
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
      type: input.type,
      severity: 'HIGH',
      reason: input.reason,
      status: 'PENDING_VERIFY',
      startedAt: now,
      handlerName: input.handlerName,
      origin: input.origin,
      resourceHoldFlag: true,
      alertDedupeKey: input.alertDedupeKey ?? null,
      lastKnownState: {
        runNo: run.runNo,
        applicationCode: app.code,
        step: runningStep ? `${runningStep.order} ${runningStep.name}` : null,
        source: input.source,
      },
      affectedResources: ownedDevices.map((row) => ({ type: 'DEVICE', code: row.code, id: row.id })),
    },
  });
  return { applicationId: app.id, code: app.code, interruptionId: interruption.id, runId: run.id };
}
