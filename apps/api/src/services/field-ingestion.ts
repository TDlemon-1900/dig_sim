/**
 * Phase 2 / T2-18 起步：IF-01 入站事件 → FieldEvent + 设备/链路投影。
 *
 * 先落只追加 FieldEvent（eventId/messageId 幂等去重），再在事务内更新投影：
 *  - M01 heartbeat：Device.lastSeenAt/lastHeartbeatAt、connectivity=ONLINE；不自动清 dispatchBlocked（恢复须 R4）；
 *  - M02 device_status：更新已上报的 connectivity（不自动清除人工阻断）；
 *  - M12 link_status：upsert FieldLink 状态 UP/DOWN（仅链路投影）。
 * 其他消息（M05/M06/M09 等）返回 UNSUPPORTED，暂由后续任务（T2-21/22）处理。
 */
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '../../generated/prisma/client';
import { raiseAlert } from '../lib/alerts';
import { nextDailyCode } from '../lib/ids';
import type {
  If01DeviceStatusEvent,
  If01HeartbeatEvent,
  If01InboundEvent,
  If01LinkStatusEvent,
  If01HandoverConfirmEvent,
  If01ManualTakeoverEvent,
  If01SafetyInterlockEvent,
  If01StateSnapshotEvent,
  If01StepFeedbackEvent,
  If01StopAckEvent,
  If01TaskAcceptEvent,
} from './if01/simulator';
import { if01SnapshotChecksum } from './if01/simulator';
import { interruptRunningApplication } from './experiment-interruption';
import { loadResourceOccupancy } from './resource-occupancy';

const isHeartbeat = (event: If01InboundEvent): event is If01HeartbeatEvent => event.messageType === 'M01';
const isDeviceStatus = (event: If01InboundEvent): event is If01DeviceStatusEvent => event.messageType === 'M02';
const isLinkStatus = (event: If01InboundEvent): event is If01LinkStatusEvent => event.messageType === 'M12';

export interface FieldIngestResult {
  status: 'PROCESSED' | 'DUPLICATE' | 'UNSUPPORTED' | 'IGNORED' | 'REJECTED';
  messageType: string;
  eventRowId?: string;
  reason?: string;
}

const CONNECTIVITY = new Set(['ONLINE', 'OFFLINE', 'LOST']);

function eventIdOf(event: If01InboundEvent): string {
  return 'messageId' in event ? event.messageId : event.eventId;
}

function occurredAtOf(event: If01InboundEvent): Date {
  const iso = 'occurredAt' in event ? event.occurredAt : undefined;
  return iso ? new Date(iso) : new Date();
}

function payloadHash(event: If01InboundEvent): string {
  return createHash('sha256').update(JSON.stringify(event)).digest('hex');
}

