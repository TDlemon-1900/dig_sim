/**
 * Phase 2 / T2-15：DB-first 自动排期 Scheduler。
 *
 * 设计口径（v1）：
 *  - 仅处理 ACTIVE 实验区、PENDING 申请、存在 WAITING QueueEntry 的候选；
 *  - 按 优先级(P1>P2>P3) → plannedStartAt(空=最早) → enqueuedAt → id 排序；
 *  - 按实验区 pg_advisory_xact_lock 串行；事务内选设备并建立 RESERVED 预约；
 *  - 排期即预约：设备保持 AVAILABLE，预约窗口内占用由 GiST 排他约束与预约占用共同保证；
 *  - 无可用设备 → 写等待原因（不占位、不派发、不改申请状态）；
 *  - 自动开工默认关闭（AUTO_START=false），本服务只做 PENDING → SCHEDULED。
 *  - 重复 tick 幂等：已 SCHEDULED / 已有预约的候选不再被选中。
 */
import type { PrismaClient, Prisma } from '../../generated/prisma/client';
import { nextDailyCode } from '../lib/ids';
import { parseFlowSteps } from '../lib/dto';

type Db = PrismaClient | Prisma.TransactionClient;

/** 流程步骤 → 首选设备类型（与 routes/experiments.ts 的严格选择口径保持一致） */
const DEVICE_TYPE_FOR_STEP: Record<string, string> = {
  FEED: 'MOBILE_ROBOT',
  LOAD: 'MOBILE_ROBOT',
  PREPARE: 'MOBILE_ROBOT',
  HANDOVER_CONFIRM: 'MOBILE_ROBOT',
  GRASP: 'ROBOT_ARM',
  REPEAT_GRASP: 'ROBOT_ARM',
  VISUAL_REVIEW: 'CAMERA',
  CAMERA_REVIEW: 'CAMERA',
  RESULT_RECORD: 'CAMERA',
  ARCHIVE: 'CAMERA',
};

export const RESERVATION_WINDOW_MS = 2 * 60 * 60 * 1000;
const WAIT_NO_DEVICE = 'NO_AVAILABLE_DEVICE';
const PRIORITY_RANK: Record<string, number> = { P1: 1, P2: 2, P3: 3 };

export interface SchedulerTickOptions {
  now?: Date;
  areaId?: string;
  /** 仅评估这些申请（定向重放/测试）；不传表示全量扫描 */
  applicationIds?: string[];
  /** 每区单次最多评估数（防长事务；默认 50） */
  limit?: number;
}

export interface SchedulerScheduledItem {
  applicationId: string;
  applicationCode: string;
  reservationId: string;
  reservationCode: string;
  deviceId: string;
  deviceCode: string;
  windowFrom: string;
  windowTo: string;
}

export interface SchedulerTickResult {
  scanned: number;
  scheduled: SchedulerScheduledItem[];
  waiting: number;
  skipped: number;
  areas: number;
}

export interface SchedulerSortKey {
  priority: string;
  plannedStartAt?: Date | null;
  enqueuedAt?: Date | null;
  id: string;
}

