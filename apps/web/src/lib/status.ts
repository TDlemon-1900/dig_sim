/**
 * 状态 → 中文标签 + 视觉色调映射。
 * 标签/描述全部取自 @lab/shared 的 *_META 常量；前端只补充色调（tone）。
 */
import {
  ALERT_LEVEL_META,
  ALERT_STATUS_META,
  ALGORITHM_STATUS_META,
  DEVICE_AVAILABILITY_META,
  DEVICE_CONNECTIVITY_META,
  DEVICE_TYPE_META,
  EXPERIMENT_PRIORITY_META,
  EXPERIMENT_STATUS_META,
  FLOW_VERSION_STATUS_META,
  RESOURCE_STATUS_META,
  ROLE_META,
  VIRTUAL_BATCH_STATUS_META,
  VIRTUAL_RUN_STATUS_META,
  type AlertLevel,
  type AlertStatus,
  type AlgorithmStatus,
  type DeviceAvailability,
  type DeviceConnectivity,
  type DeviceType,
  type ExperimentPriority,
  type ExperimentStatus,
  type FlowVersionStatus,
  type InterruptionStatus,
  type ResourceStatus,
  type RoleCode,
  type StepStatus,
  type VirtualBatchStatus,
  type VirtualRunStatus,
} from "@lab/shared";

export type Tone = "neutral" | "brand" | "success" | "warning" | "danger" | "info" | "violet";

export interface StatusStyle {
  label: string;
  tone: Tone;
  /** 状态 pill 的完整 class（底色 + 文字 + 细边） */
  className: string;
  /** 状态圆点 class */
  dot: string;
  description?: string;
}

export const TONE_CLASS: Record<Tone, string> = {
  neutral: "bg-[#f1f3f1] text-[#58665f] ring-[#dfe5e0]",
  brand: "bg-brand-soft text-brand-strong ring-brand/15",
  success: "bg-success-soft text-success ring-success/15",
  warning: "bg-amber-soft text-amber-strong ring-amber/20",
  danger: "bg-danger-soft text-danger-strong ring-danger/15",
  info: "bg-info-soft text-info ring-info/15",
  violet: "bg-violet-soft text-violet ring-violet/15",
};

export const TONE_DOT: Record<Tone, string> = {
  neutral: "bg-[#93a29a]",
  brand: "bg-brand",
  success: "bg-[#2f9e6a]",
  warning: "bg-[#d38a26]",
  danger: "bg-[#d0483c]",
  info: "bg-[#3b7bc4]",
  violet: "bg-[#7c5fd3]",
};

/** 图表 / SVG 使用的十六进制色调。 */
export const TONE_HEX: Record<Tone, string> = {
  neutral: "#a3b0aa",
  brand: "#0f766e",
  success: "#2f9e6a",
  warning: "#d38a26",
  danger: "#d0483c",
  info: "#3b7bc4",
  violet: "#7c5fd3",
};

/** 柔和的图表背景色（用于进度条底、图表网格等）。 */
export const TONE_SOFT_HEX: Record<Tone, string> = {
  neutral: "#eef1ef",
  brand: "#e7f2ef",
  success: "#e8f5ed",
  warning: "#fbf1df",
  danger: "#fcecea",
  info: "#eaf1fb",
  violet: "#f0ecfb",
};

function style(label: string, tone: Tone, description?: string): StatusStyle {
  return {
    label,
    tone,
    description,
    className: TONE_CLASS[tone],
    dot: TONE_DOT[tone],
  };
}

function fallback(label: string): StatusStyle {
  return style(label || "未知", "neutral");
}

/* -------------------------------- 实验 ----------------------------------- */

const EXPERIMENT_STATUS_TONE: Record<ExperimentStatus, Tone> = {
  DRAFT: "neutral",
  PENDING: "warning",
  SCHEDULED: "info",
  RUNNING: "brand",
  INTERRUPTED: "danger",
  CANCELLING: "warning",
  COMPLETED: "success",
  CANCELLED: "neutral",
  FAILED: "danger",
};

