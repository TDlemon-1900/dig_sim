/**
 * 实验申请：列表 / 详情 / 创建 / 状态流转动作。
 *
 * 状态机完全由 @lab/shared 的 EXPERIMENT_ACTIONS 驱动：
 *  - 动作不存在 → 400（Zod 枚举校验）；
 *  - 无权限 → 403 FORBIDDEN；
 *  - 状态不允许 → 409 CONFLICT（message 说明当前状态与允许动作）。
 * 执行失败不得直接 RUNNING→FAILED：须先 INTERRUPT 进入 INTERRUPTED，再由 R4 核实后 RESUME / FAIL。
 * 所有动作在事务内完成并写审计；审计失败随事务回滚。
 */
import { createHash } from 'node:crypto';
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
  type ExperimentStatus,
  type FlowVersionStatus,
  type PermissionCode,
} from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import { buildAuditData } from '../lib/audit';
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
  isUniqueConstraintError,
  notFound,
  validationError,
} from '../lib/errors';
import { formatDateTime, formatTime } from '../lib/format';
import { dateKeyOf, nextDailyCode } from '../lib/ids';
import { isAlgorithmScopeAllowed } from '../lib/scope';
import { AUTH_SECURITY } from '../lib/openapi';
import { ok, pageSlice, paginated } from '../lib/response';
import type { AuthContext } from '../types/auth';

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

/** 流程步骤 → 优先设备类型（用于首步派发/恢复续派） */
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

/** 取当前实验区同类型设备：优先可用且在线，其次未阻断，再次非停用/维护；均不满足时返回 null */
async function pickDevice(
  tx: Prisma.TransactionClient,
  labAreaId: string,
  stepCode: string | null | undefined,
) {
  const preferredType = stepCode ? DEVICE_TYPE_FOR_STEP[stepCode] : undefined;
  const candidates = await tx.device.findMany({
    where: { labAreaId, ...(preferredType ? { type: preferredType } : {}) },
    orderBy: { code: 'asc' },
  });
  const usable = candidates.filter(
    (device) =>
      device.connectivity !== 'LOST' &&
      device.status !== 'DISABLED' &&
      device.status !== 'MAINTENANCE' &&
      !device.dispatchBlocked,
  );
  const pool =
    usable.length > 0
      ? usable
      : candidates.filter((device) => device.status !== 'DISABLED' && device.status !== 'MAINTENANCE');
  return (
    pool.find((device) => device.status === 'AVAILABLE' && device.connectivity === 'ONLINE') ??
    pool[0] ??
    null
  );
}

/** 释放某申请占用的资源（仅释放 currentApplicationId 指向该申请的资源，避免误释放其它申请占用） */
async function freeResources(
  tx: Prisma.TransactionClient,
  applicationId: string,
): Promise<void> {
  const devices = await tx.device.findMany({ where: { currentApplicationId: applicationId } });
  for (const device of devices) {
    await tx.device.update({
      where: { id: device.id },
      data: {
        currentApplicationId: null,
        status: device.status === 'OCCUPIED' ? 'AVAILABLE' : device.status,
      },
    });
  }
  await tx.station.updateMany({
    where: { currentApplicationId: applicationId },
    data: { status: 'FREE', currentApplicationId: null, currentRunId: null, holdReason: null },
  });
  await tx.sharedRegion.updateMany({
    where: { currentApplicationId: applicationId },
    data: {
      status: 'FREE',
      occupantCount: 0,
      currentApplicationId: null,
      currentRunIds: [],
      holdReason: null,
    },
  });
}

/* -------------------------------------------------------------------------- */
/* 路由                                                                        */
/* -------------------------------------------------------------------------- */

