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
import type {
  If01DeviceStatusEvent,
  If01HeartbeatEvent,
  If01InboundEvent,
  If01LinkStatusEvent,
  If01TaskAcceptEvent,
} from './if01/simulator';

const isHeartbeat = (event: If01InboundEvent): event is If01HeartbeatEvent => event.messageType === 'M01';
const isDeviceStatus = (event: If01InboundEvent): event is If01DeviceStatusEvent => event.messageType === 'M02';
const isLinkStatus = (event: If01InboundEvent): event is If01LinkStatusEvent => event.messageType === 'M12';

export interface FieldIngestResult {
  status: 'PROCESSED' | 'DUPLICATE' | 'UNSUPPORTED' | 'IGNORED';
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

  if (event.messageType === 'M05') {
    return ingestTaskAccept(db, event, receivedAt);
  }
  if (!isHeartbeat(event) && !isDeviceStatus(event) && !isLinkStatus(event)) {
    return { status: 'UNSUPPORTED', messageType: event.messageType, reason: 'HANDLER_NOT_IMPLEMENTED' };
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