export function experimentStatusStyle(status: ExperimentStatus | string): StatusStyle {
  const meta = EXPERIMENT_STATUS_META[status as ExperimentStatus];
  if (!meta) return fallback(status);
  return style(meta.label, EXPERIMENT_STATUS_TONE[status as ExperimentStatus], meta.description);
}

const PRIORITY_TONE: Record<ExperimentPriority, Tone> = {
  P1: "danger",
  P2: "warning",
  P3: "neutral",
};

export function priorityStyle(priority: ExperimentPriority | string): StatusStyle {
  const meta = EXPERIMENT_PRIORITY_META[priority as ExperimentPriority];
  if (!meta) return fallback(priority);
  return style(meta.label, PRIORITY_TONE[priority as ExperimentPriority], meta.description);
}

export function priorityLabel(priority: ExperimentPriority | string): string {
  return EXPERIMENT_PRIORITY_META[priority as ExperimentPriority]?.label ?? priority;
}

/** 优先级完整展示：P1 · 高 */
export function formatPriority(priority: ExperimentPriority | string): string {
  const meta = EXPERIMENT_PRIORITY_META[priority as ExperimentPriority];
  return meta ? `${priority} · ${meta.label}` : priority;
}

/* -------------------------------- 设备 ----------------------------------- */

const DEVICE_AVAILABILITY_TONE: Record<DeviceAvailability, Tone> = {
  AVAILABLE: "success",
  OCCUPIED: "brand",
  MAINTENANCE: "warning",
  DISABLED: "neutral",
};

export function deviceAvailabilityStyle(status: DeviceAvailability | string): StatusStyle {
  const meta = DEVICE_AVAILABILITY_META[status as DeviceAvailability];
  if (!meta) return fallback(status);
  return style(meta.label, DEVICE_AVAILABILITY_TONE[status as DeviceAvailability], meta.description);
}

const DEVICE_CONNECTIVITY_TONE: Record<DeviceConnectivity, Tone> = {
  ONLINE: "success",
  OFFLINE: "neutral",
  LOST: "danger",
};

export function deviceConnectivityStyle(status: DeviceConnectivity | string): StatusStyle {
  const meta = DEVICE_CONNECTIVITY_META[status as DeviceConnectivity];
  if (!meta) return fallback(status);
  return style(meta.label, DEVICE_CONNECTIVITY_TONE[status as DeviceConnectivity], meta.description);
}

export function deviceTypeMeta(type: DeviceType | string) {
  return (
    DEVICE_TYPE_META[type as DeviceType] ?? {
      label: type || "未知设备",
      description: "",
      defaultCapabilities: [],
    }
  );
}

/* ------------------------------ 工位/共享区 ------------------------------- */

const RESOURCE_TONE: Record<ResourceStatus, Tone> = {
  FREE: "success",
  RESERVED: "info",
  OCCUPIED: "brand",
  HELD: "warning",
  MAINTENANCE: "warning",
  DISABLED: "neutral",
};

export function resourceStatusStyle(status: ResourceStatus | string): StatusStyle {
  const meta = RESOURCE_STATUS_META[status as ResourceStatus];
  if (!meta) return fallback(status);
  return style(meta.label, RESOURCE_TONE[status as ResourceStatus], meta.description);
}

/** 地图资源（工位/共享区）用的状态色（十六进制，供 SVG 使用）。 */
export const RESOURCE_STATUS_COLOR: Record<ResourceStatus, string> = {
  FREE: "#3fbf8a",
  RESERVED: "#5b93d8",
  OCCUPIED: "#2dd4bf",
  HELD: "#f0b34a",
  MAINTENANCE: "#e2a13d",
  DISABLED: "#84948d",
};

export function resourceStatusColor(status: ResourceStatus | string): string {
  return RESOURCE_STATUS_COLOR[status as ResourceStatus] ?? "#84948d";
}

/* -------------------------------- 流程 ----------------------------------- */

const FLOW_TONE: Record<FlowVersionStatus, Tone> = {
  DRAFT: "neutral",
  PUBLISHED: "success",
  RETIRED: "neutral",
};

