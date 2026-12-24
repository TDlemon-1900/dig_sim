/**
 * 实验申请：列表 / 详情 / 创建 / 状态流转动作（一期加固版 CR-01/02/03/04/05/10/11）。
 *
 * 关键机制：
 *  - CR-01 并发：动作事务开始处 `SELECT ... FOR UPDATE` 锁 experiment_application 行；所有状态读取/写入均在锁内；
 *    事务级有限重试（P2034/P2028/40P01/P2002），最终冲突映射 409（不返回 500）；重复动作由状态机返回 409。
 *  - CR-02 资源：pickDevice 严格仅取 AVAILABLE+ONLINE+!dispatchBlocked 且未被他人占用的设备；无满足者不派发
 *    （DispatchTask=PENDING + 等待原因），绝不绑定占用/失联/维护设备；占用用条件 updateMany（count=1）确认；
 *    INTERRUPT 对占用设备置 dispatchBlocked=true；RESUME/FAIL/CONFIRM_CANCEL 按规则解除（LOST 保持阻断）。
 *  - CR-03 派发：RESUME 先把旧活跃 DISPATCH 置 STOPPED，再建新派发（attemptNo+1、新 dispatchKey、
 *    previousDispatchKey 指向旧键），确保同一步骤单一活跃派发。
 *  - CR-04 预约/队列：START 为实际占用资源创建 ResourceReservation；各动作同步 QueueEntry；
 *    freeResources 释放设备/工位/共享区/预约；不得释放他人占用。
 *  - CR-05 授权：EXPERIMENTER 仅本人；REQUEST_CANCEL 仅申请人或 OPERATOR；FIELD 现场动作限所辖实验区。
 *  - CR-10 告警：raiseAlert 去重 + occurrenceCount；系统动作自动解决告警（保留系统原因、不覆盖已关闭信息）。
 *  - CR-11 归档：COMPLETE 生成真实本地报告文件（sha256/字节数/file:// URI），强制完成步骤写入审计与报告。
 */
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  ALGORITHM_STATUS_META,
  API_ROUTES,
  EXPERIMENT_ACTIONS,
  EXPERIMENT_STATUS_META,
  FLOW_VERSION_STATUS_META,
  allowedExperimentActions,
  createExperimentApplicationSchema,
  experimentActionSchema,
  experimentListQuerySchema,
  idParamSchema,
  type AlgorithmStatus,
  type DeviceType,
  type ExperimentActionCode,
  type ExperimentReservationDTO,
  type ExperimentStatus,
  type FlowVersionStatus,
} from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import {
  FORBIDDEN_APPLICATION_MESSAGE,
  FORBIDDEN_CANCEL_MESSAGE,
  FORBIDDEN_FIELD_AREA_MESSAGE,
  applicationScopeWhere,
  canFieldOperateArea,
  canReadApplication,
  canRequestCancel,
} from '../lib/access';
import { buildAuditData } from '../lib/audit';
import { raiseAlert, resolveActiveAlerts } from '../lib/alerts';
import { assertPermission, requireActor } from '../lib/auth';
import {
  applicationDetailInclude,
  applicationRefsInclude,
  buildApplicationAllowedActions,
  parseFlowSteps,
  toAuditDTO,
  toExperimentApplicationDTO,
  toExperimentApplicationDetailDTO,
} from '../lib/dto';
import {
  conflict,
  forbidden,
  isUniqueConstraintError,
  notFound,
  validationError,
} from '../lib/errors';
import { formatDateTime, formatTime } from '../lib/format';
import { nextDailyCode } from '../lib/ids';
import { AUTH_SECURITY } from '../lib/openapi';
import { createRunReportAsset, type ForcedCompletedStep } from '../lib/report';
import { isAlgorithmScopeAllowed } from '../lib/scope';
import { withTransactionRetry } from '../lib/tx';
import { ok, pageSlice, paginated } from '../lib/response';
import type { AuthContext } from '../types/auth';
import {
  loadApplicationLiveResourceIds,
  loadResourceOccupancy,
} from '../services/resource-occupancy';

/* -------------------------------------------------------------------------- */
/* 常量与纯函数                                                                */
/* -------------------------------------------------------------------------- */

type ActionName = ExperimentActionCode;

const ACTION_AUDIT_NAME: Record<ActionName, string> = {
  SCHEDULE: 'experiment.schedule',
  START: 'experiment.start',
  COMPLETE: 'experiment.complete',
  INTERRUPT: 'experiment.interrupt',
  RESUME: 'experiment.resume',
  FAIL: 'experiment.fail',
  REQUEST_CANCEL: 'experiment.request_cancel',
  CONFIRM_CANCEL: 'experiment.confirm_cancel',
  REJECT: 'experiment.reject',
};