/** 纯排序口径：优先级(P1>P2>P3) → plannedStartAt(空=最早) → 入队时间(空=最后) → id */
export function compareSchedulerCandidates(a: SchedulerSortKey, b: SchedulerSortKey): number {
  const pr = (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9);
  if (pr !== 0) return pr;
  const pa = a.plannedStartAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  const pb = b.plannedStartAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  if (pa !== pb) return pa - pb;
  const qa = a.enqueuedAt?.getTime() ?? Number.POSITIVE_INFINITY;
  const qb = b.enqueuedAt?.getTime() ?? Number.POSITIVE_INFINITY;
  if (qa !== qb) return qa - qb;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

async function areaTick(
  tx: Prisma.TransactionClient,
  areaId: string,
  now: Date,
  options: SchedulerTickOptions,
  result: SchedulerTickResult,
): Promise<void> {
  // 同一实验区的调度串行化；事务结束自动释放
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`scheduler:${areaId}`}))::text AS lock`;

  const area = await tx.labArea.findUnique({ where: { id: areaId } });
  if (!area || area.status !== 'ACTIVE') return;

  const candidates = await tx.experimentApplication.findMany({
    where: {
      labAreaId: areaId,
      status: 'PENDING',
      ...(options.applicationIds ? { id: { in: options.applicationIds } } : {}),
      queueEntries: { some: { status: 'WAITING' } },
    },
    include: {
      queueEntries: { where: { status: 'WAITING' }, orderBy: [{ enqueuedAt: 'asc' }, { id: 'asc' }] },
      flowVersion: { select: { steps: true } },
    },
    take: options.limit ?? 50,
  });

  candidates.sort((a, b) =>
    compareSchedulerCandidates({
      priority: a.priority,
      plannedStartAt: a.plannedStartAt,
      enqueuedAt: a.queueEntries[0]?.enqueuedAt,
      id: a.id,
    }, {
      priority: b.priority,
      plannedStartAt: b.plannedStartAt,
      enqueuedAt: b.queueEntries[0]?.enqueuedAt,
      id: b.id,
    }),
  );

  for (const app of candidates) {
    result.scanned += 1;
    const queue = app.queueEntries[0];
    if (!queue) {
      result.skipped += 1;
      continue;
    }

    const steps = parseFlowSteps(app.flowVersion.steps);
    const firstStep = steps[0] ?? null;
    const preferredType = firstStep ? DEVICE_TYPE_FOR_STEP[firstStep.code] : undefined;
    const start = app.plannedStartAt && app.plannedStartAt.getTime() > now.getTime() ? app.plannedStartAt : now;
    const end = new Date(start.getTime() + RESERVATION_WINDOW_MS);

    // 选设备：AVAILABLE + ONLINE + 未阻断 + 无活跃维护 + 无活跃 hold + 窗口内无占用预约。
    // B-06 Phase 2：是否被占用只由 RESERVED/ACTIVE/HELD 预约重叠判断，不再读取 currentApplicationId 投影。
    const deviceCandidates = await tx.device.findMany({
      where: {
        labAreaId: areaId,
        status: 'AVAILABLE',
        connectivity: 'ONLINE',
        dispatchBlocked: false,
        deletedAt: null,
        ...(preferredType ? { type: preferredType } : {}),
      },
      orderBy: [{ code: 'asc' }, { id: 'asc' }],
      select: { id: true, code: true, name: true, type: true },
      take: 100,
    });

    let chosen: { id: string; code: string; name: string } | null = null;
    let blockReason: string | null = null;
    for (const device of deviceCandidates) {
      const [overlap, hold, maintenance] = await Promise.all([
        tx.resourceReservation.findFirst({
          where: {
            resourceType: 'DEVICE',
            resourceId: device.id,
            status: { in: ['RESERVED', 'ACTIVE', 'HELD'] },
            reservedFrom: { lt: end },
            reservedTo: { gt: start },
          },
          select: { id: true },
        }),
        tx.resourceHold.findFirst({
          where: { resourceType: 'DEVICE', resourceId: device.id, releasedAt: null },
          select: { id: true },
        }),
        tx.maintenanceRecord.findFirst({
          where: {
            resourceType: 'DEVICE',
            resourceId: device.id,
            status: { in: ['PLANNED', 'IN_PROGRESS'] },
          },
          select: { id: true },
        }),
      ]);
      if (overlap || hold || maintenance) {
        blockReason = maintenance ? 'DEVICE_MAINTENANCE' : hold ? 'MANUAL_HOLD' : 'RESOURCE_OCCUPIED';
        continue;
      }
      chosen = device;
      break;
    }

    if (!chosen) {
      // 无可用设备：仅写等待原因，不占位、不派发、不改申请状态
      let waitReason: string = blockReason ?? WAIT_NO_DEVICE;
      let detail = `首步「${firstStep?.name ?? '—'}」候选设备均被占用/预约/维护/保留（${blockReason ?? WAIT_NO_DEVICE}）`;
      if (deviceCandidates.length === 0) {
        // 区分“没有该类设备”与“设备均在维护”：后者等待原因必须可追溯到维护记录
        const sameTypeDevices = await tx.device.findMany({
          where: { labAreaId: areaId, deletedAt: null, ...(preferredType ? { type: preferredType } : {}) },
          select: { id: true },
        });
        const maintenance = sameTypeDevices.length
          ? await tx.maintenanceRecord.findFirst({
              where: {
                resourceType: 'DEVICE',
                resourceId: { in: sameTypeDevices.map((row) => row.id) },
                status: { in: ['PLANNED', 'IN_PROGRESS'] },
              },
              select: { code: true },
            })
          : null;
        if (maintenance) {
          waitReason = 'DEVICE_MAINTENANCE';
          detail = `首步「${firstStep?.name ?? '—'}」所需设备维护中（${maintenance.code}），等待维护完成并确认恢复`;
        } else {
          waitReason = WAIT_NO_DEVICE;
          detail = `首步「${firstStep?.name ?? '—'}」暂无可用同类设备（需 AVAILABLE + ONLINE + 未被占用${preferredType ? `，类型 ${preferredType}` : ''}）`;
        }
      }
      await tx.queueEntry.update({
        where: { id: queue.id },
        data: {
          waitReasonCode: waitReason,
          waitReasonDetail: detail,
          lastEvaluatedAt: now,
          updatedBy: 'scheduler',
          updatedAt: now,
        },
      });
      if (app.waitReasonCode !== waitReason || app.waitReasonDetail !== detail) {
        await tx.experimentApplication.update({
          where: { id: app.id },
          data: { waitReasonCode: waitReason, waitReasonDetail: detail },
        });
      }
      result.waiting += 1;
      continue;
    }

    // 排期即预约：申请 → SCHEDULED；队列 → SCHEDULED；建 RESERVED 预约（设备仍 AVAILABLE）
    await tx.experimentApplication.update({
      where: { id: app.id },
      data: {
        status: 'SCHEDULED',
        statusUpdatedAt: now,
        waitReasonCode: null,
        waitReasonDetail: null,
        version: { increment: 1 },
      },
    });
    await tx.queueEntry.update({
      where: { id: queue.id },
      data: {
        status: 'SCHEDULED',
        waitReasonCode: null,
        waitReasonDetail: null,
        lastEvaluatedAt: now,
        updatedBy: 'scheduler',
        updatedAt: now,
      },
    });

    const reservationCode = await nextDailyCode(tx, 'RSV', now);
    const reservation = await tx.resourceReservation.create({
      data: {
        code: reservationCode,
        applicationId: app.id,
        resourceType: 'DEVICE',
        resourceId: chosen.id,
        resourceName: chosen.name,
        reservedFrom: start,
        reservedTo: end,
        status: 'RESERVED',
        source: 'SCHEDULER',
        sourceRef: app.code,
        capacitySlot: 1,
        createdBy: 'scheduler',
      },
    });

    await tx.auditLog.create({
      data: {
        actorId: null,
        actorName: '系统调度',
        actorRole: 'SYSTEM',
        action: 'scheduler.schedule',
        entityType: 'ExperimentApplication',
        entityId: app.id,
        summary: `自动排期 ${app.code}：分配设备 ${chosen.code}（${chosen.name}），预约 ${reservationCode} [${start.toISOString()} ~ ${end.toISOString()})`,
        details: {
          applicationId: app.id,
          applicationCode: app.code,
          reservationId: reservation.id,
          reservationCode,
          deviceId: chosen.id,
          deviceCode: chosen.code,
          stepCode: firstStep?.code ?? null,
          windowFrom: start.toISOString(),
          windowTo: end.toISOString(),
          priority: app.priority,
        },
      },
    });

    result.scheduled.push({
      applicationId: app.id,
      applicationCode: app.code,
      reservationId: reservation.id,
      reservationCode,
      deviceId: chosen.id,
      deviceCode: chosen.code,
      windowFrom: start.toISOString(),
      windowTo: end.toISOString(),
    });
  }
}

/** 运行一次调度 tick（幂等）；可由 Worker 周期调用，也可由运维 API 定向触发 */
export async function runSchedulerTick(
  db: PrismaClient,
  options: SchedulerTickOptions = {},
): Promise<SchedulerTickResult> {
  const now = options.now ?? new Date();
  const areas = await db.labArea.findMany({
    where: { status: 'ACTIVE', ...(options.areaId ? { id: options.areaId } : {}) },
    select: { id: true },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
  });
  const result: SchedulerTickResult = { scanned: 0, scheduled: [], waiting: 0, skipped: 0, areas: areas.length };
  for (const area of areas) {
    await db.$transaction(async (tx) => {
      await areaTick(tx, area.id, now, options, result);
    });
  }
  return result;
}
