/**
 * DTO 映射：Prisma 行 → packages/shared/src/dto.ts 契约。
 * 日期一律 ISO 字符串（toISOString）；嵌套引用按契约。
 */
import {
  PERMISSION_CODES,
  SAFETY_BOUNDARY_NOTICE,
  allowedExperimentActions,
  type AlertDTO,
  type AlertLevel,
  type AlertStatus,
  type AlgorithmStatus,
  type AlgorithmVersionDTO,
  type AuditLogDTO,
  type DeviceAvailability,
  type DeviceConnectivity,
  type DeviceDTO,
  type DeviceType,
  type DispatchTaskDTO,
  type ExperimentActionCode,
  type ExperimentApplicationDTO,
  type ExperimentApplicationDetailDTO,
  type ExperimentAssetDTO,
  type ExperimentPriority,
  type ExperimentReservationDTO,
  type ExperimentRunDTO,
  type ExperimentStatus,
  type ExperimentTemplateDTO,
  type FailureReasonCount,
  type FieldEventDTO,
  type FlowStepDTO,
  type FlowVersionDTO,
  type FlowVersionStatus,
  type InterruptionRecordDTO,
  type InterruptionStatus,
  type LabAreaDTO,
  type PermissionCode,
  type ResourceStatus,
  type RoleCode,
  type SampleDTO,
  type ScenarioDTO,
  type StepRecordDTO,
  type StepStatus,
  type UserDTO,
  type UserListItemDTO,
  type VirtualBatchDTO,
  type VirtualBatchDetailDTO,
  type VirtualBatchStatus,
  type VirtualRunDTO,
  type VirtualRunStatus,
} from '@lab/shared';
import type { Prisma } from '../../generated/prisma/client';
import type { AuthContext } from '../types/auth';
import { buildDataScope } from './data-scope';

/* -------------------------------------------------------------------------- */
/* 基础工具                                                                    */
/* -------------------------------------------------------------------------- */

const iso = (value: Date | null | undefined): string | null =>
  value ? value.toISOString() : null;

const isoReq = (value: Date): string => value.toISOString();

const named = (ref: { id: string; name: string }): { id: string; name: string } => ({
  id: ref.id,
  name: ref.name,
});

/* -------------------------------------------------------------------------- */
/* 用户与角色                                                                  */
/* -------------------------------------------------------------------------- */

export const userWithRoleInclude = {
  role: {
    include: {
      rolePermissions: {
        include: { permission: true },
      },
    },
  },
  projectMembers: {
    select: { projectId: true, labAreaIds: true, status: true, validFrom: true, validTo: true },
  },
  userRoles: {
    include: {
      role: {
        include: {
          rolePermissions: {
            include: { permission: true },
          },
        },
      },
    },
  },
} satisfies Prisma.UserInclude;

export type UserWithRole = Prisma.UserGetPayload<{ include: typeof userWithRoleInclude }>;

/**
 * 角色权限（CR-06 / CR-14）：**DB 权威、默认拒绝（fail-closed）**。
 * 仅取 DB 中 role_permission 的权限；为空即无权限（不再回退 shared ROLE_PERMISSIONS）。
 * 输出按 PERMISSION_CODES 稳定排序，未知权限码被忽略。
 */
export function permissionsOfUser(user: UserWithRole): PermissionCode[] {
  const fromDb = user.role.rolePermissions.map((rp) => rp.permission.code);
  const allowed = new Set<PermissionCode>(
    fromDb.filter((code): code is PermissionCode =>
      (PERMISSION_CODES as readonly string[]).includes(code),
    ),
  );
  return PERMISSION_CODES.filter((code) => allowed.has(code));
}

type MemberScopeRow = {
  projectId?: string;
  labAreaIds: Prisma.JsonValue | null;
  status: string;
  validFrom?: Date | null;
  validTo?: Date | null;
};

function isActiveMembership(member: MemberScopeRow, now: Date): boolean {
  if (member.status !== 'ACTIVE') return false;
  if (member.validFrom && member.validFrom.getTime() > now.getTime()) return false;
  if (member.validTo && member.validTo.getTime() < now.getTime()) return false;
  return true;
}