export function flowVersionStatusStyle(status: FlowVersionStatus | string): StatusStyle {
  const meta = FLOW_VERSION_STATUS_META[status as FlowVersionStatus];
  if (!meta) return fallback(status);
  return style(meta.label, FLOW_TONE[status as FlowVersionStatus], meta.description);
}

/* -------------------------------- 算法 ----------------------------------- */

const ALGORITHM_TONE: Record<AlgorithmStatus, Tone> = {
  DRAFT: "neutral",
  PENDING_REVIEW: "warning",
  APPROVED: "success",
  RETIRED: "neutral",
  ARCHIVED: "neutral",
};

export function algorithmStatusStyle(status: AlgorithmStatus | string): StatusStyle {
  const meta = ALGORITHM_STATUS_META[status as AlgorithmStatus];
  if (!meta) return fallback(status);
  return style(meta.label, ALGORITHM_TONE[status as AlgorithmStatus], meta.description);
}

/* ------------------------------ 虚拟评测 --------------------------------- */

const VIRTUAL_BATCH_TONE: Record<VirtualBatchStatus, Tone> = {
  QUEUED: "neutral",
  RUNNING: "brand",
  COMPLETED: "success",
  PARTIAL_FAILED: "warning",
  FAILED: "danger",
  CANCELLED: "neutral",
};

export function virtualBatchStatusStyle(status: VirtualBatchStatus | string): StatusStyle {
  const meta = VIRTUAL_BATCH_STATUS_META[status as VirtualBatchStatus];
  if (!meta) return fallback(status);
  return style(meta.label, VIRTUAL_BATCH_TONE[status as VirtualBatchStatus], meta.description);
}

const VIRTUAL_RUN_TONE: Record<VirtualRunStatus, Tone> = {
  QUEUED: "neutral",
  RUNNING: "brand",
  SUCCEEDED: "success",
  FAILED: "danger",
  CANCELLED: "neutral",
};

export function virtualRunStatusStyle(status: VirtualRunStatus | string): StatusStyle {
  const meta = VIRTUAL_RUN_STATUS_META[status as VirtualRunStatus];
  if (!meta) return fallback(status);
  return style(meta.label, VIRTUAL_RUN_TONE[status as VirtualRunStatus], meta.description);
}

/* -------------------------------- 告警 ----------------------------------- */

const ALERT_LEVEL_TONE: Record<AlertLevel, Tone> = {
  INFO: "info",
  WARNING: "warning",
  CRITICAL: "danger",
};

export function alertLevelStyle(level: AlertLevel | string): StatusStyle {
  const meta = ALERT_LEVEL_META[level as AlertLevel];
  if (!meta) return fallback(level);
  return style(meta.label, ALERT_LEVEL_TONE[level as AlertLevel], meta.description);
}

const ALERT_STATUS_TONE: Record<AlertStatus, Tone> = {
  OPEN: "warning",
  IN_PROGRESS: "brand",
  RESOLVED: "success",
  CLOSED: "neutral",
};

export function alertStatusStyle(status: AlertStatus | string): StatusStyle {
  const meta = ALERT_STATUS_META[status as AlertStatus];
  if (!meta) return fallback(status);
  return style(meta.label, ALERT_STATUS_TONE[status as AlertStatus], meta.description);
}

/* ------------------------------ 步骤/中断 -------------------------------- */

const STEP_STATUS_LABEL: Record<StepStatus, string> = {
  PENDING: "待执行",
  READY: "就绪",
  RUNNING: "执行中",
  WAITING_CONFIRM: "待确认",
  COMPLETED: "已完成",
  FAILED: "失败",
  CANCELLED: "已取消",
};

const STEP_STATUS_TONE: Record<StepStatus, Tone> = {
  PENDING: "neutral",
  READY: "info",
  RUNNING: "brand",
  WAITING_CONFIRM: "warning",
  COMPLETED: "success",
  FAILED: "danger",
  CANCELLED: "neutral",
};

export function stepStatusStyle(status: StepStatus | string): StatusStyle {
  const label = STEP_STATUS_LABEL[status as StepStatus];
  if (!label) return fallback(status);
  return style(label, STEP_STATUS_TONE[status as StepStatus]);
}