export async function ingestIf01Event(
  db: PrismaClient,
  event: If01InboundEvent,
  options: { receivedAt?: Date } = {},
): Promise<FieldIngestResult> {
  const receivedAt = options.receivedAt ?? new Date();
  const eventId = eventIdOf(event);
  const messageType: string = event.messageType;

  if (event.messageType === 'M05') {
    return ingestTaskAccept(db, event, receivedAt);
  }
  if (event.messageType === 'M06') {
    return ingestStepFeedback(db, event, receivedAt);
  }
  if (event.messageType === 'M09') {
    return ingestStopAck(db, event, receivedAt);
  }
  if (event.messageType === 'M07') {
    return ingestHandoverConfirm(db, event, receivedAt);
  }
  if (event.messageType === 'M08') {
    return ingestManualTakeover(db, event, receivedAt);
  }
  if (event.messageType === 'M10') {
    return ingestSafetyInterlock(db, event, receivedAt);
  }
  if (event.messageType === 'M11') {
    return ingestStateSnapshot(db, event, receivedAt);
  }
  if (!isHeartbeat(event) && !isDeviceStatus(event) && !isLinkStatus(event)) {
    return { status: 'UNSUPPORTED', messageType, reason: 'HANDLER_NOT_IMPLEMENTED' };
  }

  const existing = await db.fieldEvent.findUnique({ where: { eventId } });
  if (existing) {
    return { status: 'DUPLICATE', messageType: event.messageType, eventRowId: existing.id };
  }

  let device:
    | {
        id: string;
        name: string;
        labAreaId: string;
        linkId: string | null;
      }
    | null = null;

  if (isHeartbeat(event) || isDeviceStatus(event)) {
    device = await db.device.findUnique({
      where: { id: event.deviceId },
      select: { id: true, name: true, labAreaId: true, linkId: true },
    });
    if (!device) {
      return { status: 'IGNORED', messageType: event.messageType, reason: 'UNKNOWN_DEVICE' };
    }
  } else {
    // M12 link_status：优先映射该链路上的第一台设备以取得 labAreaId
    device = await db.device.findFirst({
      where: { linkId: event.linkId },
      select: { id: true, name: true, labAreaId: true, linkId: true },
      orderBy: [{ code: 'asc' }, { id: 'asc' }],
    });
    if (!device) {
      return { status: 'IGNORED', messageType: event.messageType, reason: 'LINK_HAS_NO_DEVICE' };
    }
  }

  const eventType = isHeartbeat(event) ? 'HEARTBEAT' : isDeviceStatus(event) ? 'DEVICE_STATUS' : 'LINK_STATUS';
  const message = isHeartbeat(event)
    ? `heartbeat ${event.linkState} from ${event.deviceId}`
    : isDeviceStatus(event)
      ? `device_status ${event.deviceId} ${event.state.connectivity}/${event.state.availability}`
      : `link_status ${event.linkId} ${event.state}`;

  try {
    const row = await db.$transaction(async (tx) => {
      const created = await tx.fieldEvent.create({
        data: {
          eventId,
          sourceSystem: 'IF01_SIMULATOR',
          eventType,
          message,
          deviceId: device.id,
          deviceName: device.name,
          occurredAt: occurredAtOf(event),
          receivedAt,
          payload: event as unknown as Prisma.InputJsonValue,
          processedStatus: 'PROCESSED',
          messageType: event.messageType,
          schemaVersion: '1.0',
          correlationId: null,
          idempotencyKey: eventId,
          lateFlag: occurredAtOf(event).getTime() > receivedAt.getTime(),
          duplicateFlag: false,
          signatureStatus: null,
          payloadHash: payloadHash(event),
          processingResult: { status: 'PROJECTED', messageType: event.messageType },
        },
      });

      if (isHeartbeat(event)) {
        await tx.device.update({
          where: { id: device!.id },
          data: { lastSeenAt: receivedAt, lastHeartbeatAt: receivedAt, connectivity: 'ONLINE' },
        });
        if (device!.linkId) {
          await tx.fieldLink.updateMany({
            where: { linkId: device!.linkId },
            data: { lastSeenAt: receivedAt, state: 'UP' },
          });
        }
      } else if (isDeviceStatus(event)) {
        const connectivity = event.state.connectivity;
        await tx.device.update({
          where: { id: device!.id },
          data: {
            lastSeenAt: receivedAt,
            ...(CONNECTIVITY.has(connectivity) ? { connectivity } : {}),
          },
        });
      } else {
        const state = event.state === 'UP' ? 'UP' : 'DOWN';
        await tx.fieldLink.upsert({
          where: { linkId: event.linkId },
          update: { state, lastSeenAt: receivedAt },
          create: {
            linkId: event.linkId,
            labAreaId: device!.labAreaId,
            adapterId: 'SIMULATOR',
            state,
            lastSeenAt: receivedAt,
            metadata: { deviceId: device!.id },
          },
        });
      }
      return created;
    });
    return { status: 'PROCESSED', messageType: event.messageType, eventRowId: row.id };
  } catch (error) {
    // 并发重复 ingress：唯一键冲突时按 DUPLICATE 返回，不重复处理
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
      const duplicate = await db.fieldEvent.findUnique({ where: { eventId } });
      if (duplicate) return { status: 'DUPLICATE', messageType: event.messageType, eventRowId: duplicate.id };
    }
    throw error;
  }
}

/**
 * M05 task_accept：按 dispatchKey 幂等落 FieldEvent，并把派发任务投影为
 *  - accepted=true：DISPATCHED/PENDING → RUNNING、acceptedAt、ackStatus=ACKED；
 *  - accepted=false：活动任务 → FAILED、failedAt、ackStatus=REJECTED、lastError=rejectCode。
 * 未知 dispatchKey 记录 IGNORED，不修改任何业务任务。
 */
async function ingestTaskAccept(
  db: PrismaClient,
  event: If01TaskAcceptEvent,
  receivedAt: Date,
): Promise<FieldIngestResult> {
  const existing = await db.fieldEvent.findUnique({ where: { eventId: event.messageId } });
  if (existing) return { status: 'DUPLICATE', messageType: 'M05', eventRowId: existing.id };
  const task = await db.dispatchTask.findUnique({ where: { dispatchKey: event.dispatchKey } });
  if (!task) return { status: 'IGNORED', messageType: 'M05', reason: 'UNKNOWN_DISPATCH' };

  try {
    const row = await db.$transaction(async (tx) => {
      const created = await tx.fieldEvent.create({
        data: {
          eventId: event.messageId,
          sourceSystem: 'IF01_SIMULATOR',
          eventType: 'TASK_ACCEPT',
          message: `task_accept ${event.accepted ? 'accepted' : 'rejected'} ${event.dispatchKey}${event.rejectCode ? ` (${event.rejectCode})` : ''}`,
          deviceId: task.deviceId ?? null,
          deviceName: task.deviceName ?? null,
          occurredAt: receivedAt,
          receivedAt,
          payload: event as unknown as Prisma.InputJsonValue,
          processedStatus: 'PROCESSED',
          messageType: 'M05',
          schemaVersion: '1.0',
          idempotencyKey: event.messageId,
          lateFlag: false,
          duplicateFlag: false,
          payloadHash: payloadHash(event),
          processingResult: { status: 'APPLIED' },
        },
      });
      if (event.accepted) {
        await tx.dispatchTask.updateMany({
          where: { id: task.id, status: { in: ['PENDING', 'DISPATCHED'] } },
          data: { status: 'RUNNING', acceptedAt: receivedAt, ackStatus: 'ACKED', version: { increment: 1 } },
        });
      } else {
        await tx.dispatchTask.updateMany({
          where: { id: task.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
          data: {
            status: 'FAILED',
            failedAt: receivedAt,
            ackStatus: 'REJECTED',
            lastError: event.rejectCode ?? 'REJECTED',
            version: { increment: 1 },
          },
        });
      }
      return created;
    });
    return { status: 'PROCESSED', messageType: 'M05', eventRowId: row.id };
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
      const duplicate = await db.fieldEvent.findUnique({ where: { eventId: event.messageId } });
      if (duplicate) return { status: 'DUPLICATE', messageType: 'M05', eventRowId: duplicate.id };
    }
    throw error;
  }
}