/** 从 ProjectMember 解析实验区范围（实验区 ID 列表）；仅取 ACTIVE 且在有效期内的成员记录，多记录取并集 */
export function labAreaIdsOfUser(user: UserWithRole, now: Date = new Date()): string[] {
  const members = (user as { projectMembers?: MemberScopeRow[] }).projectMembers;
  const areas = new Set<string>();
  for (const member of members ?? []) {
    if (!isActiveMembership(member, now)) continue;
    if (Array.isArray(member.labAreaIds)) {
      for (const value of member.labAreaIds) {
        if (typeof value === 'string' && value.length > 0) areas.add(value);
      }
    }
  }
  return [...areas];
}

/** 从 ProjectMember 解析有效项目范围 */
export function projectIdsOfUser(user: UserWithRole, now: Date = new Date()): string[] {
  const members = (user as { projectMembers?: MemberScopeRow[] }).projectMembers;
  const projects = new Set<string>();
  for (const member of members ?? []) {
    if (!isActiveMembership(member, now)) continue;
    if (typeof member.projectId === 'string' && member.projectId.length > 0) projects.add(member.projectId);
  }
  return [...projects];
}

export interface AuthContextOverrides {
  permissions?: PermissionCode[];
  projectIds?: string[];
  labAreaIds?: string[];
  dataScope?: AuthContext['dataScope'];
}

export function toAuthContext(user: UserWithRole, overrides: AuthContextOverrides = {}): AuthContext {
  const roleCode = user.role.code as RoleCode;
  const labAreaIds = overrides.labAreaIds ?? labAreaIdsOfUser(user);
  const projectIds = overrides.projectIds ?? projectIdsOfUser(user);
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    email: user.email,
    roleCode,
    roleName: user.role.name,
    permissions: overrides.permissions ?? permissionsOfUser(user),
    labAreaIds,
    projectIds,
    dataScope:
      overrides.dataScope ??
      buildDataScope({ roleCodes: [roleCode], projectIds, labAreaIds }),
  };
}

export function toUserDTO(user: UserWithRole): UserDTO {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    email: user.email,
    role: { code: user.role.code as RoleCode, name: user.role.name },
    permissions: permissionsOfUser(user),
  };
}

export function authToUserDTO(actor: AuthContext): UserDTO {
  return {
    id: actor.id,
    username: actor.username,
    displayName: actor.displayName,
    email: actor.email,
    role: { code: actor.roleCode, name: actor.roleName },
    permissions: actor.permissions,
  };
}

export function toUserListItemDTO(user: UserWithRole): UserListItemDTO {
  return {
    ...toUserDTO(user),
    isActive: user.isActive,
    createdAt: isoReq(user.createdAt),
    lastLoginAt: iso(user.lastLoginAt),
  };
}

/* -------------------------------------------------------------------------- */
/* 项目 / 实验区                                                               */
/* -------------------------------------------------------------------------- */

export const labAreaInclude = {
  project: { select: { name: true } },
} satisfies Prisma.LabAreaInclude;

export type LabAreaRow = Prisma.LabAreaGetPayload<{ include: typeof labAreaInclude }>;

export function toLabAreaDTO(area: LabAreaRow): LabAreaDTO {
  return {
    id: area.id,
    code: area.code,
    name: area.name,
    description: area.description,
    projectId: area.projectId,
    projectName: area.project.name,
    status: area.status,
  };
}

/* -------------------------------------------------------------------------- */
/* 设备                                                                        */
/* -------------------------------------------------------------------------- */

export const deviceInclude = {
  capabilities: { orderBy: { code: 'asc' } },
  labArea: { select: { name: true, projectId: true } },
} satisfies Prisma.DeviceInclude;

export type DeviceRow = Prisma.DeviceGetPayload<{ include: typeof deviceInclude }>;

export function toDeviceDTO(device: DeviceRow): DeviceDTO {
  return {
    id: device.id,
    code: device.code,
    name: device.name,
    type: device.type as DeviceType,
    model: device.model,
    status: device.status as DeviceAvailability,
    connectivity: device.connectivity as DeviceConnectivity,
    labAreaId: device.labAreaId,
    labAreaName: device.labArea.name,
    maintenanceOwner: device.maintenanceOwner,
    capabilities: device.capabilities.map((cap) => ({ code: cap.code, name: cap.name })),
    positionX: device.positionX,
    positionY: device.positionY,
    lastHeartbeatAt: iso(device.lastHeartbeatAt),
    updatedAt: isoReq(device.updatedAt),
  };
}