export const experimentRoutes: FastifyPluginAsyncZod = async (app) => {
  const loadDetail = async (id: string, actor: AuthContext) => {
    const row = await app.prisma.experimentApplication.findUnique({
      where: { id },
      include: applicationDetailInclude,
    });
    if (!row) throw notFound('实验申请不存在');
    const auditRows = await app.prisma.auditLog.findMany({
      where: { entityType: 'ExperimentApplication', entityId: id },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    const allowedActions = buildApplicationAllowedActions(row.status, actor.permissions);
    return toExperimentApplicationDetailDTO({
      app: row,
      auditLogs: auditRows.map(toAuditDTO),
      allowedActions,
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
        summary: '实验申请列表（分页）',
        description:
          '分页返回实验申请（含项目/实验区/模板/流程/算法/样件/申请人引用），默认按 createdAt 倒序。支持 status、labAreaId 与 search（匹配 code/name）筛选。',
        querystring: experimentListQuerySchema,
      },
    },
    async (request) => {
      const query = request.query;
      const where: Prisma.ExperimentApplicationWhereInput = {};
      if (query.status) where.status = query.status;
      if (query.labAreaId) where.labAreaId = query.labAreaId;
      if (query.search) {
        where.OR = [
          { code: { contains: query.search, mode: 'insensitive' } },
          { name: { contains: query.search, mode: 'insensitive' } },
        ];
      }
      const { skip, take } = pageSlice(query);
      const [rows, total] = await Promise.all([
        app.prisma.experimentApplication.findMany({
          where,
          include: applicationRefsInclude,
          orderBy: { createdAt: 'desc' },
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
          '返回 ExperimentApplicationDetailDTO：run / steps / events / interruptions / dispatchTasks / assets / auditLogs（该申请，倒序 20 条）/ allowedActions（按当前用户权限计算）/ safetyNotice（安全边界提示）。不存在返回 404。',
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
          '创建实机实验申请（experiment:create）。校验：模板存在、流程版本属于该模板且为 PUBLISHED、算法版本为 APPROVED 且 approvalScope 允许该实验区（为空则不限制）、样件/实验区存在；生成唯一编号 EXP-YYYYMMDD-NNNN（并发冲突自动重试）；status=PENDING、applicantId=当前用户（客户端传入的 status/applicantId 会被忽略）；写审计 experiment.create 并入队等待排期。返回 201 + ExperimentApplicationDetailDTO。',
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
          createdId = await app.prisma.$transaction(async (tx) => {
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
          });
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
          '按 shared EXPERIMENT_ACTIONS 状态机执行动作：SCHEDULE / START / COMPLETE / INTERRUPT / RESUME / FAIL / REQUEST_CANCEL / CONFIRM_CANCEL / REJECT。动作不存在→400；无权限→403；状态不允许→409（message 含当前状态与允许动作）。事务内更新申请/运行/步骤/派发/中断/告警/资源/资料并写审计；返回最新 ExperimentApplicationDetailDTO。注意：执行失败不得 RUNNING→FAILED（须先 INTERRUPT，再 FAIL）；REJECT 直接 PENDING→CANCELLED（cancelType=REJECTED）；申请取消进入 CANCELLING 后由 CONFIRM_CANCEL 收口。',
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

      // 2) 预检当前状态 → 409（含允许动作）。事务内会再次校验，避免并发下状态已变化。
      const snapshot = await app.prisma.experimentApplication.findUnique({ where: { id: appId } });
      if (!snapshot) throw notFound('实验申请不存在');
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

      const now = new Date();

      // 3) 事务内执行
      await app.prisma.$transaction(async (tx) => {
        const current = await tx.experimentApplication.findUnique({
          where: { id: appId },
          include: { run: true },
        });
        if (!current) throw notFound('实验申请不存在');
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

        let run = current.run;
        const appExtra: Prisma.ExperimentApplicationUncheckedUpdateInput = {};
        const extraDetails: Record<string, string | number | boolean | null | string[]> = {};
        let auditSummary = '';

        switch (action) {
          /* ------------------------------ 排期 ------------------------------ */
          case 'SCHEDULE': {
            await tx.queueEntry.updateMany({
              where: { applicationId: current.id, status: 'WAITING' },
              data: { status: 'SCHEDULED' },
            });
            appExtra.waitReasonCode = null;
            appExtra.waitReasonDetail = null;
            auditSummary = `排期实验 ${current.code}：资源与排期确认，进入已排期${
              current.plannedStartAt ? `（计划 ${formatDateTime(current.plannedStartAt)} 开工）` : ''
            }${note ? `；备注：${note}` : ''}`;
            break;
          }

          /* ------------------------------ 开工 ------------------------------ */
          case 'START': {
            await tx.queueEntry.updateMany({
              where: { applicationId: current.id, status: 'WAITING' },
              data: { status: 'SCHEDULED' },
            });
            appExtra.waitReasonCode = null;
            appExtra.waitReasonDetail = null;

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
              auditSummary = `开工实验 ${current.code}：运行 ${run.runNo} 进入进行中${note ? `；备注：${note}` : ''}`;
              break;
            }

            const flow = await tx.flowVersion.findUnique({ where: { id: current.flowVersionId } });
            const steps = parseFlowSteps(flow?.steps);
            const firstStep = steps[0] ?? null;
            const chosen = firstStep ? await pickDevice(tx, current.labAreaId, firstStep.code) : null;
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
                  assignedDeviceId: isFirst ? (chosen?.id ?? null) : null,
                },
              });
              if (isFirst) firstStepRecordId = record.id;
            }

            // 首步派发任务（设备取该实验区同类型设备优先可用）
            if (firstStep && firstStepRecordId) {
              const taskNo = await nextDailyCode(tx, 'DSP', now);
              await tx.dispatchTask.create({
                data: {
                  taskNo,
                  runId: run.id,
                  stepRecordId: firstStepRecordId,
                  action: 'DISPATCH',
                  deviceId: chosen?.id ?? null,
                  deviceName: chosen?.name ?? null,
                  status: chosen ? 'DISPATCHED' : 'PENDING',
                  attemptNo: 1,
                  dispatchKey: `${taskNo}-a1`,
                  commandPayload: {
                    applicationCode: current.code,
                    runNo,
                    stepOrder: firstStep.order,
                    stepCode: firstStep.code,
                    stepName: firstStep.name,
                  },
                  ackStatus: 'UNKNOWN',
                  dispatchedAt: chosen ? now : null,
                  verificationRequired: false,
                },
              });
              extraDetails['dispatchTaskNo'] = taskNo;
              if (chosen) extraDetails['deviceCode'] = chosen.code;
            }

            // 占用设备（仅当未被其它活跃申请占用，避免抢占既有占用）
            if (chosen && (!chosen.currentApplicationId || chosen.currentApplicationId === current.id)) {
              await tx.device.update({
                where: { id: chosen.id },
                data: { status: 'OCCUPIED', currentApplicationId: current.id },
              });
            }
            // 占用空闲工位与共享区域（若有）
            const freeStation = await tx.station.findFirst({
              where: { labAreaId: current.labAreaId, status: 'FREE' },
              orderBy: { code: 'asc' },
            });
            if (freeStation) {
              await tx.station.update({
                where: { id: freeStation.id },
                data: {
                  status: 'OCCUPIED',
                  currentApplicationId: current.id,
                  currentRunId: run.id,
                  holdReason: null,
                },
              });
              extraDetails['stationCode'] = freeStation.code;
            }
            const freeRegion = await tx.sharedRegion.findFirst({
              where: { labAreaId: current.labAreaId, status: 'FREE' },
              orderBy: { code: 'asc' },
            });
            if (freeRegion) {
              await tx.sharedRegion.update({
                where: { id: freeRegion.id },
                data: {
                  status: 'OCCUPIED',
                  occupantCount: Math.min(freeRegion.capacity, freeRegion.occupantCount + 1),
                  currentApplicationId: current.id,
                  currentRunIds: [run.id],
                  holdReason: null,
                },
              });
              extraDetails['sharedRegionCode'] = freeRegion.code;
            }

            auditSummary = `开工实验 ${current.code}：创建运行 ${run.runNo}，首步「${firstStep?.name ?? '—'}」${
              chosen ? `已派发至 ${chosen.code}（${chosen.name}）` : '待派发（无可用同类设备）'
            }${note ? `；备注：${note}` : ''}`;
            break;
          }

          /* ------------------------------ 完成 ------------------------------ */
          case 'COMPLETE': {
            if (!run) throw conflict('实验尚未创建运行，无法完成');
            const steps = await tx.stepRecord.findMany({
              where: { runId: run.id },
              orderBy: { order: 'asc' },
            });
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

            // 归档资产：生成实验报告（RESULT）并关联 AssetLink
            const assetCode = await nextDailyCode(tx, 'AST', now);
            const reportAsset = await tx.experimentAsset.create({
              data: {
                code: assetCode,
                name: `实验报告 ${current.code}`,
                assetType: 'RESULT',
                fileName: `report_${current.code}.pdf`,
                sizeBytes: 524288,
                mimeType: 'application/pdf',
                storageUri: `s3://lab-assets/${dateKeyOf(now)}/${assetCode}_report_${current.code}.pdf`,
                checksum: createHash('sha256')
                  .update(`${current.code}:${now.toISOString()}`)
                  .digest('hex'),
                status: 'AVAILABLE',
                classification: 'INTERNAL',
                sourceSystem: 'PLATFORM',
                capturedAt: now,
                runId: run.id,
              },
            });
            await tx.assetLink.create({
              data: {
                assetId: reportAsset.id,
                targetType: 'EXPERIMENT_RUN',
                targetId: run.id,
                linkRole: 'REPORT',
              },
            });

            const assets = await tx.experimentAsset.findMany({ where: { runId: run.id } });
            const requiredAssets = assets.filter((asset) => asset.requiredForArchive);
            const missingAssets = requiredAssets.filter((asset) => asset.status === 'MISSING');
            const dataCompleteness =
              requiredAssets.length === 0
                ? 100
                : Math.round(((requiredAssets.length - missingAssets.length) / requiredAssets.length) * 10000) / 100;
            const archiveStatus = missingAssets.length > 0 ? 'INCOMPLETE' : 'COMPLETE';

            await tx.experimentRun.update({
              where: { id: run.id },
              data: {
                status: 'COMPLETED',
                endedAt: now,
                lastEventAt: now,
                lastEventReceivedAt: now,
                archiveStatus,
                dataCompleteness,
                resultSummary: {
                  conclusion: 'PASS',
                  steps: steps.length,
                  assets: assets.length,
                  missingAssets: missingAssets.length,
                  archivedAt: now.toISOString(),
                },
              },
            });
            await freeResources(tx, current.id);
            extraDetails['archiveStatus'] = archiveStatus;
            extraDetails['dataCompleteness'] = dataCompleteness;
            extraDetails['reportAssetCode'] = assetCode;
            auditSummary = `完成实验 ${current.code}：${steps.length} 个步骤全部完成，归档状态 ${archiveStatus}，资料完整率 ${dataCompleteness}%${
              missingAssets.length > 0 ? `（缺失 ${missingAssets.length} 项）` : ''
            }${note ? `；备注：${note}` : ''}`;
            break;
          }

          /* ------------------------------ 中断 ------------------------------ */
          case 'INTERRUPT': {
            if (!run) throw conflict('实验尚未创建运行，无法标记中断');
            const reason = note || '现场异常/失联待核实';
            const runningStep = await tx.stepRecord.findFirst({
              where: { runId: run.id, status: 'RUNNING' },
              orderBy: { order: 'asc' },
            });
            const openStep =
              runningStep ??
              (await tx.stepRecord.findFirst({
                where: { runId: run.id, status: { not: 'COMPLETED' } },
                orderBy: { order: 'asc' },
              }));
            if (openStep) {
              await tx.stepRecord.update({
                where: { id: openStep.id },
                data: { status: 'WAITING_CONFIRM', result: `中断待核实：${reason}` },
              });
            }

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
                },
                affectedResources: [],
                resourceHoldFlag: true,
              },
            });

            // 保留现场：进行中的派发标记待核实，工位/共享区域置 HELD
            await tx.dispatchTask.updateMany({
              where: { runId: run.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
              data: { verificationRequired: true },
            });
            await tx.station.updateMany({
              where: { currentApplicationId: current.id },
              data: { status: 'HELD', holdReason: 'INTERRUPTED_LOST' },
            });
            await tx.sharedRegion.updateMany({
              where: { currentApplicationId: current.id },
              data: { status: 'HELD', holdReason: 'INTERRUPTED_LOST' },
            });
            await tx.experimentRun.update({
              where: { id: run.id },
              data: { status: 'INTERRUPTED', lastEventAt: now, lastEventReceivedAt: now },
            });

            // 告警：关联当前派发设备、申请与中断
            const activeTask = await tx.dispatchTask.findFirst({
              where: {
                runId: run.id,
                deviceId: { not: null },
                status: { in: ['DISPATCHED', 'RUNNING'] },
              },
              orderBy: { createdAt: 'desc' },
              select: { deviceId: true },
            });
            const alertLevel =
              interruptionType === 'LINK_LOST' || interruptionType === 'SAFETY_INTERLOCK'
                ? 'CRITICAL'
                : 'WARNING';
            const alertCode = await nextDailyCode(tx, 'ALT', now);
            await tx.alertRecord.create({
              data: {
                code: alertCode,
                level: alertLevel,
                title: `实验 ${current.code} 中断待核对`,
                message: `实验 ${current.code} 在执行步骤 ${
                  openStep ? `${openStep.order}「${openStep.name}」` : '（未知步骤）'
                }时发生中断（原因：${reason}）；已保留现场占用并停止后续派发，等待现场核实后恢复或异常结束。`,
                status: 'OPEN',
                source: 'EXPERIMENT',
                applicationId: current.id,
                interruptionId: interruption.id,
                deviceId: activeTask?.deviceId ?? null,
                dedupeKey: `EXPERIMENT:${current.code}:INTERRUPTED`,
                detectedAt: now,
              },
            });
            extraDetails['interruptionCode'] = interruptionCode;
            extraDetails['alertCode'] = alertCode;
            extraDetails['interruptionType'] = interruptionType;
            auditSummary = `标记实验 ${current.code} 中断：步骤 ${
              openStep ? `${openStep.order}「${openStep.name}」` : '—'
            } 等待现场核实（原因：${reason}）；保留现场占用并生成告警 ${alertCode}`;
            break;
          }

          /* ------------------------------ 核实恢复 --------------------------- */
          case 'RESUME': {
            if (!run) throw conflict('实验尚未创建运行，无法恢复');
            const openInterruption = await tx.interruptionRecord.findFirst({
              where: { runId: run.id, status: { in: ['OPEN', 'IN_PROGRESS', 'PENDING_VERIFY'] } },
              orderBy: { startedAt: 'desc' },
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
            if (openInterruption) {
              await tx.alertRecord.updateMany({
                where: {
                  interruptionId: openInterruption.id,
                  status: { in: ['OPEN', 'IN_PROGRESS'] },
                },
                data: {
                  status: 'RESOLVED',
                  resolvedAt: now,
                  resolvedById: actor.id,
                  resolutionNote: `实验 ${current.code} 经现场核实后恢复执行。`,
                  updatedAt: now,
                },
              });
            } else {
              await tx.alertRecord.updateMany({
                where: {
                  applicationId: current.id,
                  source: 'EXPERIMENT',
                  status: { in: ['OPEN', 'IN_PROGRESS'] },
                },
                data: {
                  status: 'RESOLVED',
                  resolvedAt: now,
                  resolvedById: actor.id,
                  resolutionNote: `实验 ${current.code} 经现场核实后恢复执行。`,
                  updatedAt: now,
                },
              });
            }

            // 解除保留、清除待核实标记
            await tx.station.updateMany({
              where: { currentApplicationId: current.id, status: 'HELD' },
              data: { status: 'OCCUPIED', holdReason: null },
            });
            await tx.sharedRegion.updateMany({
              where: { currentApplicationId: current.id, status: 'HELD' },
              data: { status: 'OCCUPIED', holdReason: null },
            });
            await tx.dispatchTask.updateMany({
              where: { runId: run.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
              data: { verificationRequired: false },
            });

            // 对未完成步骤新建派发任务（attemptNo+1），不自动重放旧命令
            const nextStep = await tx.stepRecord.findFirst({
              where: { runId: run.id, status: { not: 'COMPLETED' } },
              orderBy: { order: 'asc' },
            });
            if (nextStep) {
              await tx.stepRecord.update({
                where: { id: nextStep.id },
                data: { status: 'RUNNING', startedAt: nextStep.startedAt ?? now, result: null },
              });
              const device = await pickDevice(tx, current.labAreaId, nextStep.code);
              const previousAttempts = await tx.dispatchTask.count({
                where: { runId: run.id, stepRecordId: nextStep.id },
              });
              const attemptNo = previousAttempts + 1;
              const taskNo = await nextDailyCode(tx, 'DSP', now);
              await tx.dispatchTask.create({
                data: {
                  taskNo,
                  runId: run.id,
                  stepRecordId: nextStep.id,
                  action: 'DISPATCH',
                  deviceId: device?.id ?? null,
                  deviceName: device?.name ?? null,
                  status: device ? 'DISPATCHED' : 'PENDING',
                  attemptNo,
                  dispatchKey: `${taskNo}-a${attemptNo}`,
                  commandPayload: {
                    applicationCode: current.code,
                    runNo: run.runNo,
                    stepOrder: nextStep.order,
                    stepCode: nextStep.code,
                    stepName: nextStep.name,
                    attemptNo,
                  },
                  ackStatus: 'UNKNOWN',
                  dispatchedAt: device ? now : null,
                  verificationRequired: false,
                },
              });
              extraDetails['dispatchTaskNo'] = taskNo;
              extraDetails['resumedStep'] = `${nextStep.order} ${nextStep.name}`;
              if (device && (!device.currentApplicationId || device.currentApplicationId === current.id)) {
                await tx.device.update({
                  where: { id: device.id },
                  data: { status: 'OCCUPIED', currentApplicationId: current.id },
                });
              }
            }
            await tx.experimentRun.update({
              where: { id: run.id },
              data: { status: 'RUNNING', lastEventAt: now, lastEventReceivedAt: now },
            });
            if (openInterruption) extraDetails['interruptionCode'] = openInterruption.code;
            auditSummary = `核实恢复实验 ${current.code}：${
              openInterruption ? `中断 ${openInterruption.code} 已解决，` : ''
            }继续执行${nextStep ? `步骤 ${nextStep.order}「${nextStep.name}」` : ''}${
              note ? `（核实意见：${note}）` : ''
            }，关联告警已解决`;
            break;
          }

          /* ------------------------------ 异常结束 --------------------------- */
          case 'FAIL': {
            if (!run) throw conflict('实验尚未创建运行，无法异常结束');
            const reason = note || '现场核实不可继续，异常结束';
            const steps = await tx.stepRecord.findMany({
              where: { runId: run.id },
              orderBy: { order: 'asc' },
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
            await tx.alertRecord.updateMany({
              where: { applicationId: current.id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
              data: {
                status: 'RESOLVED',
                resolvedAt: now,
                resolvedById: actor.id,
                resolutionNote: `实验 ${current.code} 经现场核实后异常结束：${reason}`,
                updatedAt: now,
              },
            });
            await freeResources(tx, current.id);
            auditSummary = `核实后异常结束实验 ${current.code}：${reason}，释放现场占用与资源，保留全过程记录`;
            break;
          }

          /* ------------------------------ 申请取消 --------------------------- */
          case 'REQUEST_CANCEL': {
            const reason = note || '申请人申请取消';
            appExtra.cancelType = 'REQUESTED';
            appExtra.cancelReason = reason;
            appExtra.cancelRequestedAt = now;
            await tx.queueEntry.updateMany({
              where: { applicationId: current.id, status: 'WAITING' },
              data: { status: 'CANCELLED' },
            });

            if (run) {
              const currentStep = await tx.stepRecord.findFirst({
                where: { runId: run.id, status: { in: ['RUNNING', 'WAITING_CONFIRM'] } },
                orderBy: { order: 'asc' },
              });
              const openStep =
                currentStep ??
                (await tx.stepRecord.findFirst({
                  where: { runId: run.id, status: { not: 'COMPLETED' } },
                  orderBy: { order: 'asc' },
                }));

              let interruption = await tx.interruptionRecord.findFirst({
                where: { runId: run.id, status: { in: ['OPEN', 'IN_PROGRESS', 'PENDING_VERIFY'] } },
                orderBy: { startedAt: 'desc' },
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
                    },
                    affectedResources: [],
                    resourceHoldFlag: true,
                  },
                });
              }

              // 停止后续派发：现有进行中任务标记停止请求；新建 STOP 指令任务
              await tx.dispatchTask.updateMany({
                where: { runId: run.id, status: { in: ['PENDING', 'DISPATCHED', 'RUNNING'] } },
                data: {
                  stopRequestedAt: now,
                  stopReason: 'CANCEL',
                  stopConfirm: 'UNCONFIRMED',
                  verificationRequired: true,
                },
              });
              const stopDevice = await pickDevice(tx, current.labAreaId, openStep?.code);
              const stopTaskNo = await nextDailyCode(tx, 'DSP', now);
              await tx.dispatchTask.create({
                data: {
                  taskNo: stopTaskNo,
                  runId: run.id,
                  stepRecordId: openStep?.id ?? null,
                  action: 'STOP',
                  deviceId: stopDevice?.id ?? null,
                  deviceName: stopDevice?.name ?? null,
                  status: 'DISPATCHED',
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
                  dispatchedAt: now,
                  stopRequestedAt: now,
                  stopReason: 'CANCEL',
                  stopConfirm: 'UNCONFIRMED',
                },
              });
              extraDetails['stopTaskNo'] = stopTaskNo;

              await tx.experimentRun.update({
                where: { id: run.id },
                data: { status: 'CANCELLING', lastEventAt: now, lastEventReceivedAt: now },
              });

              // 取消处理中告警（同申请仅保留一条活跃的取消处理中告警）
              const existingAlert = await tx.alertRecord.findFirst({
                where: {
                  applicationId: current.id,
                  status: { in: ['OPEN', 'IN_PROGRESS'] },
                  title: { contains: '取消处理中' },
                },
              });
              if (!existingAlert) {
                const alertCode = await nextDailyCode(tx, 'ALT', now);
                await tx.alertRecord.create({
                  data: {
                    code: alertCode,
                    level: 'WARNING',
                    title: `实验 ${current.code} 取消处理中，等待现场停止确认`,
                    message: `申请人于 ${formatTime(now)} 申请取消实验 ${current.code}（原因：${reason}），当前${
                      openStep ? `停留在步骤 ${openStep.order}「${openStep.name}」` : '处于运行中'
                    }；已发送停止指令，等待现场停止确认后确认取消。`,
                    status: 'OPEN',
                    source: 'EXPERIMENT',
                    applicationId: current.id,
                    interruptionId: interruption.id,
                    deviceId: stopDevice?.id ?? null,
                    dedupeKey: `EXPERIMENT:${current.code}:CANCEL_PENDING`,
                    detectedAt: now,
                  },
                });
                extraDetails['alertCode'] = alertCode;
              }
              extraDetails['interruptionCode'] = interruptionCode;
              extraDetails['currentStep'] = openStep ? `${openStep.order} ${openStep.name}` : null;
              auditSummary = `申请取消实验 ${current.code}：进入取消处理中${
                openStep ? `（当前步骤 ${openStep.order}「${openStep.name}」）` : ''
              }，已停止后续派发并发送停止指令，等待现场停止确认${note ? `；取消原因：${reason}` : ''}`;
            } else {
              auditSummary = `申请取消实验 ${current.code}（尚无运行实例）：进入取消处理中，等待确认${
                note ? `；取消原因：${reason}` : ''
              }`;
            }
            break;
          }

          /* ------------------------------ 确认取消 --------------------------- */
          case 'CONFIRM_CANCEL': {
            const cancelNote = note || '';
            if (run) {
              // 进行中派发/停止任务 → STOPPED，回填停止确认
              const tasks = await tx.dispatchTask.findMany({ where: { runId: run.id } });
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
                }
              }
              // 未完成步骤 → CANCELLED
              const steps = await tx.stepRecord.findMany({
                where: { runId: run.id },
                orderBy: { order: 'asc' },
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
                  },
                },
              });
            }
            await tx.alertRecord.updateMany({
              where: { applicationId: current.id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
              data: {
                status: 'RESOLVED',
                resolvedAt: now,
                resolvedById: actor.id,
                resolutionNote: `实验 ${current.code} 已确认取消，现场停止指令已回填${cancelNote ? `：${cancelNote}` : '。'}`,
                updatedAt: now,
              },
            });
            await freeResources(tx, current.id);
            auditSummary = `确认取消实验 ${current.code}：现场停止结果已回填，释放现场占用与预约${
              cancelNote ? `；备注：${cancelNote}` : ''
            }`;
            break;
          }

          /* ------------------------------ 驳回 ------------------------------ */
          case 'REJECT': {
            const reason = note || '运营负责人驳回申请';
            appExtra.cancelType = 'REJECTED';
            appExtra.cancelReason = reason;
            await tx.queueEntry.updateMany({
              where: { applicationId: current.id, status: 'WAITING' },
              data: { status: 'CANCELLED' },
            });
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
              await freeResources(tx, current.id);
            }
            auditSummary = `驳回实验申请 ${current.code}：${reason}，计入已取消（cancelType=REJECTED）`;
            break;
          }

          default: {
            // 理论上不可达（Zod 枚举已限制）
            throw conflict(`不支持的动作：${String(action)}`);
          }
        }

        // 统一更新申请状态与审计
        await tx.experimentApplication.update({
          where: { id: current.id },
          data: {
            ...appExtra,
            status: meta.to,
            statusUpdatedAt: now,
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
      });

      // 4) 返回最新详情（含最新 allowedActions）
      const detail = await loadDetail(appId, actor);
      request.log.info(
        {
          applicationId: appId,
          action,
          actorId: actor.id,
          from: snapshot.status,
          to: meta.to,
        },
        '实验状态流转完成',
      );
      return ok(detail);
    },
  );
};