/**
 * M06 step_feedback：按 dispatchKey 找派发 → 投影 DispatchTask/StepRecord；
 *  - STARTED/PROGRESS：任务与步骤 → RUNNING；lastFeedbackAt；
 *  - COMPLETED：任务/步骤 → COMPLETED + completedAt/endedAt/result；
 *  - FAILED：任务/步骤 → FAILED（运行级 INTERRUPTED/HELD 领域处理由后续 T2-22 完成，不在此伪造完成）。
 * 终态任务上的迟到反馈只落 FieldEvent，不改任务终态。
 */
async function ingestStepFeedback(
  db: PrismaClient,
  event: If01StepFeedbackEvent,
  receivedAt: Date,
): Promise<FieldIngestResult> {
  const existing = await db.fieldEvent.findUnique({ where: { eventId: event.eventId } });
  if (existing) return { status: 'DUPLICATE', messageType: 'M06', eventRowId: existing.id };
  const task = await db.dispatchTask.findUnique({ where: { dispatchKey: event.dispatchKey } });
  if (!task) return { status: 'IGNORED', messageType: 'M06', reason: 'UNKNOWN_DISPATCH' };
  const occurredAt = new Date(event.occurredAt);
  const validOccurredAt = Number.isNaN(occurredAt.getTime()) ? receivedAt : occurredAt;
  try {
    const row = await db.$transaction(async (tx) => {
      const created = await tx.fieldEvent.create({
        data: {
          eventId: event.eventId,
          sourceSystem: 'IF01_SIMULATOR',
          eventType: 'STEP_FEEDBACK',
          message: `step_feedback ${event.phase} ${event.dispatchKey}`,
          deviceId: task.deviceId ?? null,
          deviceName: task.deviceName ?? null,
          occurredAt: validOccurredAt,
          receivedAt,
          payload: event as unknown as Prisma.InputJsonValue,
          processedStatus: 'PROCESSED',
          messageType: 'M06',
          schemaVersion: '1.0',
          idempotencyKey: event.eventId,
          lateFlag: validOccurredAt.getTime() > receivedAt.getTime(),
          duplicateFlag: false,
          payloadHash: payloadHash(event),
          processingResult: { status: 'APPLIED', phase: event.phase },
        },
      });
      const activeStatuses = ['PENDING', 'DISPATCHED', 'RUNNING'];
      if (!activeStatuses.includes(task.status)) {
        // 终态任务上的迟到反馈：只追加 FieldEvent，不改任务/步骤终态
      } else if (event.phase === 'STARTED' || event.phase === 'PROGRESS') {
        await tx.dispatchTask.updateMany({
          where: { id: task.id, status: { in: activeStatuses } },
          data: { status: 'RUNNING', acceptedAt: task.acceptedAt ?? receivedAt, ackStatus: 'ACKED', version: { increment: 1 } },
        });
        if (task.stepRecordId) {
          const step = await tx.stepRecord.findUnique({ where: { id: task.stepRecordId } });
          if (step && step.status !== 'COMPLETED' && step.status !== 'CANCELLED') {
            await tx.stepRecord.update({
              where: { id: step.id },
              data: { status: 'RUNNING', startedAt: step.startedAt ?? receivedAt, lastFeedbackAt: receivedAt },
            });
          }
        }
      } else if (event.phase === 'COMPLETED') {
        await tx.dispatchTask.updateMany({
          where: { id: task.id, status: { in: activeStatuses } },
          data: { status: 'COMPLETED', completedAt: receivedAt, ackStatus: 'ACKED', version: { increment: 1 } },
        });
        if (task.stepRecordId) {
          const completedStep = await tx.stepRecord.update({
            where: { id: task.stepRecordId },
            data: {
              status: 'COMPLETED',
              endedAt: receivedAt,
              result: event.result ? JSON.stringify(event.result) : '步骤完成（模拟器反馈）',
              lastFeedbackAt: receivedAt,
            },
          });
          // T2-22：步骤完成自动推进下一步骤（PENDING/READY → RUNNING + 新建 DISPATCH 任务）
          const nextStep = await tx.stepRecord.findFirst({
            where: {
              runId: task.runId,
              order: { gt: completedStep.order },
              status: { in: ['PENDING', 'READY'] },
            },
            orderBy: [{ order: 'asc' }],
          });
          if (nextStep) {
            const existingDispatch = await tx.dispatchTask.findFirst({
              where: { runId: task.runId, stepRecordId: nextStep.id, action: 'DISPATCH' },
              select: { id: true },
            });
            if (!existingDispatch) {
              if (nextStep.requiredConfirmation) {
                // T2-22：下一步骤需要 R4 交接确认（M07）→ 先 WAITING_CONFIRM，不派发、不运行
                await tx.stepRecord.update({
                  where: { id: nextStep.id },
                  data: {
                    status: 'WAITING_CONFIRM',
                    assignedDeviceId: task.deviceId ?? nextStep.assignedDeviceId ?? null,
                    lastFeedbackAt: receivedAt,
                  },
                });
              } else {
                await tx.stepRecord.update({
                  where: { id: nextStep.id },
                  data: {
                    status: 'RUNNING',
                    startedAt: receivedAt,
                    assignedDeviceId: task.deviceId ?? nextStep.assignedDeviceId ?? null,
                    lastFeedbackAt: receivedAt,
                  },
                });
                const nextTaskNo = await nextDailyCode(tx, 'DSP', receivedAt);
                await tx.dispatchTask.create({
                  data: {
                    taskNo: nextTaskNo,
                    runId: task.runId,
                    stepRecordId: nextStep.id,
                    action: 'DISPATCH',
                    deviceId: task.deviceId ?? null,
                    deviceName: task.deviceName ?? null,
                    status: task.deviceId ? 'DISPATCHED' : 'PENDING',
                    attemptNo: 1,
                    dispatchKey: `${nextTaskNo}-a1`,
                    previousDispatchKey: task.dispatchKey,
                    commandPayload: {
                      runId: task.runId,
                      stepOrder: nextStep.order,
                      stepCode: nextStep.code,
                      stepName: nextStep.name,
                      autoAdvancedFrom: task.dispatchKey,
                    },
                    ackStatus: 'UNKNOWN',
                    verificationRequired: false,
                    waitReasonCode: task.deviceId ? null : 'NO_AVAILABLE_DEVICE',
                    waitReasonDetail: task.deviceId ? null : '自动推进下一步骤时无可用设备',
                    dispatchedAt: task.deviceId ? receivedAt : null,
                  },
                });
              }
            }
          }
        }
      } else {
        await tx.dispatchTask.updateMany({
          where: { id: task.id, status: { in: activeStatuses } },
          data: {
            status: 'FAILED',
            failedAt: receivedAt,
            ackStatus: 'ACKED',
            lastError: 'STEP_FAILED',
            verificationRequired: true,
            version: { increment: 1 },
          },
        });
        if (task.stepRecordId) {
          await tx.stepRecord.update({
            where: { id: task.stepRecordId },
            data: {
              status: 'FAILED',
              endedAt: receivedAt,
              result: event.result ? JSON.stringify(event.result) : '步骤失败（模拟器反馈）',
              lastFeedbackAt: receivedAt,
            },
          });
        }
        // T2-22：活动步骤反馈 FAILED → 运行级 INTERRUPTED / 资源 HELD / InterruptionRecord / 告警
        const run = await tx.experimentRun.findUnique({
          where: { id: task.runId },
          select: { applicationId: true },
        });
        if (run) {
          const interrupted = await interruptRunningApplication(tx, {
            applicationId: run.applicationId,
            now: receivedAt,
            type: 'STEP_FAILED',
            reason: `步骤反馈失败：${event.dispatchKey}${event.result ? ` ${JSON.stringify(event.result)}` : ''}`,
            origin: 'IF01_M06_FAILURE',
            handlerName: 'IF01 步骤失败反馈',
            alertDedupeKey: `step_failed:${task.id}`,
            holdReason: 'INTERRUPTED_STEP_FAILED',
            updateRunningStep: false,
            source: 'm06-step-feedback',
          });
          if (interrupted) {
            await raiseAlert(tx, {
              dedupeKey: `step_failed:${task.id}`,
              level: 'HIGH',
              title: `实验步骤失败待核实：${interrupted.code}`,
              message: `步骤反馈失败（任务 ${task.taskNo}）；申请已中断并保留现场，等待现场核实后恢复或异常结束。`,
              source: 'SYSTEM',
              applicationId: interrupted.applicationId,
              interruptionId: interrupted.interruptionId,
              now: receivedAt,
            });
          }
        }
      }
      return created;
    });
    return { status: 'PROCESSED', messageType: 'M06', eventRowId: row.id };
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
      const duplicate = await db.fieldEvent.findUnique({ where: { eventId: event.eventId } });
      if (duplicate) return { status: 'DUPLICATE', messageType: 'M06', eventRowId: duplicate.id };
    }
    throw error;
  }
}