/* -------------------------------------------------------------------------- */
/* 模板 / 流程版本                                                             */
/* -------------------------------------------------------------------------- */

export function parseFlowSteps(steps: Prisma.JsonValue | null | undefined): FlowStepDTO[] {
  if (!Array.isArray(steps)) return [];
  const result: FlowStepDTO[] = [];
  steps.forEach((raw, index) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return;
    const record = raw as Record<string, unknown>;
    const order = typeof record['order'] === 'number' ? record['order'] : index + 1;
    const code = typeof record['code'] === 'string' ? record['code'] : `STEP_${order}`;
    const name = typeof record['name'] === 'string' ? record['name'] : `步骤 ${order}`;
    const description = typeof record['description'] === 'string' ? record['description'] : undefined;
    result.push({
      order,
      code,
      name,
      ...(description ? { description } : {}),
      requiredConfirmation: record['requiredConfirmation'] === true,
    });
  });
  return result.sort((a, b) => a.order - b.order);
}

export function toFlowVersionDTO(flow: {
  id: string;
  version: string;
  name: string;
  status: string;
  steps: Prisma.JsonValue;
  createdAt: Date;
  publishedAt: Date | null;
}): FlowVersionDTO {
  return {
    id: flow.id,
    version: flow.version,
    name: flow.name,
    status: flow.status as FlowVersionStatus,
    steps: parseFlowSteps(flow.steps),
    createdAt: isoReq(flow.createdAt),
    publishedAt: iso(flow.publishedAt),
  };
}

export const templateInclude = {
  flowVersions: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.ExperimentTemplateInclude;

export type TemplateRow = Prisma.ExperimentTemplateGetPayload<{ include: typeof templateInclude }>;

export function toTemplateDTO(template: TemplateRow): ExperimentTemplateDTO {
  return {
    id: template.id,
    code: template.code,
    name: template.name,
    description: template.description,
    category: template.category,
    status: template.status,
    currentFlowVersionId: template.currentFlowVersionId,
    flowVersions: template.flowVersions.map(toFlowVersionDTO),
  };
}

/* -------------------------------------------------------------------------- */
/* 实验申请 / 运行 / 记录                                                       */
/* -------------------------------------------------------------------------- */

export const applicationRefsInclude = {
  project: { select: { id: true, name: true } },
  labArea: { select: { id: true, name: true } },
  template: { select: { id: true, name: true } },
  flowVersion: { select: { id: true, version: true, name: true } },
  algorithmVersion: { select: { id: true, name: true, version: true } },
  sample: { select: { id: true, code: true, name: true } },
  applicant: { select: { id: true, displayName: true } },
} satisfies Prisma.ExperimentApplicationInclude;

export type ApplicationWithRefs = Prisma.ExperimentApplicationGetPayload<{
  include: typeof applicationRefsInclude;
}>;

export function toExperimentApplicationDTO(app: ApplicationWithRefs): ExperimentApplicationDTO {
  return {
    id: app.id,
    code: app.code,
    name: app.name,
    status: app.status as ExperimentStatus,
    priority: app.priority as ExperimentPriority,
    cancelType: app.cancelType,
    note: app.note,
    plannedStartAt: iso(app.plannedStartAt),
    createdAt: isoReq(app.createdAt),
    updatedAt: isoReq(app.updatedAt),
    project: named(app.project),
    labArea: named(app.labArea),
    template: named(app.template),
    flowVersion: {
      id: app.flowVersion.id,
      version: app.flowVersion.version,
      name: app.flowVersion.name,
    },
    algorithmVersion: {
      id: app.algorithmVersion.id,
      name: app.algorithmVersion.name,
      version: app.algorithmVersion.version,
    },
    sample: { id: app.sample.id, code: app.sample.code, name: app.sample.name },
    applicant: { id: app.applicant.id, name: app.applicant.displayName },
  };
}

export const runDetailInclude = {
  steps: { orderBy: { order: 'asc' } },
  events: { orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }] },
  interruptions: { orderBy: { startedAt: 'desc' } },
  dispatchTasks: { orderBy: { createdAt: 'asc' } },
  assets: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.ExperimentRunInclude;