/** 流程步骤 → 优先设备类型（仅用于筛选同类型设备） */
const DEVICE_TYPE_FOR_STEP: Record<string, DeviceType> = {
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

/** 预约窗口（START 建预约时的起止；预计 2 小时） */
const RESERVATION_WINDOW_MS = 2 * 60 * 60 * 1000;

const WAIT_NO_DEVICE = 'NO_AVAILABLE_DEVICE';

function statusLabel(status: string): string {
  return EXPERIMENT_STATUS_META[status as ExperimentStatus]?.label ?? status;
}

/** 根据中断备注推断 InterruptionRecord.type（LINK_LOST / SAFETY_INTERLOCK / MANUAL_TAKEOVER / STEP_FAILED / OTHER） */
export function inferInterruptionType(reason: string): string {
  if (/失联|心跳|断链|超时|断网/.test(reason)) return 'LINK_LOST';
  if (/联锁|安全|急停/.test(reason)) return 'SAFETY_INTERLOCK';
  if (/接管/.test(reason)) return 'MANUAL_TAKEOVER';
  if (/失败|滑落|异常/.test(reason)) return 'STEP_FAILED';
  return 'OTHER';
}

type Tx = Prisma.TransactionClient;

interface AcquiredDevice {
  id: string;
  code: string;
  name: string;
}

/**
 * CR-02 严格设备选择：仅 `AVAILABLE && ONLINE && !dispatchBlocked &&
 * 无其他申请/无主活动预约（RESERVED/ACTIVE/HELD）`，并用条件 updateMany（count=1）确认占用。
 * 无满足者返回 null（调用方不得降级选择占用/失联/维护设备）。
 * B-06 Phase 3：占用权威为预约，不再读取 currentApplicationId 投影。
 */
/** B-06 Phase 3：设备是否被其他申请/无主预约占用，以 RESERVED/ACTIVE/HELD 预约为权威。 */
async function hasConflictingDeviceReservation(
  tx: Tx,
  resourceId: string,
  applicationId: string,
): Promise<boolean> {
  const conflict = await tx.resourceReservation.findFirst({
    where: {
      resourceType: 'DEVICE',
      resourceId,
      status: { in: ['RESERVED', 'ACTIVE', 'HELD'] },
      OR: [{ applicationId: { not: applicationId } }, { applicationId: null }],
    },
    select: { id: true },
  });
  return Boolean(conflict);
}

async function acquireAvailableDevice(
  tx: Tx,
  labAreaId: string,
  stepCode: string | null | undefined,
  applicationId: string,
  preferredDeviceId?: string,
): Promise<AcquiredDevice | null> {
  const preferredType = stepCode ? DEVICE_TYPE_FOR_STEP[stepCode] : undefined;
  const activeMaintenance = await tx.maintenanceRecord.findMany({
    where: { resourceType: 'DEVICE', status: { in: ['PLANNED', 'IN_PROGRESS'] } },
    select: { resourceId: true },
  });
  const maintenanceBlockedIds = [...new Set(activeMaintenance.map((row) => row.resourceId))];
  // Phase 2：优先使用 SCHEDULE 阶段由 Scheduler 预留（RESERVED）的设备，避免重复建预约/跨设备分配
  if (preferredDeviceId && !maintenanceBlockedIds.includes(preferredDeviceId)) {
    const preferred = await tx.device.findFirst({
      where: {
        id: preferredDeviceId,
        labAreaId,
        ...(preferredType ? { type: preferredType } : {}),
        status: 'AVAILABLE',
        connectivity: 'ONLINE',
        dispatchBlocked: false,
        deletedAt: null,
      },
      select: { id: true, code: true, name: true },
    });
    if (preferred && !(await hasConflictingDeviceReservation(tx, preferred.id, applicationId))) {
      const updated = await tx.device.updateMany({
        where: {
          id: preferred.id,
          status: 'AVAILABLE',
          connectivity: 'ONLINE',
          dispatchBlocked: false,
          },
        data: { status: 'OCCUPIED', currentApplicationId: applicationId },
      });
      if (updated.count === 1) return preferred;
    }
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const candidates = await tx.device.findMany({
      where: {
        labAreaId,
        ...(preferredType ? { type: preferredType } : {}),
        status: 'AVAILABLE',
        connectivity: 'ONLINE',
        dispatchBlocked: false,
        id: { notIn: maintenanceBlockedIds },
      },
      orderBy: [{ code: 'asc' }, { id: 'asc' }],
      select: { id: true, code: true, name: true },
    });
    if (candidates.length === 0) return null;
    for (const candidate of candidates) {
      if (await hasConflictingDeviceReservation(tx, candidate.id, applicationId)) continue;
      // 条件占用：只有仍为 AVAILABLE+ONLINE+未阻断+未被他人占用时才成功
      const updated = await tx.device.updateMany({
        where: {
          id: candidate.id,
          status: 'AVAILABLE',
          connectivity: 'ONLINE',
          dispatchBlocked: false,
          },
        data: { status: 'OCCUPIED', currentApplicationId: applicationId },
      });
      if (updated.count === 1) {
        return { id: candidate.id, code: candidate.code, name: candidate.name };
      }
    }
  }
  return null;
}

/**
 * RESUME 时优先复用本申请仍由 ACTIVE/HELD 预约持有的设备（OCCUPIED、ONLINE、类型匹配、可恢复阻断），
 * 并解除中断阻断；找不到再尝试从可用池中申请新设备（B-06 Phase 3：不再读 currentApplicationId）。
 */
async function acquireDeviceForResume(
  tx: Tx,
  labAreaId: string,
  stepCode: string | null | undefined,
  applicationId: string,
): Promise<AcquiredDevice | null> {
  const preferredType = stepCode ? DEVICE_TYPE_FOR_STEP[stepCode] : undefined;
  const liveIds = await loadApplicationLiveResourceIds(tx, applicationId);
  const owned = await tx.device.findMany({
    where: {
      id: { in: liveIds.deviceIds },
      labAreaId,
      status: 'OCCUPIED',
      connectivity: 'ONLINE',
      ...(preferredType ? { type: preferredType } : {}),
      OR: [{ dispatchBlocked: false }, { blockReason: { in: ['INTERRUPTED', 'LINK_LOST'] } }],
    },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
    select: { id: true, code: true, name: true, dispatchBlocked: true, blockReason: true },
  });
  const device = owned[0];
  if (device) {
    if (device.dispatchBlocked || device.blockReason) {
      await tx.device.update({
        where: { id: device.id },
        data: { dispatchBlocked: false, blockReason: null },
      });
    }
    return { id: device.id, code: device.code, name: device.name };
  }
  return acquireAvailableDevice(tx, labAreaId, stepCode, applicationId);
}

/** INTERRUPT：对本申请占用的设备置 dispatchBlocked（LOST 保持 LOST；正常设备置 INTERRUPTED） */
async function blockOwnedDevices(tx: Tx, applicationId: string): Promise<string[]> {
  const liveIds = await loadApplicationLiveResourceIds(tx, applicationId);
  const devices = await tx.device.findMany({
    where: { id: { in: liveIds.deviceIds } },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
  });
  const blocked: string[] = [];
  for (const device of devices) {
    if (device.connectivity === 'LOST') {
      if (!device.dispatchBlocked || device.blockReason !== 'LOST') {
        await tx.device.update({
          where: { id: device.id },
          data: { dispatchBlocked: true, blockReason: 'LOST' },
        });
      }
      blocked.push(device.code);
      continue;
    }
    if (device.blockReason === 'MAINTENANCE' || device.blockReason === 'DISABLED') {
      blocked.push(device.code);
      continue;
    }
    if (!device.dispatchBlocked || device.blockReason !== 'INTERRUPTED') {
      await tx.device.update({
        where: { id: device.id },
        data: { dispatchBlocked: true, blockReason: 'INTERRUPTED' },
      });
    }
    blocked.push(device.code);
  }
  return blocked;
}

/** RESUME：解除本申请占用设备的中断阻断（LOST 保持阻断；MAINTENANCE/DISABLED 保持） */
async function unblockOwnedDevicesForResume(tx: Tx, applicationId: string): Promise<string[]> {
  const liveIds = await loadApplicationLiveResourceIds(tx, applicationId);
  const devices = await tx.device.findMany({
    where: { id: { in: liveIds.deviceIds } },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
  });
  const unblocked: string[] = [];
  for (const device of devices) {
    if (device.connectivity === 'LOST') {
      if (!device.dispatchBlocked || device.blockReason !== 'LOST') {
        await tx.device.update({
          where: { id: device.id },
          data: { dispatchBlocked: true, blockReason: 'LOST' },
        });
      }
      continue;
    }
    if (
      device.blockReason === 'MAINTENANCE' ||
      device.blockReason === 'DISABLED' ||
      device.blockReason === 'SAFETY_INTERLOCK' ||
      device.blockReason === 'MANUAL_TAKEOVER'
    ) {
      // 安全联锁 / 人工接管须走 R4 recovery-confirm，不得被普通 RESUME 隐式解除
      continue;
    }
    if (device.dispatchBlocked || device.blockReason) {
      await tx.device.update({
        where: { id: device.id },
        data: { dispatchBlocked: false, blockReason: null },
      });
      unblocked.push(device.code);
    }
  }
  return unblocked;
}

interface ReleasedResources {
  devices: string[];
  stations: string[];
  regions: string[];
  reservations: number;
}

/**
 * 释放某申请占用的资源（仅处理 ACTIVE/HELD 预约仍归属该申请的 resourceId，避免误释放他人占用）：
 *  - 设备：OCCUPIED→AVAILABLE、currentApplicationId=null；解除 INTERRUPTED/LINK_LOST 阻断；
 *    失联（LOST）设备保持 dispatchBlocked=true（blockReason=LOST）待现场恢复；
 *  - 工位/共享区 → FREE；预约（RESERVED/ACTIVE/HELD）→ RELEASED。
 */
async function freeResources(tx: Tx, applicationId: string, now: Date): Promise<ReleasedResources> {
  const liveIds = await loadApplicationLiveResourceIds(tx, applicationId);
  const devices = await tx.device.findMany({
    where: { id: { in: liveIds.deviceIds } },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
  });
  const releasedDevices: string[] = [];
  for (const device of devices) {
    const isLost = device.connectivity === 'LOST';
    const wasInterruptBlocked = device.blockReason === 'INTERRUPTED' || device.blockReason === 'LINK_LOST';
    const nextBlocked = isLost ? true : wasInterruptBlocked ? false : device.dispatchBlocked;
    const nextReason = isLost ? 'LOST' : wasInterruptBlocked ? null : device.blockReason;
    await tx.device.update({
      where: { id: device.id },
      data: {
        status: device.status === 'OCCUPIED' ? 'AVAILABLE' : device.status,
        currentApplicationId: null,
        dispatchBlocked: nextBlocked,
        blockReason: nextReason,
      },
    });
    releasedDevices.push(device.code);
  }
  const stations = await tx.station.findMany({
    where: { id: { in: liveIds.stationIds } },
    select: { code: true },
  });
  await tx.station.updateMany({
    where: { id: { in: liveIds.stationIds } },
    data: { status: 'FREE', currentApplicationId: null, currentRunId: null, holdReason: null },
  });
  const regions = await tx.sharedRegion.findMany({
    where: { id: { in: liveIds.regionIds } },
    select: { code: true },
  });
  await tx.sharedRegion.updateMany({
    where: { id: { in: liveIds.regionIds } },
    data: {
      status: 'FREE',
      currentApplicationId: null,
      holdReason: null,
    },
  });
  const reservations = await tx.resourceReservation.updateMany({
    where: { applicationId, status: { in: ['RESERVED', 'ACTIVE', 'HELD'] } },
    data: { status: 'RELEASED', updatedAt: now },
  });
  return {
    devices: releasedDevices,
    stations: stations.map((item) => item.code),
    regions: regions.map((item) => item.code),
    reservations: reservations.count,
  };
}

/** 同步 QueueEntry：将 WAITING/SCHEDULED 收敛到目标状态 */
async function closeQueueEntries(
  tx: Tx,
  applicationId: string,
  to: 'SCHEDULED' | 'CANCELLED',
  now: Date,
): Promise<number> {
  const result = await tx.queueEntry.updateMany({
    where: { applicationId, status: { in: ['WAITING', 'SCHEDULED'] } },
    data: { status: to, updatedAt: now },
  });
  return result.count;
}

/** 将申请的预约在指定状态集合间流转（INTERRUPT: ACTIVE/RESERVED→HELD；RESUME: HELD→ACTIVE；REQUEST_CANCEL: →HELD） */
async function shiftReservations(
  tx: Tx,
  applicationId: string,
  from: string[],
  to: string,
  now: Date,
): Promise<number> {
  const result = await tx.resourceReservation.updateMany({
    where: { applicationId, status: { in: from } },
    data: { status: to, updatedAt: now },
  });
  return result.count;
}

/** 为实际占用资源建立预约（CR-04） */
async function addReservation(
  tx: Tx,
  app: { id: string },
  run: { id: string },
  resourceType: 'DEVICE' | 'STATION' | 'SHARED_REGION',
  resourceId: string,
  resourceName: string,
  now: Date,
): Promise<string> {
  const code = await nextDailyCode(tx, 'RSV', now);
  await tx.resourceReservation.create({
    data: {
      code,
      runId: run.id,
      applicationId: app.id,
      resourceType,
      resourceId,
      resourceName,
      reservedFrom: now,
      reservedTo: new Date(now.getTime() + RESERVATION_WINDOW_MS),
      status: 'ACTIVE',
      source: 'PLATFORM',
      sourceRef: run.id,
    },
  });
  return code;
}

/* -------------------------------------------------------------------------- */
/* 路由                                                                        */
/* -------------------------------------------------------------------------- */

export const experimentRoutes: FastifyPluginAsyncZod = async (app) => {
  /** 读取详情并强制对象级读授权（EXPERIMENTER 仅本人；其余角色单项目可读） */
  const loadDetail = async (id: string, actor: AuthContext) => {
    const row = await app.prisma.experimentApplication.findUnique({
      where: { id },
      include: applicationDetailInclude,
    });
    if (!row) throw notFound('实验申请不存在');
    if (!canReadApplication(actor, row)) throw forbidden(FORBIDDEN_APPLICATION_MESSAGE);
    const auditRows = await app.prisma.auditLog.findMany({
      where: { entityType: 'ExperimentApplication', entityId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 20,
    });
    const reservationRows = await app.prisma.resourceReservation.findMany({
      where: { applicationId: id },
      orderBy: [{ reservedFrom: 'asc' }, { id: 'asc' }],
    });
    const allowedActions = buildApplicationAllowedActions(row.status, actor.permissions);
    return toExperimentApplicationDetailDTO({
      app: row,
      auditLogs: auditRows.map(toAuditDTO),
      allowedActions,
      reservations: reservationRows.map((reservation) => ({
        id: reservation.id,
        code: reservation.code,
        resourceType: reservation.resourceType as ExperimentReservationDTO['resourceType'],
        resourceId: reservation.resourceId,
        resourceName: reservation.resourceName,
        reservedFrom: reservation.reservedFrom.toISOString(),
        reservedTo: reservation.reservedTo.toISOString(),
        status: reservation.status,
        capacitySlot: reservation.capacitySlot,
      })),
    });
  };

  /* --------------------------------- 列表 --------------------------------- */
  app.get(
    API_ROUTES.experimentApplications,
    {
      preHandler: [app.authenticate, app.requirePermission('experiment:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['实验'],
        summary: '实验申请列表（分页；R1 仅本人）',
        description:
          '分页返回实验申请（含项目/实验区/模板/流程/算法/样件/申请人引用），默认按 createdAt 倒序（createdAt desc, id desc 稳定排序）。支持 status、labAreaId 与 search（匹配 code/name）筛选。数据范围（CR-05）：EXPERIMENTER（R1）仅返回本人申请；其余角色单项目内返回全部。',
        querystring: experimentListQuerySchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const query = request.query;
      const filters: Prisma.ExperimentApplicationWhereInput[] = [applicationScopeWhere(actor)];
      if (query.status) filters.push({ status: query.status });
      if (query.labAreaId) filters.push({ labAreaId: query.labAreaId });
      if (query.search) {
        filters.push({ OR: [
          { code: { contains: query.search, mode: 'insensitive' } },
          { name: { contains: query.search, mode: 'insensitive' } },
        ] });
      }
      const where: Prisma.ExperimentApplicationWhereInput = { AND: filters };
      const { skip, take } = pageSlice(query);
      const [rows, total] = await Promise.all([
        app.prisma.experimentApplication.findMany({
          where,
          include: applicationRefsInclude,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip,
          take,
        }),
        app.prisma.experimentApplication.count({ where }),
      ]);
      return paginated(rows.map(toExperimentApplicationDTO), total, query);
    },
  );

  /* --------------------------------- 详情 --------------------------------- */
  app.get(
    API_ROUTES.experimentApplications + '/:id',
    {
      preHandler: [app.authenticate, app.requirePermission('experiment:read')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['实验'],
        summary: '实验申请详情（含运行、步骤、事件、中断、派发、资料、审计与允许动作）',
        description:
          '返回 ExperimentApplicationDetailDTO：run / steps / events / interruptions / dispatchTasks / assets / auditLogs（该申请，倒序 20 条，createdAt desc, id desc）/ allowedActions（按当前用户权限计算）/ safetyNotice（安全边界提示）。对象级授权：EXPERIMENTER 仅可查看本人申请，他人申请返回 403 FORBIDDEN（统一文案）。不存在返回 404。',
        params: idParamSchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      return ok(await loadDetail(request.params.id, actor));
    },
  );

  /* --------------------------------- 创建 --------------------------------- */
  app.post(
    API_ROUTES.experimentApplications,
    {
      preHandler: [app.authenticate, app.requirePermission('experiment:create')],
      schema: {
        security: AUTH_SECURITY,
        tags: ['实验'],
        summary: '创建实验申请',
        description:
          '创建实机实验申请（experiment:create；新矩阵：R1/R2 可创建）。校验：模板存在、流程版本属于该模板且为 PUBLISHED、算法版本为 APPROVED 且 approvalScope 允许该实验区（为空则不限制）、样件/实验区存在；生成唯一编号 EXP-YYYYMMDD-NNNN（并发冲突自动重试）；status=PENDING、applicantId=当前用户（客户端传入的 status/applicantId 会被忽略）；写审计 experiment.create 并入队等待排期。返回 201 + ExperimentApplicationDetailDTO。',
        body: createExperimentApplicationSchema,
      },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const body = request.body;
      const now = new Date();
      const plannedStartAt = body.plannedStartAt ? new Date(body.plannedStartAt) : null;

      let createdId: string | null = null;
      for (let attempt = 0; attempt < 3 && !createdId; attempt += 1) {
        try {
          createdId = await withTransactionRetry(
            () =>
              app.prisma.$transaction(async (tx) => {
                // 注意：交互式事务内共用同一数据库连接，须顺序查询（并发 client.query 在 pg 8.23+ 会触发弃用告警）
                const template = await tx.experimentTemplate.findUnique({ where: { id: body.templateId } });
                const flowVersion = await tx.flowVersion.findUnique({ where: { id: body.flowVersionId } });
                const algorithm = await tx.algorithmVersion.findUnique({ where: { id: body.algorithmVersionId } });
                const sample = await tx.sample.findUnique({ where: { id: body.sampleId } });
                const labArea = await tx.labArea.findUnique({ where: { id: body.labAreaId } });

                const issues: Array<{ path: string[]; message: string }> = [];
                if (!template) issues.push({ path: ['templateId'], message: '实验模板不存在' });
                if (!flowVersion) issues.push({ path: ['flowVersionId'], message: '流程版本不存在' });
                if (!algorithm) issues.push({ path: ['algorithmVersionId'], message: '算法版本不存在' });
                if (!sample) issues.push({ path: ['sampleId'], message: '样件不存在' });
                if (!labArea) issues.push({ path: ['labAreaId'], message: '实验区不存在' });
                if (template && flowVersion && flowVersion.templateId !== template.id) {
                  issues.push({ path: ['flowVersionId'], message: '所选流程版本不属于该实验模板' });
                }
                if (flowVersion && flowVersion.status !== 'PUBLISHED') {
                  issues.push({
                    path: ['flowVersionId'],
                    message: `流程版本当前状态为「${FLOW_VERSION_STATUS_META[flowVersion.status as FlowVersionStatus]?.label ?? flowVersion.status}」，实机申请必须使用已发布（PUBLISHED）版本`,
                  });
                }
                if (algorithm && algorithm.status !== 'APPROVED') {
                  issues.push({
                    path: ['algorithmVersionId'],
                    message: `算法版本当前状态为「${ALGORITHM_STATUS_META[algorithm.status as AlgorithmStatus]?.label ?? algorithm.status}」，实机申请必须使用已批准（APPROVED）版本`,
                  });
                }
                if (template && labArea && template.projectId !== labArea.projectId) {
                  issues.push({ path: ['labAreaId'], message: '实验区不属于所选实验模板所在项目' });
                }
                const project = template
                  ? await tx.project.findUnique({ where: { id: template.projectId } })
                  : null;
                if (template && !project) {
                  issues.push({ path: ['templateId'], message: '实验模板所属项目不存在' });
                }
                if (
                  algorithm &&
                  algorithm.status === 'APPROVED' &&
                  labArea &&
                  project &&
                  !isAlgorithmScopeAllowed(algorithm.approvalScope, {
                    labAreaName: labArea.name,
                    labAreaCode: labArea.code,
                    projectName: project.name,
                    projectCode: project.code,
                  })
                ) {
                  issues.push({
                    path: ['algorithmVersionId'],
                    message: `算法版本「${algorithm.name} v${algorithm.version}」批准适用范围不包含实验区「${labArea.name}」`,
                  });
                }
                if (issues.length > 0 || !template || !flowVersion || !algorithm || !sample || !labArea || !project) {
                  throw validationError(
                    `实验申请校验未通过：${issues.map((issue) => issue.message).join('；') || '关联数据不完整'}`,
                    issues,
                  );
                }

                const code = await nextDailyCode(tx, 'EXP', now);
                const application = await tx.experimentApplication.create({
                  data: {
                    code,
                    name: body.name,
                    status: 'PENDING',
                    priority: body.priority,
                    note: body.note?.trim() || null,
                    plannedStartAt,
                    waitReasonCode: 'PENDING_SCHEDULE',
                    waitReasonDetail: '等待运营负责人确认资源并排期',
                    projectId: project.id,
                    labAreaId: labArea.id,
                    templateId: template.id,
                    flowVersionId: flowVersion.id,
                    algorithmVersionId: algorithm.id,
                    sampleId: sample.id,
                    applicantId: actor.id,
                    configSnapshot: {
                      schema_version: '1.0',
                      project: project.code,
                      labArea: labArea.code,
                      template: template.code,
                      flowVersion: flowVersion.version,
                      algorithmVersion: `${algorithm.name} v${algorithm.version}`,
                      sample: sample.code,
                      priority: body.priority,
                      plannedStartAt: plannedStartAt ? plannedStartAt.toISOString() : null,
                    },
                    statusUpdatedAt: now,
                  },
                });

                await tx.queueEntry.create({
                  data: {
                    applicationId: application.id,
                    priority: body.priority,
                    status: 'WAITING',
                    waitReasonCode: 'PENDING_SCHEDULE',
                    waitReasonDetail: '等待运营负责人确认资源并排期',
                    enqueuedAt: now,
                  },
                });

                await tx.auditLog.create({
                  data: buildAuditData(actor, {
                    action: 'experiment.create',
                    entityType: 'ExperimentApplication',
                    entityId: application.id,
                    summary: `提交实验申请 ${code}「${body.name}」：${labArea.name}，优先级 ${body.priority}；模板「${template.name}」/ 流程 v${flowVersion.version} / 算法「${algorithm.name} v${algorithm.version}」/ 样件 ${sample.code}${plannedStartAt ? `，计划 ${formatDateTime(plannedStartAt)} 开工` : ''}`,
                    details: {
                      code,
                      priority: body.priority,
                      templateId: template.id,
                      flowVersionId: flowVersion.id,
                      algorithmVersionId: algorithm.id,
                      sampleId: sample.id,
                      labAreaId: labArea.id,
                    },
                  }),
                });
                return application.id;
              }),
            { attempts: 3, baseDelayMs: 40 },
          );
        } catch (error) {
          if (isUniqueConstraintError(error) && attempt < 2) {
            // 当日编号并发生成冲突：重试
            continue;
          }
          throw error;
        }
      }
      if (!createdId) throw conflict('实验申请编号生成冲突，请重试');

      const detail = await loadDetail(createdId, actor);
      request.log.info({ applicationId: createdId, code: detail.code }, '创建实验申请成功');
      return reply.code(201).send(ok(detail));
    },
  );

  /* ------------------------------ 状态流转动作 ----------------------------- */
  app.post(
    API_ROUTES.experimentApplications + '/:id/actions',
    {
      preHandler: [app.authenticate],
      schema: {
        security: AUTH_SECURITY,
        tags: ['实验'],
        summary: '执行实验状态流转动作',
        description:
          '按 shared EXPERIMENT_ACTIONS 状态机执行动作：SCHEDULE / START / COMPLETE / INTERRUPT / RESUME / FAIL / REQUEST_CANCEL / CONFIRM_CANCEL / REJECT。动作不存在→400；无权限→403；对象级授权（CR-05）：EXPERIMENTER 仅本人申请、REQUEST_CANCEL 仅申请人本人或 OPERATOR、FIELD 现场动作（INTERRUPT/RESUME/FAIL/CONFIRM_CANCEL）仅限其所辖实验区；状态不允许→409（message 含当前状态与允许动作）。事务内对申请行加锁（FOR UPDATE）并串行执行：更新申请/运行/步骤/派发/中断/告警/资源/预约/队列/资料并写审计；并发冲突有限重试，最终仍冲突返回 409（不返回 500）；返回最新 ExperimentApplicationDetailDTO。执行失败不得 RUNNING→FAILED（须先 INTERRUPT，再 FAIL）；REJECT 直接 PENDING→CANCELLED（cancelType=REJECTED）；REQUEST_CANCEL 进入 CANCELLING 后由 CONFIRM_CANCEL 收口；RESUME 关闭旧派发并新建（attemptNo+1、previousDispatchKey）。',
        params: idParamSchema,
        body: experimentActionSchema,
      },
    },
    async (request) => {
      const actor = requireActor(request);
      const action = request.body.action;
      const note = request.body.note?.trim() || '';
      const meta = EXPERIMENT_ACTIONS[action];
      const appId = request.params.id;

      // 1) 动作权限（按动作所需 PermissionCode；不足 → 403）
      assertPermission(
        actor,
        meta.permission,
        `当前账号无权执行「${meta.label}」操作（缺少权限：${meta.permission}）`,
      );

      // 2) 预检（对象级授权 + 当前状态）→ 事务内加锁后再次校验，保证并发安全
      const snapshot = await app.prisma.experimentApplication.findUnique({ where: { id: appId } });
      if (!snapshot) throw notFound('实验申请不存在');
      if (
        (meta.permission === 'experiment:field' || meta.permission === 'experiment:confirm_cancel') &&
        !canFieldOperateArea(actor, snapshot.labAreaId)
      ) {
        throw forbidden(FORBIDDEN_FIELD_AREA_MESSAGE);
      }
      if (!canReadApplication(actor, snapshot)) throw forbidden(FORBIDDEN_APPLICATION_MESSAGE);
      if (action === 'REQUEST_CANCEL' && !canRequestCancel(actor, snapshot)) {
        throw forbidden(FORBIDDEN_CANCEL_MESSAGE);
      }
      if (!meta.from.includes(snapshot.status as ExperimentStatus)) {
        const allowed = allowedExperimentActions(snapshot.status as ExperimentStatus, actor.permissions);
        throw conflict(
          `当前状态「${statusLabel(snapshot.status)}」不允许执行「${meta.label}」；当前允许动作：${
            allowed.length > 0 ? allowed.map((code) => EXPERIMENT_ACTIONS[code].label).join('、') : '无'
          }`,
          {
            currentStatus: snapshot.status,
            action,
            allowedActions: allowed,
            targetStatus: meta.to,
          },
        );
      }

      // 3) 事务内执行（行锁 + 有限重试；并发失败不返回 500）
      const outcome = await withTransactionRetry(
        () =>
          app.prisma.$transaction(
            async (tx) => {
              // CR-01：对申请行加排他锁；同一申请的所有动作/审批/告警处理按固定顺序串行化
              const locked = await tx.$queryRaw<Array<{ id: string }>>`
                SELECT id FROM "experiment_application" WHERE id = ${appId} FOR UPDATE
              `;
              if (locked.length === 0) throw notFound('实验申请不存在');

              const current = await tx.experimentApplication.findUnique({
                where: { id: appId },
                include: { run: true },
              });
              if (!current) throw notFound('实验申请不存在');

              // 锁内复核对象级授权与状态（防止预检后状态/归属变化）
              if (
                (meta.permission === 'experiment:field' ||
                  meta.permission === 'experiment:confirm_cancel') &&
                !canFieldOperateArea(actor, current.labAreaId)
              ) {
                throw forbidden(FORBIDDEN_FIELD_AREA_MESSAGE);
              }
              if (!canReadApplication(actor, current)) throw forbidden(FORBIDDEN_APPLICATION_MESSAGE);
              if (action === 'REQUEST_CANCEL' && !canRequestCancel(actor, current)) {
                throw forbidden(FORBIDDEN_CANCEL_MESSAGE);
              }
              const fromStatus = current.status as ExperimentStatus;
              if (!meta.from.includes(fromStatus)) {
                const allowed = allowedExperimentActions(fromStatus, actor.permissions);
                throw conflict(
                  `当前状态「${statusLabel(fromStatus)}」不允许执行「${meta.label}」；当前允许动作：${
                    allowed.length > 0 ? allowed.map((code) => EXPERIMENT_ACTIONS[code].label).join('、') : '无'
                  }`,
                  { currentStatus: fromStatus, action, allowedActions: allowed, targetStatus: meta.to },
                );
              }

              const now = new Date();
              let run = current.run;
              const appExtra: Prisma.ExperimentApplicationUncheckedUpdateInput = {};
              const extraDetails: Record<string, string | number | boolean | null | string[] | Array<Record<string, string>>> = {};
              let auditSummary = '';

              switch (action) {
                /* ------------------------------ 排期 ------------------------------ */
                case 'SCHEDULE': {
                  await closeQueueEntries(tx, current.id, 'SCHEDULED', now);
                  appExtra.waitReasonCode = null;
                  appExtra.waitReasonDetail = null;
                  extraDetails['queueEntries'] = 'SCHEDULED';
                  auditSummary = `排期实验 ${current.code}：资源与排期确认，进入已排期${
                    current.plannedStartAt ? `（计划 ${formatDateTime(current.plannedStartAt)} 开工）` : ''
                  }${note ? `；备注：${note}` : ''}`;
                  break;
                }

                /* ------------------------------ 开工 ------------------------------ */
                case 'START': {
                  // B-06：离开排队/等待阶段后关闭活动队列项（CANCELLED 仅表示不再参与队列，不代表申请取消）。
                  await closeQueueEntries(tx, current.id, 'CANCELLED', now);

                  if (run) {
                    run = await tx.experimentRun.update({
                      where: { id: run.id },
                      data: {
                        status: 'RUNNING',
                        startedAt: run.startedAt ?? now,
                        endedAt: null,
                        lastEventAt: now,
                        lastEventReceivedAt: now,
                      },
                    });
                    appExtra.waitReasonCode = null;
                    appExtra.waitReasonDetail = null;
                    auditSummary = `开工实验 ${current.code}：运行 ${run.runNo} 进入进行中${note ? `；备注：${note}` : ''}`;
                    break;
                  }

                  const flow = await tx.flowVersion.findUnique({ where: { id: current.flowVersionId } });
                  const steps = parseFlowSteps(flow?.steps);
                  const firstStep = steps[0] ?? null;

                  // Phase 2：优先承接 SCHEDULED 阶段的 RESERVED 设备预约
                  const reservedDeviceReservation = await tx.resourceReservation.findFirst({
                    where: { applicationId: current.id, resourceType: 'DEVICE', status: 'RESERVED' },
                    orderBy: [{ reservedFrom: 'asc' }, { id: 'asc' }],
                  });
                  // CR-02：严格选设备；无满足者不派发（PENDING + 等待原因）
                  const device = firstStep
                    ? await acquireAvailableDevice(
                        tx,
                        current.labAreaId,
                        firstStep.code,
                        current.id,
                        reservedDeviceReservation?.resourceId,
                      )
                    : null;

                  const runNo = await nextDailyCode(tx, 'RUN', now);
                  run = await tx.experimentRun.create({
                    data: {
                      runNo,
                      applicationId: current.id,
                      labAreaId: current.labAreaId,
                      flowVersionId: current.flowVersionId,
                      algorithmVersionId: current.algorithmVersionId,
                      status: 'RUNNING',
                      startedAt: now,
                      lastEventAt: now,
                      lastEventReceivedAt: now,
                      archiveStatus: 'NOT_ARCHIVED',
                      configSnapshot: {
                        schema_version: '1.0',
                        flowVersionId: current.flowVersionId,
                        algorithmVersionId: current.algorithmVersionId,
                        startedAt: now.toISOString(),
                      },
                    },
                  });

                  // 按流程版本 steps 创建 StepRecord：首步 RUNNING，其余 PENDING
                  let firstStepRecordId: string | null = null;
                  for (const step of steps) {
                    const isFirst = firstStep !== null && step.order === firstStep.order;
                    const record = await tx.stepRecord.create({
                      data: {
                        runId: run.id,
                        order: step.order,
                        code: step.code,
                        name: step.name,
                        description: step.description ?? null,
                        requiredConfirmation: step.requiredConfirmation,
                        status: isFirst ? 'RUNNING' : 'PENDING',
                        startedAt: isFirst ? now : null,
                        assignedDeviceId: isFirst ? (device?.id ?? null) : null,
                      },
                    });
                    if (isFirst) firstStepRecordId = record.id;
                  }

                  // 首步派发任务 + 占用资源 + 预约（CR-02/CR-04）
                  const reservationCodes: string[] = [];
                  let dispatchTaskNo: string | null = null;
                  let waitReason: string | null = null;

                  if (firstStep && firstStepRecordId) {
                    const waitDetail = device
                      ? null
                      : `首步「${firstStep.name}」暂无可用同类设备（需 AVAILABLE + ONLINE + 未被占用）`;
                    waitReason = device ? null : WAIT_NO_DEVICE;
                    const taskNo = await nextDailyCode(tx, 'DSP', now);
                    dispatchTaskNo = taskNo;
                    await tx.dispatchTask.create({
                      data: {
                        taskNo,
                        runId: run.id,
                        stepRecordId: firstStepRecordId,
                        action: 'DISPATCH',
                        deviceId: device?.id ?? null,
                        deviceName: device?.name ?? null,
                        status: device ? 'DISPATCHED' : 'PENDING',
                        attemptNo: 1,
                        dispatchKey: `${taskNo}-a1`,
                        previousDispatchKey: null,
                        commandPayload: {
                          applicationCode: current.code,
                          runNo,
                          stepOrder: firstStep.order,
                          stepCode: firstStep.code,
                          stepName: firstStep.name,
                          waitReasonCode: waitReason,
                          waitReasonDetail: waitDetail,
                        },
                        ackStatus: 'UNKNOWN',
                        verificationRequired: false,
                        waitReasonCode: waitReason,
                        waitReasonDetail: waitDetail,
                        dispatchedAt: device ? now : null,
                      },
                    });
                    extraDetails['dispatchTaskNo'] = taskNo;

                    if (device) {
                      if (reservedDeviceReservation && reservedDeviceReservation.resourceId === device.id) {
                        // 复用排期阶段预约：RESERVED → ACTIVE（不新建重叠预约）
                        await tx.resourceReservation.update({
                          where: { id: reservedDeviceReservation.id },
                          data: { status: 'ACTIVE', runId: run.id, sourceRef: run.id, updatedBy: actor.id, updatedAt: now },
                        });
                        reservationCodes.push(reservedDeviceReservation.code);
                      } else {
                        reservationCodes.push(
                          await addReservation(tx, current, run, 'DEVICE', device.id, device.name, now),
                        );
                      }
                      if (reservedDeviceReservation && reservedDeviceReservation.resourceId !== device.id) {
                        await tx.resourceReservation.updateMany({
                          where: { id: reservedDeviceReservation.id, status: 'RESERVED' },
                          data: { status: 'RELEASED', releaseReason: 'START_REALLOCATED', updatedAt: now },
                        });
                      }
                      extraDetails['deviceCode'] = device.code;
                    } else if (reservedDeviceReservation) {
                      // 无可用设备时不保留已无法承接的预约，避免占用他人排期
                      await tx.resourceReservation.updateMany({
                        where: { id: reservedDeviceReservation.id, status: 'RESERVED' },
                        data: { status: 'RELEASED', releaseReason: 'START_NO_DEVICE', updatedAt: now },
                      });
                    }

                    // 占用空闲工位（条件更新，避免抢占）
                    const freeStation = await tx.station.findFirst({
                      where: { labAreaId: current.labAreaId, status: 'FREE' },
                      orderBy: [{ code: 'asc' }, { id: 'asc' }],
                    });
                    if (freeStation) {
                      const occupied = await tx.station.updateMany({
                        where: { id: freeStation.id, status: 'FREE' },
                        data: {
                          status: 'OCCUPIED',
                          currentApplicationId: current.id,
                          currentRunId: run.id,
                          holdReason: null,
                        },
                      });
                      if (occupied.count === 1) {
                        reservationCodes.push(
                          await addReservation(tx, current, run, 'STATION', freeStation.id, freeStation.name, now),
                        );
                        extraDetails['stationCode'] = freeStation.code;
                      }
                    }

                    // 占用空闲共享区域（条件更新）
                    const freeRegion = await tx.sharedRegion.findFirst({
                      where: { labAreaId: current.labAreaId, status: 'FREE' },
                      orderBy: [{ code: 'asc' }, { id: 'asc' }],
                    });
                    if (freeRegion) {
                      const occupied = await tx.sharedRegion.updateMany({
                        where: { id: freeRegion.id, status: 'FREE' },
                        data: {
                          status: 'OCCUPIED',
                          currentApplicationId: current.id,
                          holdReason: null,
                        },
                      });
                      if (occupied.count === 1) {
                        reservationCodes.push(
                          await addReservation(tx, current, run, 'SHARED_REGION', freeRegion.id, freeRegion.name, now),
                        );
                        extraDetails['sharedRegionCode'] = freeRegion.code;
                      }
                    }
                  }

                  appExtra.waitReasonCode = waitReason;
                  appExtra.waitReasonDetail =
                    waitReason === WAIT_NO_DEVICE
                      ? `首步「${firstStep?.name ?? '—'}」暂无可用同类设备（需 AVAILABLE + ONLINE + 未被占用）`
                      : null;
                  if (reservationCodes.length > 0) extraDetails['reservationCodes'] = reservationCodes;

                  auditSummary = `开工实验 ${current.code}：创建运行 ${run.runNo}，首步「${firstStep?.name ?? '—'}」${
                    device
                      ? `已派发至 ${device.code}（${device.name}）`
                      : `暂无可用设备，派发任务 ${dispatchTaskNo ?? '—'} 待派发（等待原因 ${WAIT_NO_DEVICE}）`
                  }${reservationCodes.length > 0 ? `；建立资源预约 ${reservationCodes.join('、')}` : ''}${
                    note ? `；备注：${note}` : ''
                  }`;
                  break;
                }

                /* ------------------------------ 完成 ------------------------------ */
                case 'COMPLETE': {
                  if (!run) throw conflict('实验尚未创建运行，无法完成');
                  const steps = await tx.stepRecord.findMany({
                    where: { runId: run.id },
                    orderBy: [{ order: 'asc' }],
                  });
                  // CR-11：记录被强制完成的步骤（非 COMPLETED），写入审计与报告
                  const forcedCompletedSteps: ForcedCompletedStep[] = steps
                    .filter((step) => step.status !== 'COMPLETED')
                    .map((step) => ({
                      order: step.order,
                      code: step.code,
                      name: step.name,
                      previousStatus: step.status,
                    }));
                  for (const step of steps) {
                    if (step.status !== 'COMPLETED') {
                      await tx.stepRecord.update({
                        where: { id: step.id },
                        data: {
                          status: 'COMPLETED',
                          startedAt: step.startedAt ?? now,
                          endedAt: now,
                          result: step.result ?? '由运营负责人确认完成',
                        },
                      });
                    }
                  }
                  await tx.dispatchTask.updateMany({
                    where: { runId: run.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
                    data: { status: 'COMPLETED', verificationRequired: false },
                  });

                  // 真实本地报告文件 + 真实资产（CR-11）
                  const report = await createRunReportAsset(tx, {
                    runId: run.id,
                    conclusion: 'PASS',
                    forcedCompletedSteps,
                    archivedBy: `${actor.displayName}（${actor.roleName}）`,
                    now,
                  });

                  await tx.experimentRun.update({
                    where: { id: run.id },
                    data: {
                      status: 'COMPLETED',
                      endedAt: now,
                      lastEventAt: now,
                      lastEventReceivedAt: now,
                      archiveStatus: report.archiveStatus,
                      dataCompleteness: report.dataCompleteness,
                      resultSummary: {
                        conclusion: 'PASS',
                        steps: steps.length,
                        requiredAssets: report.requiredAssets,
                        missingAssets: report.missingAssets,
                        forcedCompletedSteps: forcedCompletedSteps.map((step) => `${step.order}:${step.code}`),
                        reportAssetCode: report.assetCode,
                        reportFileName: report.fileName,
                        reportChecksum: report.checksum,
                        archivedAt: now.toISOString(),
                      },
                    },
                  });
                  const released = await freeResources(tx, current.id, now);
                  // CR-04：终态收口队列（COMPLETED 不得残留 SCHEDULED/WAITING 队列项）
                  const closedQueues = await closeQueueEntries(tx, current.id, 'CANCELLED', now);
                  extraDetails['closedQueueEntries'] = closedQueues;
                  extraDetails['forcedCompletedSteps'] = forcedCompletedSteps.map(
                    (step) => `${step.order}:${step.code}（原 ${step.previousStatus}）`,
                  );
                  extraDetails['reportAssetCode'] = report.assetCode;
                  extraDetails['reportFileName'] = report.fileName;
                  extraDetails['reportSizeBytes'] = report.sizeBytes;
                  extraDetails['reportChecksum'] = report.checksum;
                  extraDetails['reportStorageUri'] = report.storageUri;
                  extraDetails['archiveStatus'] = report.archiveStatus;
                  extraDetails['dataCompleteness'] = report.dataCompleteness;
                  extraDetails['missingAssets'] = report.missingAssets;
                  extraDetails['releasedDevices'] = released.devices;
                  extraDetails['releasedStations'] = released.stations;
                  extraDetails['releasedRegions'] = released.regions;
                  extraDetails['releasedReservations'] = released.reservations;
                  auditSummary = `完成实验 ${current.code}：${steps.length} 个步骤全部完成${
                    forcedCompletedSteps.length > 0
                      ? `（强制完成 ${forcedCompletedSteps.length} 步：${forcedCompletedSteps.map((step) => `${step.order}「${step.name}」`).join('、')}；原状态 ${forcedCompletedSteps.map((step) => `${step.order}:${step.previousStatus}`).join('、')}）`
                      : ''
                  }；生成真实归档报告 ${report.fileName}（${report.sizeBytes} 字节，sha256 ${report.checksum.slice(0, 12)}…）；归档状态 ${report.archiveStatus}，资料完整率 ${report.dataCompleteness}%${
                    report.missingAssets > 0 ? `（缺失 ${report.missingAssets} 项）` : ''
                  }；释放资源与预约（设备 ${released.devices.length}、工位 ${released.stations.length}、共享区 ${released.regions.length}、预约 ${released.reservations}）；队列项收口 ${closedQueues} 条${
                    note ? `；备注：${note}` : ''
                  }`;
                  break;
                }

                /* ------------------------------ 中断 ------------------------------ */
                case 'INTERRUPT': {
                  if (!run) throw conflict('实验尚未创建运行，无法标记中断');
                  const reason = note || '现场异常/失联待核实';
                  const runningStep = await tx.stepRecord.findFirst({
                    where: { runId: run.id, status: 'RUNNING' },
                    orderBy: [{ order: 'asc' }],
                  });
                  const openStep =
                    runningStep ??
                    (await tx.stepRecord.findFirst({
                      where: { runId: run.id, status: { not: 'COMPLETED' } },
                      orderBy: [{ order: 'asc' }],
                    }));
                  if (openStep) {
                    await tx.stepRecord.update({
                      where: { id: openStep.id },
                      data: { status: 'WAITING_CONFIRM', result: `中断待核实：${reason}` },
                    });
                  }

                  // 受影响资源快照（本申请占用）
                  const liveIds = await loadApplicationLiveResourceIds(tx, current.id);
                  const ownedDevices = await tx.device.findMany({
                    where: { id: { in: liveIds.deviceIds } },
                    orderBy: [{ code: 'asc' }],
                    select: { id: true, code: true, name: true, connectivity: true },
                  });
                  const ownedStations = await tx.station.findMany({
                    where: { id: { in: liveIds.stationIds } },
                    select: { id: true, code: true },
                  });
                  const ownedRegions = await tx.sharedRegion.findMany({
                    where: { id: { in: liveIds.regionIds } },
                    select: { id: true, code: true },
                  });
                  const affectedResources = [
                    ...ownedDevices.map((d) => ({ type: 'DEVICE', id: d.id, code: d.code, name: d.name })),
                    ...ownedStations.map((s) => ({ type: 'STATION', id: s.id, code: s.code })),
                    ...ownedRegions.map((r) => ({ type: 'SHARED_REGION', id: r.id, code: r.code })),
                  ];

                  const interruptionType = inferInterruptionType(reason);
                  const interruptionCode = await nextDailyCode(tx, 'INT', now);
                  const interruption = await tx.interruptionRecord.create({
                    data: {
                      code: interruptionCode,
                      runId: run.id,
                      type: interruptionType,
                      severity: 'HIGH',
                      reason,
                      status: 'PENDING_VERIFY',
                      startedAt: now,
                      handlerId: actor.id,
                      handlerName: actor.displayName,
                      lastKnownState: {
                        runNo: run.runNo,
                        step: openStep ? `${openStep.order} ${openStep.name}` : null,
                        applicationCode: current.code,
                        devices: ownedDevices.map((d) => ({ code: d.code, connectivity: d.connectivity })),
                      },
                      affectedResources,
                      resourceHoldFlag: true,
                    },
                  });

                  // CR-02：占用设备置 dispatchBlocked（LOST→LOST，正常→INTERRUPTED）
                  const blockedDevices = await blockOwnedDevices(tx, current.id);
                  await tx.station.updateMany({
                    where: { id: { in: ownedStations.map((station) => station.id) } },
                    data: { status: 'HELD', holdReason: 'INTERRUPTED_LOST' },
                  });
                  await tx.sharedRegion.updateMany({
                    where: { id: { in: ownedRegions.map((region) => region.id) } },
                    data: { status: 'HELD', holdReason: 'INTERRUPTED_LOST' },
                  });
                  await shiftReservations(tx, current.id, ['ACTIVE', 'RESERVED'], 'HELD', now);
                  await tx.dispatchTask.updateMany({
                    where: { runId: run.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
                    data: { verificationRequired: true },
                  });
                  await tx.experimentRun.update({
                    where: { id: run.id },
                    data: { status: 'INTERRUPTED', lastEventAt: now, lastEventReceivedAt: now },
                  });

                  // CR-10：告警去重（同 dedupeKey 且 OPEN/IN_PROGRESS → 累加 occurrenceCount）
                  const activeTask = await tx.dispatchTask.findFirst({
                    where: {
                      runId: run.id,
                      deviceId: { not: null },
                      action: 'DISPATCH',
                      status: { in: ['DISPATCHED', 'RUNNING'] },
                    },
                    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                    select: { deviceId: true },
                  });
                  const alertLevel =
                    interruptionType === 'LINK_LOST' || interruptionType === 'SAFETY_INTERLOCK'
                      ? 'CRITICAL'
                      : 'WARNING';
                  const { alert, created: alertCreated } = await raiseAlert(tx, {
                    dedupeKey: `EXPERIMENT:${current.code}:INTERRUPTED`,
                    level: alertLevel,
                    title: `实验 ${current.code} 中断待核对`,
                    message: `实验 ${current.code} 在执行步骤 ${
                      openStep ? `${openStep.order}「${openStep.name}」` : '（未知步骤）'
                    }时发生中断（原因：${reason}）；已保留现场占用、阻断相关设备并停止后续派发，等待现场核实后恢复或异常结束。`,
                    source: 'EXPERIMENT',
                    applicationId: current.id,
                    deviceId: activeTask?.deviceId ?? ownedDevices[0]?.id ?? null,
                    interruptionId: interruption.id,
                    now,
                  });

                  extraDetails['interruptionCode'] = interruptionCode;
                  extraDetails['interruptionType'] = interruptionType;
                  extraDetails['alertCode'] = alert.code;
                  extraDetails['alertRepeated'] = !alertCreated;
                  extraDetails['alertOccurrenceCount'] = alert.occurrenceCount;
                  extraDetails['blockedDevices'] = blockedDevices;
                  extraDetails['heldStations'] = ownedStations.map((s) => s.code);
                  extraDetails['heldRegions'] = ownedRegions.map((r) => r.code);
                  auditSummary = `标记实验 ${current.code} 中断：步骤 ${
                    openStep ? `${openStep.order}「${openStep.name}」` : '—'
                  } 待核实（原因：${reason}，类型 ${interruptionType}）；保留现场占用并阻断设备 ${
                    blockedDevices.length > 0 ? blockedDevices.join('、') : '（无占用设备）'
                  }，工位/共享区置 HELD；告警 ${alert.code}${
                    alertCreated ? '' : `（重复触发，occurrenceCount=${alert.occurrenceCount}，不新建）`
                  }`;
                  break;
                }

                /* ------------------------------ 核实恢复 --------------------------- */
                case 'RESUME': {
                  if (!run) throw conflict('实验尚未创建运行，无法恢复');
                  const openInterruption = await tx.interruptionRecord.findFirst({
                    where: { runId: run.id, status: { in: ['OPEN', 'IN_PROGRESS', 'PENDING_VERIFY'] } },
                    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
                  });
                  const resolveNote = note || '现场核实通过，恢复执行';
                  if (openInterruption) {
                    await tx.interruptionRecord.update({
                      where: { id: openInterruption.id },
                      data: {
                        status: 'RESOLVED',
                        resolvedAt: now,
                        verifiedAt: now,
                        handlerId: actor.id,
                        handlerName: actor.displayName,
                        resumeDecision: 'CONTINUE',
                        verifyResult: { can_continue: true, note: resolveNote },
                        resourceHoldFlag: false,
                      },
                    });
                  }
                  const resolvedAlerts = await resolveActiveAlerts(tx, {
                    where: openInterruption
                      ? { interruptionId: openInterruption.id }
                      : { applicationId: current.id, source: 'EXPERIMENT' },
                    resolutionNote: `系统自动解决：现场核实后恢复执行（实验 ${current.code}；操作人 ${actor.displayName}${
                      note ? `；核实意见：${note}` : ''
                    }）`,
                    resolvedById: null,
                    resolvedByName: '系统自动',
                    now,
                  });

                  // 解除设备阻断（LOST 保持阻断）；HELD 资源恢复占用；预约 HELD→ACTIVE
                  const liveIds = await loadApplicationLiveResourceIds(tx, current.id);
                  const unblockedDevices = await unblockOwnedDevicesForResume(tx, current.id);
                  await tx.station.updateMany({
                    where: { id: { in: liveIds.stationIds }, status: 'HELD' },
                    data: { status: 'OCCUPIED', holdReason: null },
                  });
                  await tx.sharedRegion.updateMany({
                    where: { id: { in: liveIds.regionIds }, status: 'HELD' },
                    data: { status: 'OCCUPIED', holdReason: null },
                  });
                  const resumedReservations = await shiftReservations(tx, current.id, ['HELD'], 'ACTIVE', now);

                  // CR-03：先关闭该 run 旧活跃派发（DISPATCH/STOP 全部 STOPPED），再建新派发
                  const oldActiveTasks = await tx.dispatchTask.findMany({
                    where: { runId: run.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
                    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                    select: { id: true, taskNo: true, action: true, deviceId: true, deviceName: true },
                  });
                  await tx.dispatchTask.updateMany({
                    where: { runId: run.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
                    data: {
                      status: 'STOPPED',
                      stopRequestedAt: now,
                      stopAckAt: now,
                      stopReason: 'OTHER',
                      stopConfirm: 'CONFIRMED',
                      verificationRequired: false,
                    },
                  });

                  const nextStep = await tx.stepRecord.findFirst({
                    where: { runId: run.id, status: { not: 'COMPLETED' } },
                    orderBy: [{ order: 'asc' }],
                  });
                  let dispatchTaskNo: string | null = null;
                  let attemptNo: number | null = null;
                  let previousDispatchKey: string | null = null;
                  let resumedDevice: AcquiredDevice | null = null;

                  if (nextStep) {
                    const previousDispatch = await tx.dispatchTask.findFirst({
                      where: { runId: run.id, stepRecordId: nextStep.id, action: 'DISPATCH' },
                      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                      select: { attemptNo: true, dispatchKey: true },
                    });
                    attemptNo = (previousDispatch?.attemptNo ?? 0) + 1;
                    previousDispatchKey = previousDispatch?.dispatchKey ?? null;

                    resumedDevice = await acquireDeviceForResume(
                      tx,
                      current.labAreaId,
                      nextStep.code,
                      current.id,
                    );
                    await tx.stepRecord.update({
                      where: { id: nextStep.id },
                      data: {
                        status: 'RUNNING',
                        startedAt: nextStep.startedAt ?? now,
                        result: null,
                        assignedDeviceId: resumedDevice?.id ?? nextStep.assignedDeviceId ?? null,
                      },
                    });

                    const waitReason = resumedDevice ? null : WAIT_NO_DEVICE;
                    const waitDetail = resumedDevice
                      ? null
                      : `步骤 ${nextStep.order}「${nextStep.name}」暂无可用同类设备（需 AVAILABLE + ONLINE + 未被占用）`;
                    const taskNo = await nextDailyCode(tx, 'DSP', now);
                    dispatchTaskNo = taskNo;
                    await tx.dispatchTask.create({
                      data: {
                        taskNo,
                        runId: run.id,
                        stepRecordId: nextStep.id,
                        action: 'DISPATCH',
                        deviceId: resumedDevice?.id ?? null,
                        deviceName: resumedDevice?.name ?? null,
                        status: resumedDevice ? 'DISPATCHED' : 'PENDING',
                        attemptNo,
                        dispatchKey: `${taskNo}-a${attemptNo}`,
                        previousDispatchKey,
                        commandPayload: {
                          applicationCode: current.code,
                          runNo: run.runNo,
                          stepOrder: nextStep.order,
                          stepCode: nextStep.code,
                          stepName: nextStep.name,
                          attemptNo,
                          previousDispatchKey,
                          waitReasonCode: waitReason,
                          waitReasonDetail: waitDetail,
                        },
                        ackStatus: 'UNKNOWN',
                        verificationRequired: false,
                        waitReasonCode: waitReason,
                        waitReasonDetail: waitDetail,
                        dispatchedAt: resumedDevice ? now : null,
                      },
                    });

                    // 新占用设备（非复用的旧设备）补建预约，避免重复
                    if (resumedDevice) {
                      // Phase 2：改期/再排期后同一设备可能存在历史 RELEASED 预约与当前 ACTIVE 预约；
                      // 必须先取当前有效预约，绝不能把旧 RELEASED 行重新激活（GiST 排他会拒绝并造成 500）。
                      const currentReservation = await tx.resourceReservation.findFirst({
                        where: {
                          applicationId: current.id,
                          resourceType: 'DEVICE',
                          resourceId: resumedDevice.id,
                          status: { in: ['RESERVED', 'ACTIVE', 'HELD'] },
                        },
                        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                        select: { id: true, status: true },
                      });
                      const existingReservation =
                        currentReservation ??
                        (await tx.resourceReservation.findFirst({
                          where: {
                            applicationId: current.id,
                            resourceType: 'DEVICE',
                            resourceId: resumedDevice.id,
                            status: 'RELEASED',
                          },
                          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                          select: { id: true, status: true },
                        }));
                      if (!existingReservation) {
                        await addReservation(tx, current, run, 'DEVICE', resumedDevice.id, resumedDevice.name, now);
                      } else if (existingReservation.status === 'RELEASED') {
                        await tx.resourceReservation.update({
                          where: { id: existingReservation.id },
                          data: { status: 'ACTIVE', updatedAt: now },
                        });
                      }
                    }

                    appExtra.waitReasonCode = waitReason;
                    appExtra.waitReasonDetail = waitDetail;
                    extraDetails['resumedStep'] = `${nextStep.order} ${nextStep.name}`;
                    extraDetails['dispatchTaskNo'] = taskNo;
                    extraDetails['attemptNo'] = attemptNo;
                    extraDetails['previousDispatchKey'] = previousDispatchKey;
                    if (resumedDevice) extraDetails['deviceCode'] = resumedDevice.code;
                    else extraDetails['waitReasonCode'] = WAIT_NO_DEVICE;
                  }

                  await tx.experimentRun.update({
                    where: { id: run.id },
                    data: { status: 'RUNNING', lastEventAt: now, lastEventReceivedAt: now },
                  });

                  extraDetails['stoppedDispatchTasks'] = oldActiveTasks.map((task) => task.taskNo);
                  extraDetails['resolvedAlerts'] = resolvedAlerts.map((alert) => alert.code);
                  extraDetails['unblockedDevices'] = unblockedDevices;
                  extraDetails['resumedReservations'] = resumedReservations;
                  if (openInterruption) extraDetails['interruptionCode'] = openInterruption.code;

                  auditSummary = `核实恢复实验 ${current.code}：${
                    openInterruption ? `中断 ${openInterruption.code} 已解决，` : ''
                  }停止旧派发 ${oldActiveTasks.length} 条${
                    oldActiveTasks.length > 0 ? `（${oldActiveTasks.map((task) => task.taskNo).join('、')}）` : ''
                  }，继续执行${
                    nextStep ? `步骤 ${nextStep.order}「${nextStep.name}」` : ''
                  }，新建派发 ${dispatchTaskNo ?? '—'}（attempt ${attemptNo ?? '—'}${
                    previousDispatchKey ? `，previousDispatchKey=${previousDispatchKey}` : ''
                  }）${
                    resumedDevice
                      ? `至 ${resumedDevice.code}（${resumedDevice.name}）`
                      : '待派发（暂无可用设备，等待原因 NO_AVAILABLE_DEVICE）'
                  }；自动解决告警 ${
                    resolvedAlerts.length > 0 ? resolvedAlerts.map((alert) => alert.code).join('、') : '0 条'
                  }${note ? `；核实意见：${note}` : ''}`;
                  break;
                }

                /* ------------------------------ 异常结束 --------------------------- */
                case 'FAIL': {
                  if (!run) throw conflict('实验尚未创建运行，无法异常结束');
                  const reason = note || '现场核实不可继续，异常结束';
                  const steps = await tx.stepRecord.findMany({
                    where: { runId: run.id },
                    orderBy: [{ order: 'asc' }],
                  });
                  let failedMarked = false;
                  for (const step of steps) {
                    if (step.status === 'COMPLETED') continue;
                    if (!failedMarked) {
                      await tx.stepRecord.update({
                        where: { id: step.id },
                        data: {
                          status: 'FAILED',
                          startedAt: step.startedAt ?? now,
                          endedAt: now,
                          result: step.result ?? `异常结束：${reason}`,
                        },
                      });
                      failedMarked = true;
                    } else {
                      await tx.stepRecord.update({
                        where: { id: step.id },
                        data: { status: 'CANCELLED', endedAt: now, result: step.result ?? '因异常结束取消' },
                      });
                    }
                  }
                  await tx.dispatchTask.updateMany({
                    where: { runId: run.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
                    data: {
                      status: 'STOPPED',
                      stopRequestedAt: now,
                      stopReason: 'OTHER',
                      stopAckAt: now,
                      stopConfirm: 'CONFIRMED',
                      verificationRequired: false,
                    },
                  });
                  await tx.interruptionRecord.updateMany({
                    where: { runId: run.id, status: { in: ['OPEN', 'IN_PROGRESS', 'PENDING_VERIFY'] } },
                    data: {
                      status: 'RESOLVED',
                      resolvedAt: now,
                      verifiedAt: now,
                      handlerId: actor.id,
                      handlerName: actor.displayName,
                      resumeDecision: 'END',
                      verifyResult: { can_continue: false, note: reason },
                      resourceHoldFlag: false,
                    },
                  });
                  const resolvedAlerts = await resolveActiveAlerts(tx, {
                    where: { applicationId: current.id },
                    resolutionNote: `系统自动解决：实验 ${current.code} 经现场核实后异常结束（${reason}；操作人 ${actor.displayName}）`,
                    resolvedById: null,
                    resolvedByName: '系统自动',
                    now,
                  });
                  await tx.experimentRun.update({
                    where: { id: run.id },
                    data: {
                      status: 'FAILED',
                      endedAt: now,
                      lastEventAt: now,
                      lastEventReceivedAt: now,
                      archiveStatus: 'INCOMPLETE',
                      resultSummary: { conclusion: 'FAILED', reason, failedAt: now.toISOString() },
                    },
                  });
                  const released = await freeResources(tx, current.id, now);
                  // P2：异常结束也生成真实归档报告（保留 INCOMPLETE 结论；资料完整率按归档必需项计算）
                  const failedReport = await createRunReportAsset(tx, {
                    runId: run.id,
                    conclusion: 'FAILED',
                    archivedBy: actor.displayName,
                    now,
                  });
                  await tx.experimentRun.update({
                    where: { id: run.id },
                    data: { dataCompleteness: failedReport.dataCompleteness },
                  });
                  // CR-04：终态收口队列（FAILED 不得残留 SCHEDULED/WAITING 队列项）
                  const closedQueues = await closeQueueEntries(tx, current.id, 'CANCELLED', now);
                  extraDetails['closedQueueEntries'] = closedQueues;
                  extraDetails['reportAssetCode'] = failedReport.assetCode;
                  extraDetails['reportFileName'] = failedReport.fileName;
                  extraDetails['reportChecksum'] = failedReport.checksum;
                  extraDetails['dataCompleteness'] = failedReport.dataCompleteness;
                  extraDetails['resolvedAlerts'] = resolvedAlerts.map((alert) => alert.code);
                  extraDetails['releasedDevices'] = released.devices;
                  extraDetails['releasedStations'] = released.stations;
                  extraDetails['releasedRegions'] = released.regions;
                  extraDetails['releasedReservations'] = released.reservations;
                  auditSummary = `核实后异常结束实验 ${current.code}：${reason}；生成异常结束报告 ${failedReport.fileName}（资料完整率 ${failedReport.dataCompleteness}%）；自动解决告警 ${
                    resolvedAlerts.length > 0 ? resolvedAlerts.map((alert) => alert.code).join('、') : '0 条'
                  }；释放资源与预约（设备 ${released.devices.length}、工位 ${released.stations.length}、共享区 ${released.regions.length}、预约 ${released.reservations}）；队列项收口 ${closedQueues} 条；保留全过程记录`;
                  break;
                }

                /* ------------------------------ 申请取消 --------------------------- */
                case 'REQUEST_CANCEL': {
                  const reason = note || '申请人申请取消';
                  appExtra.cancelType = 'REQUESTED';
                  appExtra.cancelReason = reason;
                  appExtra.cancelRequestedAt = now;
                  await closeQueueEntries(tx, current.id, 'CANCELLED', now);

                  if (run) {
                    const currentStep = await tx.stepRecord.findFirst({
                      where: { runId: run.id, status: { in: ['RUNNING', 'WAITING_CONFIRM'] } },
                      orderBy: [{ order: 'asc' }],
                    });
                    const openStep =
                      currentStep ??
                      (await tx.stepRecord.findFirst({
                        where: { runId: run.id, status: { not: 'COMPLETED' } },
                        orderBy: [{ order: 'asc' }],
                      }));
                    // 当前执行中步骤置待确认（与种子 CANCELLING 记录一致：步骤等待现场停止确认）
                    if (openStep && openStep.status === 'RUNNING') {
                      await tx.stepRecord.update({
                        where: { id: openStep.id },
                        data: { status: 'WAITING_CONFIRM', result: `取消待确认：${reason}` },
                      });
                    }

                    const liveIds = await loadApplicationLiveResourceIds(tx, current.id);
                    const ownedDevices = await tx.device.findMany({
                      where: { id: { in: liveIds.deviceIds } },
                      orderBy: [{ code: 'asc' }],
                      select: { id: true, code: true, name: true },
                    });
                    const ownedStations = await tx.station.findMany({
                      where: { id: { in: liveIds.stationIds } },
                      select: { id: true, code: true },
                    });
                    const ownedRegions = await tx.sharedRegion.findMany({
                      where: { id: { in: liveIds.regionIds } },
                      select: { id: true, code: true },
                    });
                    const affectedResources = [
                      ...ownedDevices.map((d) => ({ type: 'DEVICE', id: d.id, code: d.code, name: d.name })),
                      ...ownedStations.map((s) => ({ type: 'STATION', id: s.id, code: s.code })),
                      ...ownedRegions.map((r) => ({ type: 'SHARED_REGION', id: r.id, code: r.code })),
                    ];

                    let interruption = await tx.interruptionRecord.findFirst({
                      where: { runId: run.id, status: { in: ['OPEN', 'IN_PROGRESS', 'PENDING_VERIFY'] } },
                      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
                    });
                    let interruptionCode = interruption?.code ?? null;
                    if (!interruption) {
                      interruptionCode = await nextDailyCode(tx, 'INT', now);
                      interruption = await tx.interruptionRecord.create({
                        data: {
                          code: interruptionCode,
                          runId: run.id,
                          type: 'CANCEL_PENDING',
                          severity: 'MEDIUM',
                          reason: `用户申请取消：${reason}`,
                          status: 'OPEN',
                          startedAt: now,
                          handlerId: actor.id,
                          handlerName: actor.displayName,
                          lastKnownState: {
                            phase: 'STOP_PENDING',
                            runNo: run.runNo,
                            step: openStep ? `${openStep.order} ${openStep.name}` : null,
                            applicationCode: current.code,
                          },
                          affectedResources,
                          resourceHoldFlag: true,
                        },
                      });
                    }

                    // 停止后续派发：现有活跃任务标记停止请求（保留占用，等待现场回填）
                    await tx.dispatchTask.updateMany({
                      where: { runId: run.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
                      data: {
                        stopRequestedAt: now,
                        stopReason: 'CANCEL',
                        stopConfirm: 'UNCONFIRMED',
                        verificationRequired: true,
                      },
                    });
                    const activeTask = await tx.dispatchTask.findFirst({
                      where: {
                        runId: run.id,
                        action: 'DISPATCH',
                        status: { in: ['DISPATCHED', 'RUNNING'] },
                        deviceId: { not: null },
                      },
                      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                      select: { deviceId: true, deviceName: true },
                    });
                    const stopDeviceId = activeTask?.deviceId ?? ownedDevices[0]?.id ?? null;
                    const stopDeviceName = activeTask?.deviceName ?? ownedDevices[0]?.name ?? null;
                    const stopTaskNo = await nextDailyCode(tx, 'DSP', now);
                    await tx.dispatchTask.create({
                      data: {
                        taskNo: stopTaskNo,
                        runId: run.id,
                        stepRecordId: openStep?.id ?? null,
                        action: 'STOP',
                        deviceId: stopDeviceId,
                        deviceName: stopDeviceName,
                        status: stopDeviceId ? 'DISPATCHED' : 'PENDING',
                        attemptNo: 1,
                        dispatchKey: `${stopTaskNo}-a1`,
                        commandPayload: {
                          action: 'STOP',
                          reason: 'CANCEL',
                          applicationCode: current.code,
                          stepOrder: openStep?.order ?? null,
                        },
                        ackStatus: 'UNKNOWN',
                        verificationRequired: true,
                        dispatchedAt: stopDeviceId ? now : null,
                        stopRequestedAt: now,
                        stopReason: 'CANCEL',
                        stopConfirm: 'UNCONFIRMED',
                      },
                    });

                    // CANCELLING 保留待确认占用：资源保持 OCCUPIED、预约转 HELD、派发停止请求待确认
                    const heldReservations = await shiftReservations(tx, current.id, ['RESERVED', 'ACTIVE'], 'HELD', now);
                    await tx.experimentRun.update({
                      where: { id: run.id },
                      data: { status: 'CANCELLING', lastEventAt: now, lastEventReceivedAt: now },
                    });

                    // CR-10：告警去重（同 dedupeKey 且 OPEN/IN_PROGRESS → 累加）
                    const { alert, created: alertCreated } = await raiseAlert(tx, {
                      dedupeKey: `EXPERIMENT:${current.code}:CANCEL_PENDING`,
                      level: 'WARNING',
                      title: `实验 ${current.code} 取消处理中，等待现场停止确认`,
                      message: `申请人于 ${formatTime(now)} 申请取消实验 ${current.code}（原因：${reason}），当前${
                        openStep ? `停留在步骤 ${openStep.order}「${openStep.name}」` : '处于运行中'
                      }；已发送停止指令并保留资源占用，等待现场停止确认后确认取消。`,
                      source: 'EXPERIMENT',
                      applicationId: current.id,
                      interruptionId: interruption.id,
                      deviceId: stopDeviceId,
                      now,
                    });

                    extraDetails['interruptionCode'] = interruptionCode;
                    extraDetails['stopTaskNo'] = stopTaskNo;
                    extraDetails['heldReservations'] = heldReservations;
                    extraDetails['alertCode'] = alert.code;
                    extraDetails['alertRepeated'] = !alertCreated;
                    extraDetails['alertOccurrenceCount'] = alert.occurrenceCount;
                    extraDetails['currentStep'] = openStep ? `${openStep.order} ${openStep.name}` : null;
                    auditSummary = `申请取消实验 ${current.code}：进入取消处理中${
                      openStep ? `（当前步骤 ${openStep.order}「${openStep.name}」）` : ''
                    }，停止后续派发并发送停止指令 ${stopTaskNo}，资源保持占用、预约转 HELD 待现场确认；告警 ${alert.code}${
                      alertCreated ? '' : `（重复触发，occurrenceCount=${alert.occurrenceCount}，不新建）`
                    }${note ? `；取消原因：${reason}` : ''}`;
                  } else {
                    auditSummary = `申请取消实验 ${current.code}（尚无运行实例）：进入取消处理中，等待现场确认${
                      note ? `；取消原因：${reason}` : ''
                    }`;
                  }
                  break;
                }

                /* ------------------------------ 确认取消 --------------------------- */
                case 'CONFIRM_CANCEL': {
                  const cancelNote = note || '';
                  let stoppedTasks = 0;
                  if (run) {
                    // 进行中派发/停止任务 → STOPPED，回填停止确认
                    const tasks = await tx.dispatchTask.findMany({
                      where: { runId: run.id },
                      select: { id: true, status: true, stopRequestedAt: true, stopReason: true },
                    });
                    for (const task of tasks) {
                      if (['PENDING', 'DISPATCHED', 'RUNNING'].includes(task.status)) {
                        await tx.dispatchTask.update({
                          where: { id: task.id },
                          data: {
                            status: 'STOPPED',
                            stopRequestedAt: task.stopRequestedAt ?? now,
                            stopAckAt: now,
                            stopReason: task.stopReason ?? 'CANCEL',
                            stopConfirm: 'CONFIRMED',
                            verificationRequired: false,
                          },
                        });
                        stoppedTasks += 1;
                      }
                    }
                    // 未完成步骤 → CANCELLED
                    const steps = await tx.stepRecord.findMany({
                      where: { runId: run.id },
                      orderBy: [{ order: 'asc' }],
                    });
                    for (const step of steps) {
                      if (!['COMPLETED', 'FAILED'].includes(step.status)) {
                        await tx.stepRecord.update({
                          where: { id: step.id },
                          data: {
                            status: 'CANCELLED',
                            endedAt: now,
                            result: step.result ?? '取消确认，步骤终止',
                          },
                        });
                      }
                    }
                    await tx.interruptionRecord.updateMany({
                      where: { runId: run.id, status: { in: ['OPEN', 'IN_PROGRESS', 'PENDING_VERIFY'] } },
                      data: {
                        status: 'CLOSED',
                        resolvedAt: now,
                        verifiedAt: now,
                        handlerId: actor.id,
                        handlerName: actor.displayName,
                        verifyResult: { cancel_confirmed: true, note: cancelNote || null },
                        resourceHoldFlag: false,
                      },
                    });
                    await tx.experimentRun.update({
                      where: { id: run.id },
                      data: {
                        status: 'CANCELLED',
                        endedAt: now,
                        lastEventAt: now,
                        lastEventReceivedAt: now,
                        archiveStatus: 'INCOMPLETE',
                        resultSummary: {
                          conclusion: 'CANCELLED',
                          reason: cancelNote || '申请人取消',
                          cancelledAt: now.toISOString(),
                          confirmedBy: actor.displayName,
                        },
                      },
                    });
                  }
                  const resolvedAlerts = await resolveActiveAlerts(tx, {
                    where: { applicationId: current.id },
                    resolutionNote: `系统自动解决：实验 ${current.code} 已确认取消，现场停止结果已回填${
                      cancelNote ? `（${cancelNote}）` : ''
                    }；操作人 ${actor.displayName}`,
                    resolvedById: null,
                    resolvedByName: '系统自动',
                    now,
                  });
                  const released = await freeResources(tx, current.id, now);
                  await closeQueueEntries(tx, current.id, 'CANCELLED', now);
                  // P2：确认取消也生成真实归档报告（归档状态保持 INCOMPLETE，资料完整率按必需项计算）
                  let cancelledReport: { assetCode: string; fileName: string; checksum: string; dataCompleteness: number } | null = null;
                  if (run) {
                    const report = await createRunReportAsset(tx, {
                      runId: run.id,
                      conclusion: 'CANCELLED',
                      archivedBy: actor.displayName,
                      now,
                    });
                    await tx.experimentRun.update({
                      where: { id: run.id },
                      data: { dataCompleteness: report.dataCompleteness },
                    });
                    cancelledReport = {
                      assetCode: report.assetCode,
                      fileName: report.fileName,
                      checksum: report.checksum,
                      dataCompleteness: report.dataCompleteness,
                    };
                    extraDetails['reportAssetCode'] = report.assetCode;
                    extraDetails['reportFileName'] = report.fileName;
                    extraDetails['reportChecksum'] = report.checksum;
                    extraDetails['dataCompleteness'] = report.dataCompleteness;
                  }
                  extraDetails['stoppedDispatchTasks'] = stoppedTasks;
                  extraDetails['resolvedAlerts'] = resolvedAlerts.map((alert) => alert.code);
                  extraDetails['releasedDevices'] = released.devices;
                  extraDetails['releasedStations'] = released.stations;
                  extraDetails['releasedRegions'] = released.regions;
                  extraDetails['releasedReservations'] = released.reservations;
                  auditSummary = `确认取消实验 ${current.code}：现场停止结果已回填（派发置 STOPPED ${stoppedTasks} 条、未完成步骤终止、中断关闭、告警自动解决 ${
                    resolvedAlerts.length > 0 ? resolvedAlerts.map((alert) => alert.code).join('、') : '0 条'
                  }）${
                    cancelledReport
                      ? `；生成取消归档报告 ${cancelledReport.fileName}（资料完整率 ${cancelledReport.dataCompleteness}%）`
                      : ''
                  }；释放资源与预约（设备 ${released.devices.length}、工位 ${released.stations.length}、共享区 ${released.regions.length}、预约 ${released.reservations}）${
                    cancelNote ? `；备注：${cancelNote}` : ''
                  }`;
                  break;
                }

                /* ------------------------------ 驳回 ------------------------------ */
                case 'REJECT': {
                  const reason = note || '运营负责人驳回申请';
                  appExtra.cancelType = 'REJECTED';
                  appExtra.cancelReason = reason;
                  await closeQueueEntries(tx, current.id, 'CANCELLED', now);
                  if (run) {
                    await tx.experimentRun.update({
                      where: { id: run.id },
                      data: {
                        status: 'CANCELLED',
                        endedAt: now,
                        archiveStatus: 'INCOMPLETE',
                        resultSummary: { conclusion: 'REJECTED', reason },
                      },
                    });
                    const released = await freeResources(tx, current.id, now);
                    extraDetails['releasedReservations'] = released.reservations;
                  }
                  auditSummary = `驳回实验申请 ${current.code}：${reason}，计入已取消（cancelType=REJECTED），队列项取消`;
                  break;
                }

                default: {
                  // 理论上不可达（Zod 枚举已限制）
                  throw conflict(`不支持的动作：${String(action)}`);
                }
              }

              // 统一更新申请状态（version+1 作为乐观并发痕迹）与审计
              await tx.experimentApplication.update({
                where: { id: current.id },
                data: {
                  ...appExtra,
                  status: meta.to,
                  statusUpdatedAt: now,
                  version: { increment: 1 },
                },
              });
              const auditDetails: Prisma.InputJsonValue = {
                action,
                from: fromStatus,
                to: meta.to,
                note: note || null,
                ...extraDetails,
              };
              await tx.auditLog.create({
                data: buildAuditData(actor, {
                  action: ACTION_AUDIT_NAME[action],
                  entityType: 'ExperimentApplication',
                  entityId: current.id,
                  summary: auditSummary,
                  details: auditDetails,
                }),
              });
              return { fromStatus };
            },
            { maxWait: 10_000, timeout: 15_000 },
          ),
        { attempts: 3, baseDelayMs: 60 },
      );

      // 4) 返回最新详情（含最新 allowedActions）
      const detail = await loadDetail(appId, actor);
      request.log.info(
        {
          applicationId: appId,
          action,
          actorId: actor.id,
          from: outcome.fromStatus,
          to: meta.to,
        },
        '实验状态流转完成',
      );
      return ok(detail);
    },
  );
};