/**
 * M09 stop_ack：confirmed → 活动任务 STOPPED（stopAckAt/stopConfirm/stopAckStatus）；
 * 未确认 → 保持当前状态并置 verificationRequired=true、stopConfirm=UNCONFIRMED。
 */
async function ingestStopAck(
  db: PrismaClient,
  event: If01StopAckEvent,
  receivedAt: Date,
): Promise<FieldIngestResult> {
  const existing = await db.fieldEvent.findUnique({ where: { eventId: event.messageId } });
  if (existing) return { status: 'DUPLICATE', messageType: 'M09', eventRowId: existing.id };
  const task = await db.dispatchTask.findFirst({
    where: { OR: [{ dispatchKey: event.dispatchKey }, { stopKey: event.stopKey }] },
  });
  if (!task) return { status: 'IGNORED', messageType: 'M09', reason: 'UNKNOWN_DISPATCH' };
  try {
    const row = await db.$transaction(async (tx) => {
      const created = await tx.fieldEvent.create({
        data: {
          eventId: event.messageId,
          sourceSystem: 'IF01_SIMULATOR',
          eventType: 'STOP_ACK',
          message: `stop_ack ${event.confirmed ? 'CONFIRMED' : 'UNCONFIRMED'} ${event.dispatchKey}`,
          deviceId: task.deviceId ?? null,
          deviceName: task.deviceName ?? null,
          occurredAt: receivedAt,
          receivedAt,
          payload: event as unknown as Prisma.InputJsonValue,
          processedStatus: 'PROCESSED',
          messageType: 'M09',
          schemaVersion: '1.0',
          idempotencyKey: event.messageId,
          lateFlag: false,
          duplicateFlag: false,
          payloadHash: payloadHash(event),
          processingResult: { status: 'APPLIED', confirmed: event.confirmed },
        },
      });
      if (event.confirmed) {
        await tx.dispatchTask.updateMany({
          where: { id: task.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
          data: {
            status: 'STOPPED',
            stopAckAt: receivedAt,
            stopConfirm: 'CONFIRMED',
            stopAckStatus: 'CONFIRMED',
            verificationRequired: false,
            version: { increment: 1 },
          },
        });
      } else {
        await tx.dispatchTask.updateMany({
          where: { id: task.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
          data: {
            stopConfirm: 'UNCONFIRMED',
            stopAckStatus: 'UNCONFIRMED',
            verificationRequired: true,
            version: { increment: 1 },
          },
        });
      }
      return created;
    });
    return { status: 'PROCESSED', messageType: 'M09', eventRowId: row.id };
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
      const duplicate = await db.fieldEvent.findUnique({ where: { eventId: event.messageId } });
      if (duplicate) return { status: 'DUPLICATE', messageType: 'M09', eventRowId: duplicate.id };
    }
    throw error;
  }
}

/**
 * M07 handover_confirm：现场交接确认 → StepRecord.handoverConfirmedAt/By/Result；
 * 仅活动任务生效（终态任务的迟到确认只追加 FieldEvent）；eventId 幂等。
 */
async function ingestHandoverConfirm(
  db: PrismaClient,
  event: If01HandoverConfirmEvent,
  receivedAt: Date,
): Promise<FieldIngestResult> {
  const existing = await db.fieldEvent.findUnique({ where: { eventId: event.eventId } });
  if (existing) return { status: 'DUPLICATE', messageType: 'M07', eventRowId: existing.id };
  const task = await db.dispatchTask.findUnique({ where: { dispatchKey: event.dispatchKey } });
  if (!task) return { status: 'IGNORED', messageType: 'M07', reason: 'UNKNOWN_DISPATCH' };
  const occurredAt = new Date(event.occurredAt);
  const validOccurredAt = Number.isNaN(occurredAt.getTime()) ? receivedAt : occurredAt;
  try {
    const row = await db.$transaction(async (tx) => {
      const created = await tx.fieldEvent.create({
        data: {
          eventId: event.eventId,
          sourceSystem: 'IF01_SIMULATOR',
          eventType: 'HANDOVER_CONFIRM',
          message: `handover_confirm ${event.confirmed ? 'APPROVED' : 'REJECTED'} ${event.dispatchKey}`,
          deviceId: task.deviceId ?? null,
          deviceName: task.deviceName ?? null,
          occurredAt: validOccurredAt,
          receivedAt,
          payload: event as unknown as Prisma.InputJsonValue,
          processedStatus: 'PROCESSED',
          messageType: 'M07',
          schemaVersion: '1.0',
          idempotencyKey: event.eventId,
          lateFlag: validOccurredAt.getTime() > receivedAt.getTime(),
          duplicateFlag: false,
          payloadHash: payloadHash(event),
          processingResult: { status: 'APPLIED', confirmed: event.confirmed },
        },
      });
      if (
        task.stepRecordId &&
        ['PENDING', 'DISPATCHED', 'RUNNING'].includes(task.status)
      ) {
        await tx.stepRecord.update({
          where: { id: task.stepRecordId },
          data: {
            handoverConfirmedAt: receivedAt,
            handoverConfirmedBy: event.confirmedBy ?? 'IF01-FIELD',
            handoverConfirmResult: event.confirmed ? 'APPROVED' : 'REJECTED',
            lastFeedbackAt: receivedAt,
          },
        });
      } else if (task.stepRecordId && task.status === 'COMPLETED' && event.confirmed) {
        // T2-22：上一活动任务已完成、下一步骤正在 WAITING_CONFIRM → M07 交接确认解锁下一步派发
        const anchor = await tx.stepRecord.findUnique({
          where: { id: task.stepRecordId },
          select: { order: true },
        });
        if (anchor) {
          const nextStep = await tx.stepRecord.findFirst({
            where: { runId: task.runId, order: { gt: anchor.order }, status: 'WAITING_CONFIRM' },
            orderBy: [{ order: 'asc' }],
          });
          if (nextStep) {
            await tx.stepRecord.update({
              where: { id: nextStep.id },
              data: {
                status: 'RUNNING',
                startedAt: receivedAt,
                assignedDeviceId: task.deviceId ?? nextStep.assignedDeviceId ?? null,
                handoverConfirmedAt: receivedAt,
                handoverConfirmedBy: event.confirmedBy ?? 'IF01-FIELD',
                handoverConfirmResult: 'APPROVED',
                lastFeedbackAt: receivedAt,
              },
            });
            const existingDispatch = await tx.dispatchTask.findFirst({
              where: { runId: task.runId, stepRecordId: nextStep.id, action: 'DISPATCH' },
              select: { id: true },
            });
            if (!existingDispatch) {
              const nextTaskNo = await nextDailyCode(tx, 'DSP', receivedAt);
              await tx.dispatchTask.create({
                data: {
                  taskNo: nextTaskNo,
                  runId: task.runId,
                  stepRecordId: nextStep.id,
                  action: 'DISPATCH',
                  deviceId: task.deviceId ?? null,
                  deviceName: task.deviceName ?? null,
                  status: task.deviceId ? 'DISPATCHED' : 'PENDING',
                  attemptNo: 1,
                  dispatchKey: `${nextTaskNo}-a1`,
                  previousDispatchKey: task.dispatchKey,
                  commandPayload: {
                    runId: task.runId,
                    stepOrder: nextStep.order,
                    stepCode: nextStep.code,
                    stepName: nextStep.name,
                    handoverConfirmedBy: event.confirmedBy ?? 'IF01-FIELD',
                    handoverFrom: task.dispatchKey,
                  },
                  ackStatus: 'UNKNOWN',
                  verificationRequired: false,
                  waitReasonCode: task.deviceId ? null : 'NO_AVAILABLE_DEVICE',
                  waitReasonDetail: task.deviceId ? null : '交接确认后无可用设备',
                  dispatchedAt: task.deviceId ? receivedAt : null,
                },
              });
            }
          }
        }
      }
      return created;
    });
    return { status: 'PROCESSED', messageType: 'M07', eventRowId: row.id };
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
      const duplicate = await db.fieldEvent.findUnique({ where: { eventId: event.eventId } });
      if (duplicate) return { status: 'DUPLICATE', messageType: 'M07', eventRowId: duplicate.id };
    }
    throw error;
  }
}