export type RunWithDetail = Prisma.ExperimentRunGetPayload<{ include: typeof runDetailInclude }>;

export const applicationDetailInclude = {
  ...applicationRefsInclude,
  run: { include: runDetailInclude },
} satisfies Prisma.ExperimentApplicationInclude;

export type ApplicationDetailRow = Prisma.ExperimentApplicationGetPayload<{
  include: typeof applicationDetailInclude;
}>;

export function toRunDTO(run: {
  id: string;
  runNo: string;
  status: string;
  startedAt: Date | null;
  endedAt: Date | null;
  lastEventAt: Date | null;
  archiveStatus: string | null;
  dataCompleteness: number | null;
}): ExperimentRunDTO {
  return {
    id: run.id,
    runNo: run.runNo,
    status: run.status as ExperimentStatus,
    startedAt: iso(run.startedAt),
    endedAt: iso(run.endedAt),
    lastEventAt: iso(run.lastEventAt),
    archiveStatus: run.archiveStatus ?? null,
    dataCompleteness: run.dataCompleteness ?? null,
  };
}

export function toStepDTO(step: {
  id: string;
  order: number;
  code: string;
  name: string;
  status: string;
  requiredConfirmation: boolean;
  startedAt: Date | null;
  endedAt: Date | null;
  result: string | null;
}): StepRecordDTO {
  return {
    id: step.id,
    order: step.order,
    code: step.code,
    name: step.name,
    status: step.status as StepStatus,
    requiredConfirmation: step.requiredConfirmation,
    startedAt: iso(step.startedAt),
    endedAt: iso(step.endedAt),
    result: step.result,
  };
}

export function toEventDTO(event: {
  id: string;
  eventType: string;
  message: string;
  deviceName: string | null;
  occurredAt: Date;
  receivedAt: Date;
}): FieldEventDTO {
  return {
    id: event.id,
    eventType: event.eventType,
    message: event.message,
    deviceName: event.deviceName,
    occurredAt: isoReq(event.occurredAt),
    receivedAt: isoReq(event.receivedAt),
  };
}

export function toInterruptionDTO(record: {
  id: string;
  code: string;
  reason: string;
  status: string;
  startedAt: Date;
  resolvedAt: Date | null;
  handlerName: string | null;
}): InterruptionRecordDTO {
  return {
    id: record.id,
    code: record.code,
    reason: record.reason,
    status: record.status as InterruptionStatus,
    startedAt: isoReq(record.startedAt),
    resolvedAt: iso(record.resolvedAt),
    handlerName: record.handlerName,
  };
}

export function toDispatchTaskDTO(task: {
  id: string;
  taskNo: string;
  action: string;
  deviceName: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}): DispatchTaskDTO {
  return {
    id: task.id,
    taskNo: task.taskNo,
    action: task.action,
    deviceName: task.deviceName,
    status: task.status,
    createdAt: isoReq(task.createdAt),
    updatedAt: isoReq(task.updatedAt),
  };
}

export function toAssetDTO(asset: {
  id: string;
  name: string;
  assetType: string;
  fileName: string | null;
  sizeBytes: number | null;
  mimeType: string | null;
  checksum: string | null;
  status: string;
  createdAt: Date;
}): ExperimentAssetDTO {
  return {
    id: asset.id,
    name: asset.name,
    assetType: asset.assetType,
    fileName: asset.fileName,
    sizeBytes: asset.sizeBytes,
    mimeType: asset.mimeType,
    checksum: asset.checksum,
    status: asset.status,
    createdAt: isoReq(asset.createdAt),
  };
}

export function toAuditDTO(log: {
  id: string;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
  createdAt: Date;
}): AuditLogDTO {
  return {
    id: log.id,
    actorName: log.actorName,
    actorRole: log.actorRole,
    action: log.action,
    entityType: log.entityType,
    entityId: log.entityId,
    summary: log.summary,
    createdAt: isoReq(log.createdAt),
  };
}

export function buildApplicationAllowedActions(
  status: string,
  permissions: readonly PermissionCode[],
): ExperimentActionCode[] {
  return allowedExperimentActions(status as ExperimentStatus, permissions);
}

