/**
 * REST API 响应 DTO 与公共类型（前后端共享）。
 * 约定：成功响应统一为 { data: ... }；分页为 { data: T[], meta }；错误为 { error: { code, message, details? } }。
 */
import type {
  AlertLevel,
  AlertStatus,
  AlgorithmStatus,
  DeviceAvailability,
  DeviceConnectivity,
  DeviceType,
  ExperimentPriority,
  ExperimentStatus,
  FlowVersionStatus,
  PermissionCode,
  ResourceStatus,
  RoleCode,
  VirtualBatchStatus,
  VirtualRunStatus,
} from './constants.js';
import type { ExperimentActionCode } from './transitions.js';

/* -------------------------------------------------------------------------- */
/* 通用信封                                                                    */
/* -------------------------------------------------------------------------- */

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ApiEnvelope<T> {
  data: T;
}

export interface Paginated<T> {
  data: T[];
  meta: PaginationMeta;
}

export const API_ERROR_CODES = [
  'BAD_REQUEST',
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'SERVICE_UNAVAILABLE',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export interface ApiErrorDetail {
  code: ApiErrorCode;
  message: string;
  details?: unknown;
  requestId?: string;
}

export interface ApiErrorBody {
  error: ApiErrorDetail;
}

export interface HealthStatus {
  status: 'ok' | 'degraded';
  database: 'up' | 'down';
  version: string;
  timestamp: string;
  uptimeSeconds: number;
}

export interface MessageResponse {
  message: string;
}

/* -------------------------------------------------------------------------- */
/* 用户与角色                                                                  */
/* -------------------------------------------------------------------------- */

export interface NamedRef {
  id: string;
  name: string;
}

export interface RoleDTO {
  code: RoleCode;
  name: string;
}

export interface UserDTO {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  role: RoleDTO;
  permissions: PermissionCode[];
}

export interface UserListItemDTO extends UserDTO {
  isActive: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface CurrentUserResponse {
  user: UserDTO;
}

export interface LoginResponse {
  user: UserDTO;
  /** 兼容脚本/接口客户端的 Bearer token；Web 端仅使用 httpOnly Cookie，不落盘 */
  token?: string;
}

/* -------------------------------------------------------------------------- */
/* 项目 / 实验区 / 设备 / 孪生地图                                              */
/* -------------------------------------------------------------------------- */

export interface ProjectDTO {
  id: string;
  code: string;
  name: string;
  description: string | null;
  status: string;
}

export interface LabAreaDTO {
  id: string;
  code: string;
  name: string;
  description: string | null;
  projectId: string;
  projectName: string;
  status: string;
}

export interface DeviceCapabilityDTO {
  code: string;
  name: string;
}

export interface DeviceDTO {
  id: string;
  code: string;
  name: string;
  type: DeviceType;
  model: string | null;
  status: DeviceAvailability;
  connectivity: DeviceConnectivity;
  labAreaId: string;
  labAreaName: string;
  maintenanceOwner: string | null;
  capabilities: DeviceCapabilityDTO[];
  positionX: number | null;
  positionY: number | null;
  lastHeartbeatAt: string | null;
  updatedAt: string;
}

export interface TwinLayoutDTO {
  version: string;
  width: number;
  height: number;
  updatedAt: string;
}

export interface TwinDeviceDTO {
  id: string;
  code: string;
  name: string;
  type: DeviceType;
  status: DeviceAvailability;
  connectivity: DeviceConnectivity;
  x: number;
  y: number;
  capabilities: string[];
  currentApplicationCode: string | null;
  currentApplicationId: string | null;
}

export interface TwinStationDTO {
  id: string;
  code: string;
  name: string;
  status: ResourceStatus;
  x: number;
  y: number;
  width: number;
  height: number;
  currentApplicationCode: string | null;
}

export interface TwinRegionDTO {
  id: string;
  code: string;
  name: string;
  status: ResourceStatus;
  x: number;
  y: number;
  width: number;
  height: number;
  currentApplicationCode: string | null;
}

export interface TwinMapDTO {
  labArea: { id: string; code: string; name: string };
  layout: TwinLayoutDTO;
  devices: TwinDeviceDTO[];
  stations: TwinStationDTO[];
  sharedRegions: TwinRegionDTO[];
  serverTime: string;
}

/* -------------------------------------------------------------------------- */
/* 数字孪生调度实时仿真（虚拟时钟推演，不是现场实况）                          */
/* -------------------------------------------------------------------------- */

export type TwinSimulationAppState =
  | 'WAITING'
  | 'SCHEDULED'
  | 'RUNNING'
  | 'INTERRUPTED'
  | 'CANCELLING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';
export type TwinSimulationStepStatus = 'PENDING' | 'RUNNING' | 'DONE';
export type TwinSimulationEventKind =
  | 'PLAN'
  | 'START'
  | 'INTERRUPT'
  | 'COMPLETE'
  | 'FAIL'
  | 'CANCEL'
  | 'WAIT';

export interface TwinSimulationStepDTO {
  order: number;
  code: string;
  name: string;
  status: TwinSimulationStepStatus;
  startedAt: string | null;
  endedAt: string | null;
}

export interface TwinSimulationApplicationDTO {
  id: string;
  code: string;
  name: string;
  priority: ExperimentPriority;
  sourceStatus: ExperimentStatus;
  simulatedStatus: TwinSimulationAppState;
  plannedStartAt: string | null;
  startAt: string | null;
  endAt: string | null;
  progress: number;
  waitReasonCode: string | null;
  waitReasonDetail: string | null;
  currentStepCode: string | null;
  currentStepName: string | null;
  steps: TwinSimulationStepDTO[];
}

export interface TwinSimulationQueueItemDTO {
  applicationId: string;
  code: string;
  name: string;
  priority: ExperimentPriority;
  position: number;
  plannedStartAt: string | null;
  waitReasonCode: string | null;
  waitReasonDetail: string | null;
}

export interface TwinSimulationEventDTO {
  id: string;
  at: string;
  kind: TwinSimulationEventKind;
  applicationCode: string | null;
  message: string;
}

export interface TwinSimulationWindowDTO {
  startAt: string;
  endAt: string;
  dayKey: string;
  defaultAt: string;
}

export interface TwinSimulationMetricsDTO {
  total: number;
  waiting: number;
  scheduled: number;
  running: number;
  interrupted: number;
  cancelling: number;
  completed: number;
  failed: number;
  cancelled: number;
  availableDevices: number;
  occupiedDevices: number;
  maintenanceDevices: number;
  disabledDevices: number;
  deviceUtilizationPct: number;
}

export interface TwinSimulationRuleDTO {
  code: string;
  title: string;
  detail: string;
}

export interface TwinSimulationDTO extends TwinMapDTO {
  simulation: {
    virtualAt: string;
    tickMs: number;
    boundary: string;
    speedOptions: number[];
    window: TwinSimulationWindowDTO;
  };
  applications: TwinSimulationApplicationDTO[];
  queue: TwinSimulationQueueItemDTO[];
  events: TwinSimulationEventDTO[];
  metrics: TwinSimulationMetricsDTO;
  rules: TwinSimulationRuleDTO[];
}

/* -------------------------------------------------------------------------- */
/* 角色工作台（B-02）                                                          */
/* -------------------------------------------------------------------------- */

export type WorkbenchSectionKey = 'PENDING' | 'SCHEDULED' | 'RUNNING' | 'INTERRUPTED' | 'CANCELLING';

export interface WorkbenchItemDTO {
  id: string;
  code: string;
  name: string;
  status: ExperimentStatus;
  priority: ExperimentPriority;
  labArea: { id: string; code: string; name: string };
  applicantName: string;
  plannedStartAt: string | null;
  waitReasonCode: string | null;
  waitReasonDetail: string | null;
  currentStepCode: string | null;
  currentStepName: string | null;
  stepsDone: number;
  stepsTotal: number;
  updatedAt: string;
  owner: string;
  nextStep: string;
  allowedActions: ExperimentActionCode[];
}

export interface WorkbenchSectionDTO {
  key: WorkbenchSectionKey;
  title: string;
  owner: string;
  nextStep: string;
  count: number;
  items: WorkbenchItemDTO[];
}

export interface WorkbenchDTO {
  generatedAt: string;
  role: { code: RoleCode; name: string };
  totalOpen: number;
  sections: WorkbenchSectionDTO[];
}

/* -------------------------------------------------------------------------- */
/* 调度中心 2.0：资源预约日历（B-03）                                          */
/* -------------------------------------------------------------------------- */

export type SchedulingBoardResourceType = 'DEVICE' | 'STATION' | 'SHARED_REGION';

export interface SchedulingBoardReservationDTO {
  id: string;
  code: string;
  applicationId: string | null;
  applicationCode: string | null;
  applicationName: string | null;
  reservedFrom: string;
  reservedTo: string;
  status: string;
  capacitySlot: number;
}

export interface SchedulingBoardResourceDTO {
  id: string;
  code: string;
  name: string;
  type: SchedulingBoardResourceType;
  status: string;
  labArea: { id: string; code: string; name: string };
  capacity: number | null;
  reservations: SchedulingBoardReservationDTO[];
}

export interface SchedulingBoardMaintenanceDTO {
  id: string;
  code: string;
  resourceType: SchedulingBoardResourceType;
  resourceId: string;
  resourceName: string | null;
  status: string;
  plannedStartAt: string;
  actualStartAt: string | null;
  actualEndAt: string | null;
  reason: string;
}

export interface SchedulingBoardConflictDTO {
  id: string;
  resourceType: SchedulingBoardResourceType;
  resourceId: string;
  resourceName: string;
  reservationCode: string;
  applicationCode: string | null;
  maintenanceCode: string | null;
  message: string;
  overlapFrom: string;
  overlapTo: string | null;
}

export interface SchedulingBoardDTO {
  generatedAt: string;
  window: { startAt: string; endAt: string; dayKey: string };
  resources: SchedulingBoardResourceDTO[];
  maintenance: SchedulingBoardMaintenanceDTO[];
  conflicts: SchedulingBoardConflictDTO[];
}

/* -------------------------------------------------------------------------- */
/* B-06 单一事实来源对账（只读巡检）                                            */
/* -------------------------------------------------------------------------- */

export type ConsistencySeverity = 'ERROR' | 'WARN' | 'INFO';
export type ConsistencyRuleStatus = 'OK' | 'DRIFT' | 'ADVISORY';

export interface DataConsistencyRuleDTO {
  key: string;
  title: string;
  description: string;
  authority: string;
  checked: number;
  findings: number;
  status: ConsistencyRuleStatus;
}

export interface DataConsistencyFindingDTO {
  id: string;
  rule: string;
  severity: ConsistencySeverity;
  title: string;
  detail: string;
  entityType: string;
  entityId: string;
  entityCode: string | null;
  recommendation: string;
}

export interface DataConsistencyDTO {
  generatedAt: string;
  summary: {
    rules: number;
    checked: number;
    errors: number;
    warnings: number;
    infos: number;
    cleanRules: number;
  };
  rules: DataConsistencyRuleDTO[];
  findings: DataConsistencyFindingDTO[];
}

/* -------------------------------------------------------------------------- */
/* 实验模板与流程版本                                                          */
/* -------------------------------------------------------------------------- */

export interface FlowStepDTO {
  order: number;
  code: string;
  name: string;
  description?: string;
  requiredConfirmation: boolean;
}

export interface FlowVersionDTO {
  id: string;
  version: string;
  name: string;
  status: FlowVersionStatus;
  steps: FlowStepDTO[];
  createdAt: string;
  publishedAt: string | null;
}

export interface ExperimentTemplateDTO {
  id: string;
  code: string;
  name: string;
  description: string | null;
  category: string | null;
  status: string;
  currentFlowVersionId: string | null;
  flowVersions: FlowVersionDTO[];
}

/* -------------------------------------------------------------------------- */
/* 实验申请 / 运行 / 记录                                                      */
/* -------------------------------------------------------------------------- */

export interface ExperimentApplicationDTO {
  id: string;
  code: string;
  name: string;
  status: ExperimentStatus;
  priority: ExperimentPriority;
  cancelType: string | null;
  note: string | null;
  plannedStartAt: string | null;
  createdAt: string;
  updatedAt: string;
  project: NamedRef;
  labArea: NamedRef;
  template: NamedRef;
  flowVersion: { id: string; version: string; name: string };
  algorithmVersion: { id: string; name: string; version: string };
  sample: { id: string; code: string; name: string };
  applicant: NamedRef;
}

export type StepStatus =
  | 'PENDING'
  | 'READY'
  | 'RUNNING'
  | 'WAITING_CONFIRM'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export interface ExperimentRunDTO {
  id: string;
  runNo: string;
  status: ExperimentStatus;
  startedAt: string | null;
  endedAt: string | null;
  lastEventAt: string | null;
  archiveStatus: string | null;
  dataCompleteness: number | null;
}

export interface StepRecordDTO {
  id: string;
  order: number;
  code: string;
  name: string;
  status: StepStatus;
  requiredConfirmation: boolean;
  startedAt: string | null;
  endedAt: string | null;
  result: string | null;
}

export interface ExperimentReservationDTO {
  id: string;
  code: string;
  resourceType: SchedulingBoardResourceType;
  resourceId: string;
  resourceName: string | null;
  reservedFrom: string;
  reservedTo: string;
  status: string;
  capacitySlot: number;
}

export interface FieldEventDTO {
  id: string;
  eventType: string;
  message: string;
  deviceName: string | null;
  occurredAt: string;
  receivedAt: string;
}

export type InterruptionStatus =
  | 'OPEN'
  | 'IN_PROGRESS'
  | 'PENDING_VERIFY'
  | 'RESOLVED'
  | 'CLOSED';

export interface InterruptionRecordDTO {
  id: string;
  code: string;
  reason: string;
  status: InterruptionStatus;
  startedAt: string;
  resolvedAt: string | null;
  handlerName: string | null;
}

export interface DispatchTaskDTO {
  id: string;
  taskNo: string;
  action: string;
  deviceName: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExperimentAssetDTO {
  id: string;
  name: string;
  assetType: string;
  fileName: string | null;
  sizeBytes: number | null;
  mimeType: string | null;
  checksum: string | null;
  status: string;
  createdAt: string;
}

export interface DataExportDTO {
  id: string;
  code: string;
  exportType: string;
  applicationId: string | null;
  applicationCode: string | null;
  status: string;
  format: string;
  fileCount: number;
  checksum: string | null;
  purpose: string | null;
  requestedByName: string | null;
  createdAt: string;
  completedAt: string | null;
  packageAvailable: boolean;
  fileName: string | null;
}

export interface AuditLogDTO {
  id: string;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
  createdAt: string;
}

export interface ExperimentApplicationDetailDTO extends ExperimentApplicationDTO {
  run: ExperimentRunDTO | null;
  steps: StepRecordDTO[];
  reservations: ExperimentReservationDTO[];
  events: FieldEventDTO[];
  interruptions: InterruptionRecordDTO[];
  dispatchTasks: DispatchTaskDTO[];
  assets: ExperimentAssetDTO[];
  auditLogs: AuditLogDTO[];
  allowedActions: ExperimentActionCode[];
  safetyNotice: string;
}

/* -------------------------------------------------------------------------- */
/* 算法版本 / 样件 / 场景 / 虚拟评测                                            */
/* -------------------------------------------------------------------------- */

export interface AlgorithmVersionDTO {
  id: string;
  name: string;
  version: string;
  framework: string | null;
  status: AlgorithmStatus;
  description: string | null;
  evaluationBasis: string | null;
  approvalScope: string | null;
  submittedBy: NamedRef | null;
  submittedAt: string;
  approvedBy: NamedRef | null;
  approvedAt: string | null;
  createdAt: string;
}

export interface SampleDTO {
  id: string;
  code: string;
  name: string;
  type: string | null;
  description: string | null;
}

export interface ScenarioDTO {
  id: string;
  code: string;
  name: string;
  description: string | null;
}

export interface VirtualBatchDTO {
  id: string;
  batchNo: string;
  name: string;
  status: VirtualBatchStatus;
  algorithmVersion: { id: string; name: string; version: string };
  evaluationRuleName: string | null;
  totalRuns: number;
  succeededRuns: number;
  failedRuns: number;
  successRate: number | null;
  createdBy: NamedRef | null;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

export interface VirtualRunDTO {
  id: string;
  runNo: string;
  status: VirtualRunStatus;
  scenarioName: string | null;
  sampleName: string | null;
  durationMs: number | null;
  failureReason: string | null;
  attempt: number;
}

export interface FailureReasonCount {
  reason: string;
  count: number;
}

export interface VirtualBatchDetailDTO extends VirtualBatchDTO {
  runs: VirtualRunDTO[];
  failureReasons: FailureReasonCount[];
}

/* -------------------------------------------------------------------------- */
/* 告警台账                                                                    */
/* -------------------------------------------------------------------------- */

export interface AlertDTO {
  id: string;
  code: string;
  level: AlertLevel;
  title: string;
  message: string;
  status: AlertStatus;
  source: string | null;
  deviceName: string | null;
  applicationCode: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  /** 处理说明/根因/措施（RESOLVED 时写入；CLOSED 不覆盖） */
  resolutionNote?: string | null;
  resolvedByName?: string | null;
  /** 关闭信息（RESOLVED→CLOSED 时写入，不覆盖解决信息） */
  closedAt?: string | null;
  closedByName?: string | null;
  closeNote?: string | null;
  /** 同 dedupeKey 在 OPEN/IN_PROGRESS 期间重复触发次数与最后发生时间 */
  occurrenceCount?: number;
  lastOccurredAt?: string | null;
}

/* -------------------------------------------------------------------------- */
/* 仪表盘 / 选项                                                               */
/* -------------------------------------------------------------------------- */

export interface DashboardStatsDTO {
  applicationsTotal: number;
  applicationsActive: number;
  devicesTotal: number;
  devicesOnline: number;
  devicesInMaintenance: number;
  openAlerts: number;
  runningBatches: number;
  publishedTemplates: number;
}

export interface DashboardSummaryDTO {
  stats: DashboardStatsDTO;
  applicationsByStatus: Record<ExperimentStatus, number>;
  devicesByStatus: Record<DeviceAvailability, number>;
  recentApplications: ExperimentApplicationDTO[];
  openAlerts: AlertDTO[];
  runningBatches: VirtualBatchDTO[];
}

export interface LookupsDTO {
  labAreas: LabAreaDTO[];
  templates: ExperimentTemplateDTO[];
  algorithms: AlgorithmVersionDTO[];
  samples: SampleDTO[];
  scenarios: ScenarioDTO[];
}