/**
 * M08 manual_takeover：现场人工接管开始/结束 → Device.manualTakeover/takeoverBy/takeoverAt；
 * STARTED 同时阻断派发（blockReason=MANUAL_TAKEOVER）；ENDED 仅在 verification.canContinue / can_continue=true
 * 且当前阻断原因确为 MANUAL_TAKEOVER 时解除阻断（其他原因保留）。eventId 幂等、未知设备 IGNORED。
 */
async function ingestManualTakeover(
  db: PrismaClient,
  event: If01ManualTakeoverEvent,
  receivedAt: Date,
): Promise<FieldIngestResult> {
  const existing = await db.fieldEvent.findUnique({ where: { eventId: event.eventId } });
  if (existing) return { status: 'DUPLICATE', messageType: 'M08', eventRowId: existing.id };
  const device = await db.device.findUnique({
    where: { id: event.deviceId },
    select: { id: true, name: true, dispatchBlocked: true, blockReason: true },
  });
  if (!device) return { status: 'IGNORED', messageType: 'M08', reason: 'UNKNOWN_DEVICE' };
  const occurredAt = new Date(event.occurredAt);
  const validOccurredAt = Number.isNaN(occurredAt.getTime()) ? receivedAt : occurredAt;
  try {
    const row = await db.$transaction(async (tx) => {
      const created = await tx.fieldEvent.create({
        data: {
          eventId: event.eventId,
          sourceSystem: 'IF01_SIMULATOR',
          eventType: 'MANUAL_TAKEOVER',
          message: `manual_takeover ${event.takeoverState} ${event.deviceId} by ${event.operator}`,
          deviceId: device.id,
          deviceName: device.name,
          occurredAt: validOccurredAt,
          receivedAt,
          payload: event as unknown as Prisma.InputJsonValue,
          processedStatus: 'PROCESSED',
          messageType: 'M08',
          schemaVersion: '1.0',
          idempotencyKey: event.eventId,
          lateFlag: validOccurredAt.getTime() > receivedAt.getTime(),
          duplicateFlag: false,
          payloadHash: payloadHash(event),
          processingResult: { status: 'APPLIED', takeoverState: event.takeoverState },
        },
      });
      if (event.takeoverState === 'STARTED') {
        await tx.device.update({
          where: { id: device.id },
          data: {
            manualTakeover: true,
            takeoverBy: event.operator,
            takeoverAt: receivedAt,
            dispatchBlocked: true,
            blockReason: 'MANUAL_TAKEOVER',
          },
        });
      } else {
        const canContinue =
          event.verification?.['canContinue'] === true || event.verification?.['can_continue'] === true;
        const ownedBlocked = device.dispatchBlocked && device.blockReason === 'MANUAL_TAKEOVER';
        await tx.device.update({
          where: { id: device.id },
          data: {
            manualTakeover: false,
            ...(canContinue && ownedBlocked ? { dispatchBlocked: false, blockReason: null } : {}),
          },
        });
      }
      return created;
    });
    return { status: 'PROCESSED', messageType: 'M08', eventRowId: row.id };
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
      const duplicate = await db.fieldEvent.findUnique({ where: { eventId: event.eventId } });
      if (duplicate) return { status: 'DUPLICATE', messageType: 'M08', eventRowId: duplicate.id };
    }
    throw error;
  }
}