export function toExperimentApplicationDetailDTO(input: {
  app: ApplicationDetailRow;
  auditLogs: AuditLogDTO[];
  allowedActions: ExperimentActionCode[];
  reservations: ExperimentReservationDTO[];
}): ExperimentApplicationDetailDTO {
  const run = input.app.run;
  return {
    ...toExperimentApplicationDTO(input.app),
    run: run ? toRunDTO(run) : null,
    steps: run ? run.steps.map(toStepDTO) : [],
    reservations: input.reservations,
    events: run ? run.events.map(toEventDTO) : [],
    interruptions: run ? run.interruptions.map(toInterruptionDTO) : [],
    dispatchTasks: run ? run.dispatchTasks.map(toDispatchTaskDTO) : [],
    assets: run ? run.assets.map(toAssetDTO) : [],
    auditLogs: input.auditLogs,
    allowedActions: input.allowedActions,
    safetyNotice: SAFETY_BOUNDARY_NOTICE,
  };
}

/* -------------------------------------------------------------------------- */
/* 算法版本                                                                    */
/* -------------------------------------------------------------------------- */

export const algorithmInclude = {
  submittedBy: { select: { id: true, displayName: true } },
  approvedBy: { select: { id: true, displayName: true } },
} satisfies Prisma.AlgorithmVersionInclude;

export type AlgorithmRow = Prisma.AlgorithmVersionGetPayload<{ include: typeof algorithmInclude }>;

export function toAlgorithmVersionDTO(row: AlgorithmRow): AlgorithmVersionDTO {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    framework: row.framework,
    status: row.status as AlgorithmStatus,
    description: row.description,
    evaluationBasis: row.evaluationBasis,
    approvalScope: row.approvalScope,
    submittedBy: row.submittedBy
      ? { id: row.submittedBy.id, name: row.submittedBy.displayName }
      : null,
    submittedAt: isoReq(row.submittedAt),
    approvedBy: row.approvedBy
      ? { id: row.approvedBy.id, name: row.approvedBy.displayName }
      : null,
    approvedAt: iso(row.approvedAt),
    createdAt: isoReq(row.createdAt),
  };
}

/* -------------------------------------------------------------------------- */
/* 样件 / 场景                                                                 */
/* -------------------------------------------------------------------------- */

export function toSampleDTO(sample: {
  id: string;
  code: string;
  name: string;
  type: string | null;
  description: string | null;
}): SampleDTO {
  return {
    id: sample.id,
    code: sample.code,
    name: sample.name,
    type: sample.type,
    description: sample.description,
  };
}

export function toScenarioDTO(scenario: {
  id: string;
  code: string;
  name: string;
  description: string | null;
}): ScenarioDTO {
  return {
    id: scenario.id,
    code: scenario.code,
    name: scenario.name,
    description: scenario.description,
  };
}

/* -------------------------------------------------------------------------- */
/* 虚拟评测                                                                    */
/* -------------------------------------------------------------------------- */

export const virtualBatchInclude = {
  algorithmVersion: { select: { id: true, name: true, version: true } },
  evaluationRule: { select: { name: true } },
  createdBy: { select: { id: true, displayName: true } },
  runs: { select: { status: true, failureReason: true } },
} satisfies Prisma.VirtualBatchInclude;

export type VirtualBatchWithStats = Prisma.VirtualBatchGetPayload<{
  include: typeof virtualBatchInclude;
}>;

/**
 * 虚拟批次实时统计：totalRuns=全部子运行；succeededRuns=SUCCEEDED；failedRuns=FAILED+CANCELLED；
 * successRate 为 0–100 百分数（保留 1 位小数），total=0 时为 null。
 */
export function computeVirtualBatchStats(runs: Array<{ status: string }>): {
  totalRuns: number;
  succeededRuns: number;
  failedRuns: number;
  successRate: number | null;
} {
  const totalRuns = runs.length;
  const succeededRuns = runs.filter((run) => run.status === 'SUCCEEDED').length;
  const failedRuns = runs.filter((run) => run.status === 'FAILED' || run.status === 'CANCELLED').length;
  const successRate =
    totalRuns === 0 ? null : Math.round((succeededRuns / totalRuns) * 1000) / 10;
  return { totalRuns, succeededRuns, failedRuns, successRate };
}