const INTERRUPTION_STATUS_LABEL: Record<InterruptionStatus, string> = {
  OPEN: "待处理",
  IN_PROGRESS: "处理中",
  PENDING_VERIFY: "待核实",
  RESOLVED: "已解决",
  CLOSED: "已关闭",
};

const INTERRUPTION_STATUS_TONE: Record<InterruptionStatus, Tone> = {
  OPEN: "warning",
  IN_PROGRESS: "brand",
  PENDING_VERIFY: "warning",
  RESOLVED: "success",
  CLOSED: "neutral",
};

export function interruptionStatusStyle(status: InterruptionStatus | string): StatusStyle {
  const label = INTERRUPTION_STATUS_LABEL[status as InterruptionStatus];
  if (!label) return fallback(status);
  return style(label, INTERRUPTION_STATUS_TONE[status as InterruptionStatus]);
}

/* ------------------------- 派发任务 / 资料 / 审计 ------------------------- */

const DISPATCH_STATUS_LABEL: Record<string, string> = {
  PENDING: "待派发",
  QUEUED: "排队中",
  SENT: "已派发",
  DISPATCHED: "已派发",
  ACKED: "已受理",
  ACCEPTED: "已受理",
  IN_PROGRESS: "执行中",
  RUNNING: "执行中",
  SUCCEEDED: "成功",
  COMPLETED: "已完成",
  FAILED: "失败",
  CANCELLED: "已取消",
  TIMEOUT: "超时",
  UNKNOWN: "待核实",
};

const DISPATCH_STATUS_TONE: Record<string, Tone> = {
  PENDING: "neutral",
  QUEUED: "neutral",
  SENT: "info",
  DISPATCHED: "info",
  ACKED: "brand",
  ACCEPTED: "brand",
  IN_PROGRESS: "brand",
  RUNNING: "brand",
  SUCCEEDED: "success",
  COMPLETED: "success",
  FAILED: "danger",
  CANCELLED: "neutral",
  TIMEOUT: "warning",
  UNKNOWN: "warning",
};

export function dispatchStatusStyle(status: string | null | undefined): StatusStyle {
  const key = (status ?? "").toUpperCase();
  const label = DISPATCH_STATUS_LABEL[key];
  if (!label) return fallback(status ?? "未知");
  return style(label, DISPATCH_STATUS_TONE[key] ?? "neutral");
}

const ASSET_STATUS_LABEL: Record<string, string> = {
  AVAILABLE: "可用",
  READY: "可用",
  PUBLISHED: "已归档",
  ARCHIVED: "已归档",
  UPLOADED: "已上传",
  MISSING: "缺失",
  NOT_UPLOADED: "未上传",
  UPLOAD_FAILED: "上传失败",
  SOURCE_UNAVAILABLE: "来源不可用",
  PENDING_COLLECTION: "待采集",
  POLICY_RESTRICTED: "策略受限",
  UNAVAILABLE: "不可用",
};

const ASSET_STATUS_TONE: Record<string, Tone> = {
  AVAILABLE: "success",
  READY: "success",
  PUBLISHED: "success",
  ARCHIVED: "neutral",
  UPLOADED: "success",
  MISSING: "danger",
  NOT_UPLOADED: "warning",
  UPLOAD_FAILED: "danger",
  SOURCE_UNAVAILABLE: "danger",
  PENDING_COLLECTION: "warning",
  POLICY_RESTRICTED: "warning",
  UNAVAILABLE: "danger",
};

const MISSING_ASSET_STATUSES = new Set([
  "MISSING",
  "NOT_UPLOADED",
  "UPLOAD_FAILED",
  "SOURCE_UNAVAILABLE",
  "PENDING_COLLECTION",
  "POLICY_RESTRICTED",
  "UNAVAILABLE",
]);

export function assetStatusStyle(status: string | null | undefined): StatusStyle {
  const key = (status ?? "").toUpperCase();
  const label = ASSET_STATUS_LABEL[key];
  if (!label) return fallback(status ?? "未知");
  return style(label, ASSET_STATUS_TONE[key] ?? "neutral");
}