/**
 * M10 safety_interlock：急停/防护门/联锁触发或复位。
 * scopeId 可为 Device 或 LabArea；TRIGGERED 将对应设备（或区内全部设备）置 dispatchBlocked=true、
 * blockReason=SAFETY_INTERLOCK；RESET 仅记录事件，**绝不自动解除**阻断（须 R4 现场确认后的恢复流程）。
 * messageId 幂等；未知 scope IGNORED。
 */
async function ingestSafetyInterlock(
  db: PrismaClient,
  event: If01SafetyInterlockEvent,
  receivedAt: Date,
): Promise<FieldIngestResult> {
  const existing = await db.fieldEvent.findUnique({ where: { eventId: event.messageId } });
  if (existing) return { status: 'DUPLICATE', messageType: 'M10', eventRowId: existing.id };
  const scopeDevice = await db.device.findUnique({
    where: { id: event.scopeId },
    select: { id: true, name: true },
  });
  const scopeArea = scopeDevice
    ? null
    : await db.labArea.findUnique({ where: { id: event.scopeId }, select: { id: true, code: true } });
  if (!scopeDevice && !scopeArea) return { status: 'IGNORED', messageType: 'M10', reason: 'UNKNOWN_SCOPE' };
  const occurredAt = new Date(event.occurredAt);
  const validOccurredAt = Number.isNaN(occurredAt.getTime()) ? receivedAt : occurredAt;
  try {
    const row = await db.$transaction(async (tx) => {
      const created = await tx.fieldEvent.create({
        data: {
          eventId: event.messageId,
          sourceSystem: 'IF01_SIMULATOR',
          eventType: 'SAFETY_INTERLOCK',
          message: `safety_interlock ${event.interlockState} ${event.interlockCode} scope=${event.scopeId}`,
          deviceId: scopeDevice?.id ?? null,
          deviceName: scopeDevice?.name ?? `区域 ${scopeArea?.code ?? ''}`,
          occurredAt: validOccurredAt,
          receivedAt,
          payload: event as unknown as Prisma.InputJsonValue,
          processedStatus: 'PROCESSED',
          messageType: 'M10',
          schemaVersion: '1.0',
          idempotencyKey: event.messageId,
          lateFlag: validOccurredAt.getTime() > receivedAt.getTime(),
          duplicateFlag: false,
          payloadHash: payloadHash(event),
          processingResult: { status: 'APPLIED', interlockState: event.interlockState },
        },
      });
      if (event.interlockState === 'TRIGGERED') {
        const data = {
          dispatchBlocked: true,
          blockReason: 'SAFETY_INTERLOCK',
          blockedAt: receivedAt,
          blockedBy: 'system:if01',
        };
        if (scopeDevice) {
          await tx.device.update({ where: { id: scopeDevice.id }, data });
        } else {
          await tx.device.updateMany({
            where: { labAreaId: event.scopeId, deletedAt: null },
            data,
          });
        }
        // T2-22：安全联锁触发时自动中断受影响的 RUNNING 申请（复用共享中断事务）。
        // B-06 Phase 2：受影响申请从 ACTIVE/HELD 预约派生，不依赖 device.currentApplicationId 投影。
        const affectedAppIds = new Set<string>();
        const deviceIds = new Set<string>();
        if (scopeDevice) deviceIds.add(scopeDevice.id);
        if (scopeArea) {
          const areaDevices = await tx.device.findMany({
            where: { labAreaId: scopeArea.id, deletedAt: null },
            select: { id: true },
          });
          for (const device of areaDevices) deviceIds.add(device.id);
        }
        if (deviceIds.size > 0) {
          const occupancy = await loadResourceOccupancy(tx, [...deviceIds], { resourceTypes: ['DEVICE'] });
          for (const entries of occupancy.values()) {
            for (const entry of entries) if (entry.applicationId) affectedAppIds.add(entry.applicationId);
          }
        }
        for (const applicationId of affectedAppIds) {
          const interrupted = await interruptRunningApplication(tx, {
            applicationId,
            now: receivedAt,
            type: 'SAFETY_INTERLOCK',
            reason: `安全联锁触发 ${event.interlockCode}（scope=${event.scopeId}）`,
            origin: 'IF01_M10_SAFETY_INTERLOCK',
            handlerName: 'IF01 安全联锁',
            alertDedupeKey: `safety_interlock:${event.interlockCode}:${applicationId}`,
            holdReason: 'INTERRUPTED_SAFETY_INTERLOCK',
            updateRunningStep: true,
            stepRemark: `安全联锁待核实：${event.interlockCode}`,
            source: 'm10-safety-interlock',
          });
          if (interrupted) {
            await raiseAlert(tx, {
              dedupeKey: `safety_interlock:${event.interlockCode}:${applicationId}`,
              level: 'CRITICAL',
              title: `安全联锁触发：${interrupted.code}`,
              message: `安全联锁 ${event.interlockCode} 触发；申请 ${interrupted.code} 已中断并保留现场，等待 R4 核实恢复。`,
              source: 'SYSTEM',
              applicationId: interrupted.applicationId,
              interruptionId: interrupted.interruptionId,
              deviceId: scopeDevice?.id ?? null,
              now: receivedAt,
            });
          }
        }
      }
      // RESET 不解除阻断：安全联锁须由 R4 现场核实并走平台确认恢复流程
      return created;
    });
    return { status: 'PROCESSED', messageType: 'M10', eventRowId: row.id };
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
      const duplicate = await db.fieldEvent.findUnique({ where: { eventId: event.messageId } });
      if (duplicate) return { status: 'DUPLICATE', messageType: 'M10', eventRowId: duplicate.id };
    }
    throw error;
  }
}