export function toVirtualBatchDTO(batch: VirtualBatchWithStats): VirtualBatchDTO {
  const stats = computeVirtualBatchStats(batch.runs);
  return {
    id: batch.id,
    batchNo: batch.batchNo,
    name: batch.name,
    status: batch.status as VirtualBatchStatus,
    algorithmVersion: {
      id: batch.algorithmVersion.id,
      name: batch.algorithmVersion.name,
      version: batch.algorithmVersion.version,
    },
    evaluationRuleName: batch.evaluationRule?.name ?? null,
    totalRuns: stats.totalRuns,
    succeededRuns: stats.succeededRuns,
    failedRuns: stats.failedRuns,
    successRate: stats.successRate,
    createdBy: batch.createdBy
      ? { id: batch.createdBy.id, name: batch.createdBy.displayName }
      : null,
    createdAt: isoReq(batch.createdAt),
    startedAt: iso(batch.startedAt),
    endedAt: iso(batch.endedAt),
  };
}

export const virtualBatchDetailInclude = {
  algorithmVersion: { select: { id: true, name: true, version: true } },
  evaluationRule: { select: { name: true } },
  createdBy: { select: { id: true, displayName: true } },
  runs: {
    orderBy: [{ runNo: 'asc' }, { id: 'asc' }],
    include: {
      scenario: { select: { name: true } },
      sample: { select: { name: true } },
    },
  },
} satisfies Prisma.VirtualBatchInclude;

export type VirtualBatchDetailRow = Prisma.VirtualBatchGetPayload<{
  include: typeof virtualBatchDetailInclude;
}>;

export function toVirtualRunDTO(run: {
  id: string;
  runNo: string;
  status: string;
  scenario: { name: string };
  sample: { name: string };
  durationMs: number | null;
  failureReason: string | null;
  attempt: number;
}): VirtualRunDTO {
  return {
    id: run.id,
    runNo: run.runNo,
    status: run.status as VirtualRunStatus,
    scenarioName: run.scenario.name,
    sampleName: run.sample.name,
    durationMs: run.durationMs,
    failureReason: run.failureReason,
    attempt: run.attempt,
  };
}

export function toVirtualBatchDetailDTO(batch: VirtualBatchDetailRow): VirtualBatchDetailDTO {
  const base = toVirtualBatchDTO(batch);
  const failureCounts = new Map<string, number>();
  for (const run of batch.runs) {
    if (run.failureReason) {
      failureCounts.set(run.failureReason, (failureCounts.get(run.failureReason) ?? 0) + 1);
    }
  }
  const failureReasons: FailureReasonCount[] = [...failureCounts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason, 'zh-CN'));
  return {
    ...base,
    runs: batch.runs.map(toVirtualRunDTO),
    failureReasons,
  };
}

/* -------------------------------------------------------------------------- */
/* 告警                                                                        */
/* -------------------------------------------------------------------------- */

export const alertInclude = {
  device: { select: { name: true } },
  application: { select: { code: true } },
} satisfies Prisma.AlertRecordInclude;

export type AlertRow = Prisma.AlertRecordGetPayload<{ include: typeof alertInclude }>;

export function toAlertDTO(alert: AlertRow): AlertDTO {
  return {
    id: alert.id,
    code: alert.code,
    level: alert.level as AlertLevel,
    title: alert.title,
    message: alert.message,
    status: alert.status as AlertStatus,
    source: alert.source,
    deviceName: alert.device?.name ?? null,
    applicationCode: alert.application?.code ?? null,
    createdAt: isoReq(alert.createdAt),
    updatedAt: isoReq(alert.updatedAt),
    resolvedAt: iso(alert.resolvedAt),
    resolutionNote: alert.resolutionNote,
    resolvedByName: alert.resolvedByName,
    closedAt: iso(alert.closedAt),
    closedByName: alert.closedByName,
    closeNote: alert.closeNote,
    occurrenceCount: alert.occurrenceCount,
    lastOccurredAt: iso(alert.lastOccurredAt),
  };
}

/* -------------------------------------------------------------------------- */
/* 资源状态文案（用于错误提示）                                                 */
/* -------------------------------------------------------------------------- */

export const RESOURCE_STATUS_LABEL: Record<ResourceStatus, string> = {
  FREE: '空闲',
  RESERVED: '预留',
  OCCUPIED: '占用',
  HELD: '保留',
  MAINTENANCE: '维护',
  DISABLED: '停用',
};