/** 缺失标识：状态属于缺失类，或没有关联文件且状态非明确可用。 */
export function isAssetMissing(asset: { status: string; fileName: string | null }): boolean {
  const key = (asset.status ?? "").toUpperCase();
  if (MISSING_ASSET_STATUSES.has(key)) return true;
  return !asset.fileName && !["AVAILABLE", "READY", "UPLOADED", "PUBLISHED", "ARCHIVED"].includes(key);
}

const ASSET_TYPE_LABEL: Record<string, string> = {
  MODEL: "模型文件",
  REPORT: "评测报告",
  LOG: "运行日志",
  VIDEO: "现场视频",
  IMAGE: "现场图像",
  DATA: "数据文件",
  CONFIG: "配置文件",
  RESULT: "结果文件",
  OTHER: "其他资料",
};

export function assetTypeLabel(type: string | null | undefined): string {
  if (!type) return "资料";
  return ASSET_TYPE_LABEL[type.toUpperCase()] ?? type;
}

export const AUDIT_ENTITY_LABELS: Record<string, string> = {
  ExperimentApplication: "实验申请",
  Device: "设备",
  AlgorithmVersion: "算法版本",
  AlertRecord: "告警记录",
  User: "用户",
  Auth: "登录认证",
};

export function auditEntityLabel(entityType: string | null | undefined): string {
  if (!entityType) return "—";
  return AUDIT_ENTITY_LABELS[entityType] ?? entityType;
}

const AUDIT_ACTION_LABEL: Record<string, string> = {
  "experiment.create": "创建实验申请",
  "experiment.schedule": "排期",
  "experiment.start": "开工",
  "experiment.complete": "完成实验",
  "experiment.interrupt": "标记中断",
  "experiment.resume": "核实恢复",
  "experiment.fail": "异常结束",
  "experiment.request_cancel": "申请取消",
  "experiment.confirm_cancel": "确认取消",
  "experiment.reject": "驳回申请",
  "device.create": "新增设备",
  "device.update": "更新设备",
  "algorithm.submit": "提交算法版本",
  "algorithm.approve": "批准算法版本",
  "algorithm.reject": "驳回算法版本",
  "alert.update": "更新告警",
  "auth.login": "登录",
  "auth.logout": "退出登录",
};

export function auditActionLabel(action: string | null | undefined): string {
  if (!action) return "—";
  return AUDIT_ACTION_LABEL[action] ?? action;
}

/** 取消类型（cancelType）中文展示。 */
export function cancelTypeLabel(cancelType: string | null | undefined): string {
  if (!cancelType) return "—";
  switch (cancelType.toUpperCase()) {
    case "REQUESTED":
      return "申请取消";
    case "REJECTED":
      return "运营驳回";
    default:
      return cancelType;
  }
}

/* -------------------------------- 角色 ----------------------------------- */

const ROLE_TONE: Record<RoleCode, Tone> = {
  ADMIN: "violet",
  OPERATOR: "brand",
  FIELD: "warning",
  RESEARCHER: "info",
  EXPERIMENTER: "success",
  MANAGER: "neutral",
  DELIVERY_LEAD: "info",
  IMPLEMENTER: "violet",
};

export function roleTone(roleCode: RoleCode | string): Tone {
  return ROLE_TONE[roleCode as RoleCode] ?? "neutral";
}

export function roleName(roleCode: RoleCode | string | null | undefined): string {
  if (!roleCode) return "—";
  return ROLE_META[roleCode as RoleCode]?.name ?? roleCode;
}

/* ------------------------------ 能力字典 --------------------------------- */

const CAPABILITY_NAMES: Record<string, string> = {
  MOBILE_TRANSPORT: "送料/搬运",
  POSITIONING: "到位反馈",
  PICK_PLACE: "抓取/放置",
  VISUAL_INSPECTION: "视觉复核",
  GENERAL_TASK: "通用任务",
};

export function capabilityLabel(code: string): string {
  return CAPABILITY_NAMES[code.toUpperCase()] ?? code;
}

/** 给未知状态字符串生成中性 pill（不丢原始值）。 */
export function genericStatusStyle(value: string | null | undefined): StatusStyle {
  return fallback(value || "未知");
}