/**
 * M11 state_snapshot：对账快照入站。checksum 必须等于 SHA-256(JSON.stringify(snapshot))；
 * 校验通过 → FieldEvent(STATE_SNAPSHOT, PROCESSED) 并更新设备 lastSeenAt；
 * 校验失败 → FieldEvent(processedStatus=REJECTED) 留证并返回 REJECTED，不改设备状态。
 * messageId 幂等（同 snapshot_id 重传使用同一 messageId）；快照仅落 FieldEvent.payload 供对账审计，
 * 不在此自动重建整机状态（避免把快照当作已确认事实）。
 */
async function ingestStateSnapshot(
  db: PrismaClient,
  event: If01StateSnapshotEvent,
  receivedAt: Date,
): Promise<FieldIngestResult> {
  const existing = await db.fieldEvent.findUnique({ where: { eventId: event.messageId } });
  if (existing) return { status: 'DUPLICATE', messageType: 'M11', eventRowId: existing.id };
  const captured = new Date(event.capturedAt);
  const validCaptured = Number.isNaN(captured.getTime()) ? receivedAt : captured;
  const checksumOk = if01SnapshotChecksum(event.snapshot) === event.checksum;
  const device = event.deviceId
    ? await db.device.findUnique({ where: { id: event.deviceId }, select: { id: true, name: true } })
    : null;
  try {
    const row = await db.$transaction(async (tx) => {
      const created = await tx.fieldEvent.create({
        data: {
          eventId: event.messageId,
          sourceSystem: 'IF01_SIMULATOR',
          eventType: 'STATE_SNAPSHOT',
          message: `state_snapshot ${event.snapshotId} seq=${event.snapshotSeq} ${checksumOk ? 'VALID' : 'CHECKSUM_MISMATCH'}`,
          deviceId: device?.id ?? null,
          deviceName: device?.name ?? null,
          occurredAt: validCaptured,
          receivedAt,
          payload: event as unknown as Prisma.InputJsonValue,
          processedStatus: checksumOk ? 'PROCESSED' : 'REJECTED',
          messageType: 'M11',
          schemaVersion: '1.0',
          idempotencyKey: event.messageId,
          lateFlag: validCaptured.getTime() > receivedAt.getTime(),
          duplicateFlag: false,
          payloadHash: payloadHash(event),
          processingResult: {
            status: checksumOk ? 'APPLIED' : 'CHECKSUM_MISMATCH',
            snapshotId: event.snapshotId,
            snapshotSeq: event.snapshotSeq,
          },
        },
      });
      if (checksumOk && device) {
        await tx.device.update({ where: { id: device.id }, data: { lastSeenAt: receivedAt } });
      }
      return created;
    });
    return checksumOk
      ? { status: 'PROCESSED', messageType: 'M11', eventRowId: row.id }
      : { status: 'REJECTED', messageType: 'M11', eventRowId: row.id, reason: 'CHECKSUM_MISMATCH' };
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
      const duplicate = await db.fieldEvent.findUnique({ where: { eventId: event.messageId } });
      if (duplicate) return { status: 'DUPLICATE', messageType: 'M11', eventRowId: duplicate.id };
    }
    throw error;
  }
}
