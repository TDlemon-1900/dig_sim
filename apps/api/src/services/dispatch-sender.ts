/**
 * Phase 2 / T2-21 起步：M04 派发发送器（Worker 调用）。
 * 选取 status=DISPATCHED、ackStatus=UNKNOWN、有设备/ dispatchKey 的 DispatchTask；
 * 以 sendLeaseUntil 租约 + 条件更新认领，避免多 Worker 重复发送、同键不重发（重试复用 dispatchKey）。
 * 发送后把 Port 的入站 M05 事件交给 ingestIf01Event 投影（RUNNING/FAILED）。
 * 真实 IF-01 传输/重试/超时由后续 Adapter/Worker 完成；当前提供 SimulatorIf01Adapter 联调路径与可测试 Port。
 */
import type { PrismaClient } from '../../generated/prisma/client';
import { raiseAlert } from '../lib/alerts';
import { ingestIf01Event } from './field-ingestion';
import type { If01DispatchCommand, If01InboundEvent, SimulatorIf01Adapter } from './if01/simulator';

export type DispatchPort = Pick<SimulatorIf01Adapter, 'sendDispatch'> & {
  drainInbound(): If01InboundEvent[];
};

export interface DispatchSenderOptions {
  now?: Date;
  limit?: number;
  leaseMs?: number;
  /** 发送租约次数上限：达到后转人工核实并告警（默认 5） */
  maxAttempts?: number;
  workerId?: string;
  /** 定向测试/运维：只处理指定任务 */
  taskIds?: string[];
}

export interface DispatchSenderResult {
  claimed: number;
  sent: number;
  accepted: number;
  rejected: number;
  unsent: number;
  failed: number;
  eventsProcessed: number;
  exhausted: number;
}

export async function dispatchPendingTasks(
  db: PrismaClient,
  port: DispatchPort,
  options: DispatchSenderOptions = {},
): Promise<DispatchSenderResult> {
  const now = options.now ?? new Date();
  const leaseMs = options.leaseMs ?? 30_000;
  const maxAttempts = options.maxAttempts ?? 5;
  const workerId = options.workerId ?? 'worker';
  const result: DispatchSenderResult = {
    claimed: 0,
    sent: 0,
    accepted: 0,
    rejected: 0,
    unsent: 0,
    failed: 0,
    eventsProcessed: 0,
    exhausted: 0,
  };
  const candidates = await db.dispatchTask.findMany({
    where: {
      action: 'DISPATCH',
      status: 'DISPATCHED',
      ackStatus: 'UNKNOWN',
      dispatchKey: { not: null },
      deviceId: { not: null },
      sendAttempts: { lt: maxAttempts },
      ...(options.taskIds ? { id: { in: options.taskIds } } : {}),
      OR: [{ sendLeaseUntil: null }, { sendLeaseUntil: { lt: now } }],
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: options.limit ?? 20,
    include: {
      run: { select: { runNo: true } },
      stepRecord: { select: { code: true } },
    },
  });

  for (const task of candidates) {
    const claimed = await db.dispatchTask.updateMany({
      where: {
        id: task.id,
        status: 'DISPATCHED',
        ackStatus: 'UNKNOWN',
        OR: [{ sendLeaseUntil: null }, { sendLeaseUntil: { lt: now } }],
      },
      data: {
        sendLeaseBy: workerId,
        sendLeaseUntil: new Date(now.getTime() + leaseMs),
        sendAttempts: { increment: 1 },
      },
    });
    if (claimed.count === 0) continue;
    result.claimed += 1;
    try {
      const command: If01DispatchCommand = {
        dispatchKey: task.dispatchKey!,
        runNo: task.run.runNo,
        stepKey: task.stepRecord?.code ?? task.stepRecordId ?? 'STEP',
        action: 'EXECUTE',
        target: { deviceId: task.deviceId! },
        params: (task.commandPayload ?? {}) as Record<string, unknown>,
      };
      const sent = port.sendDispatch(command);
      result.sent += 1;
      const inbound = port.drainInbound();
      for (const event of inbound) {
        const ingested = await ingestIf01Event(db, event, { receivedAt: now });
        if (ingested.status === 'DUPLICATE' || ingested.status === 'IGNORED') continue;
        result.eventsProcessed += 1;
        if (event.messageType === 'M05') {
          if (event.accepted) result.accepted += 1;
          else result.rejected += 1;
        }
      }
      if (!sent.ok && inbound.every((event) => event.messageType !== 'M05')) {
        result.unsent += 1;
        await db.dispatchTask.updateMany({
          where: { id: task.id, sendLeaseBy: workerId },
          data: { lastError: sent.reason ?? 'UNSENT', sendLeaseUntil: now },
        });
      }
    } catch (error) {
      result.failed += 1;
      await db.dispatchTask.updateMany({
        where: { id: task.id, sendLeaseBy: workerId },
        data: {
          lastError: error instanceof Error ? error.message : String(error),
          sendLeaseUntil: now,
        },
      });
    }
  }
  // 重试上限：租约到期仍无 M05 回执且已达上限 → 转人工核实（幂等，仅一次）并告警
  const exhaustedTasks = await db.dispatchTask.findMany({
    where: {
      action: 'DISPATCH',
      status: 'DISPATCHED',
      ackStatus: 'UNKNOWN',
      dispatchKey: { not: null },
      deviceId: { not: null },
      sendAttempts: { gte: maxAttempts },
      verificationRequired: false,
      OR: [{ sendLeaseUntil: null }, { sendLeaseUntil: { lt: now } }],
      ...(options.taskIds ? { id: { in: options.taskIds } } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: options.limit ?? 20,
    include: { run: { select: { applicationId: true } } },
  });
  for (const task of exhaustedTasks) {
    const handled = await db.$transaction(async (tx) => {
      const updated = await tx.dispatchTask.updateMany({
        where: {
          id: task.id,
          status: 'DISPATCHED',
          ackStatus: 'UNKNOWN',
          sendAttempts: { gte: maxAttempts },
          verificationRequired: false,
        },
        data: { verificationRequired: true, lastError: 'SEND_RETRY_EXHAUSTED' },
      });
      if (updated.count === 0) return false;
      await raiseAlert(tx, {
        dedupeKey: `dispatch_retry_exhausted:${task.id}`,
        level: 'HIGH',
        title: `派发重试耗尽：${task.taskNo}`,
        message: `任务 ${task.taskNo}（dispatchKey=${task.dispatchKey}）发送 ${task.sendAttempts} 次仍未收到 M05 回执；已标记待人工核实。`,
        source: 'SYSTEM',
        deviceId: task.deviceId,
        applicationId: task.run.applicationId,
        now,
      });
      return true;
    });
    if (handled) result.exhausted += 1;
  }
  return result;
}
