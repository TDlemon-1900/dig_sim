/**
 * 共享常量：角色、权限、状态、优先级、设备类型与中文标签。
 * 与 docs/00-文档总览与编写规范.md（D0）及 docs/05-接口与数据设计.md（D5）对齐。
 */

export const APP_NAME = '具身智能实验室数字孪生调度平台';
export const APP_VERSION = '0.1.0';

/* -------------------------------------------------------------------------- */
/* 角色与权限                                                                  */
/* -------------------------------------------------------------------------- */

export const ROLE_CODES = [
  'ADMIN',
  'OPERATOR',
  'FIELD',
  'RESEARCHER',
  'EXPERIMENTER',
  'MANAGER',
  'DELIVERY_LEAD',
  'IMPLEMENTER',
] as const;
export type RoleCode = (typeof ROLE_CODES)[number];

export interface RoleMeta {
  code: RoleCode;
  name: string;
  /** 对应的文档角色编号（D0 §5.1） */
  docRole: string;
  description: string;
}

export const ROLE_META: Record<RoleCode, RoleMeta> = {
  ADMIN: {
    code: 'ADMIN',
    name: '平台管理员',
    docRole: 'R5',
    description: '平台运营、账号权限、设备维护、告警与审计（不替代 R3/R4 业务操作）',
  },
  OPERATOR: {
    code: 'OPERATOR',
    name: '实验运营负责人',
    docRole: 'R3',
    description: '排期/开工/完成/驳回、算法审批、告警处理与项目审计（不含现场确认与设备写）',
  },
  FIELD: {
    code: 'FIELD',
    name: '现场设备负责人',
    docRole: 'R4',
    description: '设备维护、中断核实、恢复/异常结束、确认取消（按所辖实验区）',
  },
  RESEARCHER: {
    code: 'RESEARCHER',
    name: '研发人员',
    docRole: 'R2',
    description: '提交实验与算法版本、查看虚拟评测（不得自审）',
  },
  EXPERIMENTER: {
    code: 'EXPERIMENTER',
    name: '实验人员',
    docRole: 'R1',
    description: '提交实验、查看本人申请与进度、申请取消',
  },
  MANAGER: {
    code: 'MANAGER',
    name: '项目负责人',
    docRole: 'R6',
    description: '项目级只读、验收签认与审计查看',
  },
  DELIVERY_LEAD: {
    code: 'DELIVERY_LEAD',
    name: '交付负责人',
    docRole: 'R7',
    description: '授权项目范围内只读 + 工单审批（不写业务数据）',
  },
  IMPLEMENTER: {
    code: 'IMPLEMENTER',
    name: '实施人员',
    docRole: 'R8',
    description: '默认无业务数据权限，经时间受限工单获得最小权限',
  },
};

export const PERMISSION_CODES = [
  'experiment:read',
  'experiment:create',
  'experiment:schedule',
  'experiment:field',
  'experiment:cancel',
  'experiment:confirm_cancel',
  'device:read',
  'device:write',
  'template:read',
  'virtual:read',
  'algorithm:read',
  'algorithm:create',
  'algorithm:approve',
  'alerts:read',
  'alerts:manage',
  'ops:read',
  'user:read',
  'audit:read',
  'template:manage',
  'template:publish',
  'virtual:manage',
  'asset:write',
  'export:create',
  'retention:manage',
  'user:manage',
  'role:manage',
  'project:manage',
  'ops:manage',
  'audit:export',
  'ticket:request',
  'ticket:approve',
] as const;
export type PermissionCode = (typeof PERMISSION_CODES)[number];

export const PERMISSION_META: Record<PermissionCode, string> = {
  'experiment:read': '查看实验申请与记录',
  'experiment:create': '创建实验申请',
  'experiment:schedule': '排期、开工、完成、驳回',
  'experiment:field': '现场核实：中断/恢复/异常结束',
  'experiment:cancel': '申请取消',
  'experiment:confirm_cancel': '确认取消（现场结果回填）',
  'device:read': '查看设备与工位',
  'device:write': '登记与维护设备',
  'template:read': '查看流程模板',
  'virtual:read': '查看虚拟实验与批量评测',
  'algorithm:read': '查看算法版本',
  'algorithm:create': '提交算法版本',
  'algorithm:approve': '审核算法版本',
  'alerts:read': '查看告警台账',
  'alerts:manage': '处理告警',
  'ops:read': '查看运营统计与台账',
  'user:read': '查看用户与角色',
  'audit:read': '查看审计日志',
  'template:manage': '管理模板与流程草稿',
  'template:publish': '发布/停用模板与流程',
  'virtual:manage': '创建/取消/重跑虚拟批次',
  'asset:write': '上传与补录实验资料',
  'export:create': '创建数据导出',
  'retention:manage': '管理留存策略与到期处置',
  'user:manage': '管理用户与账号生命周期',
  'role:manage': '管理角色与权限分配',
  'project:manage': '管理项目、实验区与成员',
  'ops:manage': '管理备份、升级与维护',
  'audit:export': '导出与校验审计',
  'ticket:request': '申请临时权限工单',
  'ticket:approve': '审批临时权限工单',
};

/**
 * 角色 → 权限（种子数据使用；与 D2 §10.3 权限矩阵及职责分离一致）。
 *
 * 一期职责分离口径（CR-06 / D2 §10.3）：
 *  - ADMIN（R5）：运营/账号/设备维护/告警/审计；不执行排期、现场确认、算法审批等业务动作。
 *  - OPERATOR（R3）：排期/开工/完成/驳回、算法审批、告警处理、项目审计；不做现场确认、不写设备。
 *  - FIELD（R4）：现场中断/恢复/异常结束、确认取消、设备维护（按所辖实验区）。
 *  - RESEARCHER（R2）：提交实验/算法、查看虚拟评测；不得自审。
 *  - EXPERIMENTER（R1）：提交/查看本人实验、申请取消；设备与模板只读（用于提交与跟踪）。
 *  - MANAGER（R6）：项目级只读、验收签认与审计查看。
 *
 * 权限数据以数据库 role_permission 为准（默认拒绝）；本表用于种子与初始化校验。
 */
export const ROLE_PERMISSIONS: Record<RoleCode, PermissionCode[]> = {
  ADMIN: [
    'experiment:read',
    'device:read',
    'device:write',
    'template:read',
    'virtual:read',
    'algorithm:read',
    'alerts:read',
    'alerts:manage',
    'ops:read',
    'user:read',
    'audit:read',
    'asset:write',
    'export:create',
    'retention:manage',
    'user:manage',
    'role:manage',
    'project:manage',
    'ops:manage',
    'audit:export',
    'ticket:approve',
  ],
  OPERATOR: [
    'experiment:read',
    'experiment:schedule',
    'experiment:cancel',
    'device:read',
    'template:read',
    'virtual:read',
    'algorithm:read',
    'algorithm:approve',
    'alerts:read',
    'alerts:manage',
    'ops:read',
    'user:read',
    'audit:read',
    'template:publish',
    'export:create',
  ],
  FIELD: [
    'experiment:read',
    'experiment:field',
    'experiment:confirm_cancel',
    'device:read',
    'device:write',
    'alerts:read',
    'ops:read',
  ],
  RESEARCHER: [
    'experiment:read',
    'experiment:create',
    'experiment:cancel',
    'template:read',
    'virtual:read',
    'algorithm:read',
    'algorithm:create',
    'template:manage',
    'virtual:manage',
    'asset:write',
    'export:create',
  ],
  EXPERIMENTER: [
    'experiment:read',
    'experiment:create',
    'experiment:cancel',
    'device:read',
    'template:read',
    'asset:write',
    'export:create',
  ],
  MANAGER: [
    'experiment:read',
    'device:read',
    'template:read',
    'virtual:read',
    'algorithm:read',
    'alerts:read',
    'ops:read',
    'user:read',
    'audit:read',
  ],
  DELIVERY_LEAD: [
    'experiment:read',
    'device:read',
    'template:read',
    'virtual:read',
    'algorithm:read',
    'alerts:read',
    'ops:read',
    'user:read',
    'audit:read',
    'ticket:approve',
  ],
  IMPLEMENTER: ['ticket:request'],
};

export function permissionsForRole(role: RoleCode): PermissionCode[] {
  return [...ROLE_PERMISSIONS[role]];
}

export function roleHasPermission(role: RoleCode, permission: PermissionCode): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/* -------------------------------------------------------------------------- */
/* 状态与标签                                                                  */
/* -------------------------------------------------------------------------- */

export interface StatusMeta {
  label: string;
  description: string;
}

export const EXPERIMENT_STATUSES = [
  'DRAFT',
  'PENDING',
  'SCHEDULED',
  'RUNNING',
  'INTERRUPTED',
  'CANCELLING',
  'COMPLETED',
  'CANCELLED',
  'FAILED',
] as const;
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number];

export const EXPERIMENT_STATUS_META: Record<ExperimentStatus, StatusMeta> = {
  DRAFT: { label: '草稿', description: '申请尚未提交' },
  PENDING: { label: '待排期', description: '等待实验运营排期与资源确认，展示等待原因' },
  SCHEDULED: { label: '已排期', description: '资源已预留，等待开工' },
  RUNNING: { label: '进行中', description: '现场执行中' },
  INTERRUPTED: { label: '中断待核对', description: '失联/异常中断，保留占用，等待现场核实' },
  CANCELLING: { label: '取消处理中', description: '等待现场确认取消结果' },
  COMPLETED: { label: '已完成', description: '步骤完成、复核并归档' },
  CANCELLED: { label: '已取消', description: '已取消或驳回' },
  FAILED: { label: '异常结束', description: '经核实后异常结束' },
};

export const EXPERIMENT_PRIORITIES = ['P1', 'P2', 'P3'] as const;
export type ExperimentPriority = (typeof EXPERIMENT_PRIORITIES)[number];

/** 每个实验阶段的责任人与下一步动作（用于工作台/详情页统一口径，2026-12-23 B-01）。 */
export interface ExperimentStageGuide {
  owner: string;
  nextStep: string;
}

export const EXPERIMENT_STAGE_GUIDE: Record<ExperimentStatus, ExperimentStageGuide> = {
  DRAFT: { owner: '申请人', nextStep: '编辑并提交实验申请' },
  PENDING: { owner: '实验运营', nextStep: '确认资源与排期，或驳回/取消' },
  SCHEDULED: { owner: '实验运营 + 现场', nextStep: '确认条件后开工、改期或取消' },
  RUNNING: { owner: '现场 / 系统', nextStep: '推进步骤、交接确认；异常时中断或完成' },
  INTERRUPTED: { owner: '现场设备负责人', nextStep: '核实恢复、异常结束或取消' },
  CANCELLING: { owner: '现场设备负责人', nextStep: '确认取消结果' },
  COMPLETED: { owner: '—', nextStep: '查看实验报告与归档' },
  CANCELLED: { owner: '—', nextStep: '无需操作' },
  FAILED: { owner: '—', nextStep: '查看异常记录与审计' },
};

export const EXPERIMENT_PRIORITY_META: Record<ExperimentPriority, StatusMeta> = {
  P1: { label: '高', description: '优先安排（由实验运营负责人管理）' },
  P2: { label: '中', description: '默认优先级' },
  P3: { label: '普通', description: '按序排队' },
};

export const DEVICE_TYPES = ['MOBILE_ROBOT', 'ROBOT_ARM', 'CAMERA', 'OTHER'] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];

export interface CapabilityMeta {
  code: string;
  name: string;
}

export const DEVICE_TYPE_META: Record<
  DeviceType,
  StatusMeta & { defaultCapabilities: CapabilityMeta[] }
> = {
  MOBILE_ROBOT: {
    label: '移动机器人',
    description: '送料、搬运与到位反馈',
    defaultCapabilities: [
      { code: 'MOBILE_TRANSPORT', name: '送料/搬运' },
      { code: 'POSITIONING', name: '到位反馈' },
    ],
  },
  ROBOT_ARM: {
    label: '机械臂',
    description: '抓取、放置与动作执行',
    defaultCapabilities: [{ code: 'PICK_PLACE', name: '抓取/放置' }],
  },
  CAMERA: {
    label: '相机',
    description: '视觉复核与图像采集',
    defaultCapabilities: [{ code: 'VISUAL_INSPECTION', name: '视觉复核' }],
  },
  OTHER: {
    label: '其他设备',
    description: '其他可调度或提供反馈的设备',
    defaultCapabilities: [{ code: 'GENERAL_TASK', name: '通用任务' }],
  },
};

export const DEVICE_AVAILABILITY_STATUSES = [
  'AVAILABLE',
  'OCCUPIED',
  'MAINTENANCE',
  'DISABLED',
] as const;
export type DeviceAvailability = (typeof DEVICE_AVAILABILITY_STATUSES)[number];

export const DEVICE_AVAILABILITY_META: Record<DeviceAvailability, StatusMeta> = {
  AVAILABLE: { label: '可用', description: '可被调度' },
  OCCUPIED: { label: '占用', description: '正在被任务占用' },
  MAINTENANCE: { label: '维护', description: '维护中，暂不可用' },
  DISABLED: { label: '停用', description: '已停用' },
};

export const DEVICE_CONNECTIVITY_STATUSES = ['ONLINE', 'OFFLINE', 'LOST'] as const;
export type DeviceConnectivity = (typeof DEVICE_CONNECTIVITY_STATUSES)[number];

export const DEVICE_CONNECTIVITY_META: Record<DeviceConnectivity, StatusMeta> = {
  ONLINE: { label: '在线', description: '心跳正常' },
  OFFLINE: { label: '离线', description: '未连接或已下线' },
  LOST: { label: '失联', description: '心跳/反馈超时，停止新派发' },
};

export const RESOURCE_STATUSES = [
  'FREE',
  'RESERVED',
  'OCCUPIED',
  'HELD',
  'MAINTENANCE',
  'DISABLED',
] as const;
export type ResourceStatus = (typeof RESOURCE_STATUSES)[number];

export const RESOURCE_STATUS_META: Record<ResourceStatus, StatusMeta> = {
  FREE: { label: '空闲', description: '可安排' },
  RESERVED: { label: '预留', description: '已为排期锁定' },
  OCCUPIED: { label: '占用', description: '执行中占用' },
  HELD: { label: '保留', description: '中断待核对，核实前保留占用' },
  MAINTENANCE: { label: '维护', description: '维护中' },
  DISABLED: { label: '停用', description: '已停用' },
};

export const FLOW_VERSION_STATUSES = ['DRAFT', 'PUBLISHED', 'RETIRED'] as const;
export type FlowVersionStatus = (typeof FLOW_VERSION_STATUSES)[number];

export const FLOW_VERSION_STATUS_META: Record<FlowVersionStatus, StatusMeta> = {
  DRAFT: { label: '草稿', description: '尚未发布' },
  PUBLISHED: { label: '已发布', description: '可用于新申请' },
  RETIRED: { label: '已停用', description: '停止新申请，历史可查' },
};

export const ALGORITHM_STATUSES = [
  'DRAFT',
  'PENDING_REVIEW',
  'APPROVED',
  'RETIRED',
  'ARCHIVED',
] as const;
export type AlgorithmStatus = (typeof ALGORITHM_STATUSES)[number];

export const ALGORITHM_STATUS_META: Record<AlgorithmStatus, StatusMeta> = {
  DRAFT: { label: '草稿', description: '尚未提交审核' },
  PENDING_REVIEW: { label: '待审核', description: '等待实验运营负责人或授权审核人批准' },
  APPROVED: { label: '已批准', description: '可转入实机或批量评测' },
  RETIRED: { label: '已停用', description: '停止新使用，历史可查' },
  ARCHIVED: { label: '已归档', description: '归档留存' },
};

export const VIRTUAL_BATCH_STATUSES = [
  'QUEUED',
  'RUNNING',
  'COMPLETED',
  'PARTIAL_FAILED',
  'FAILED',
  'CANCELLED',
] as const;
export type VirtualBatchStatus = (typeof VIRTUAL_BATCH_STATUSES)[number];

export const VIRTUAL_BATCH_STATUS_META: Record<VirtualBatchStatus, StatusMeta> = {
  QUEUED: { label: '排队中', description: '等待虚拟执行环境' },
  RUNNING: { label: '运行中', description: '批量评测执行中' },
  COMPLETED: { label: '已完成', description: '全部运行成功' },
  PARTIAL_FAILED: { label: '部分失败', description: '部分样本失败，失败明细可查' },
  FAILED: { label: '失败', description: '批次失败' },
  CANCELLED: { label: '已取消', description: '批次已取消' },
};

export const VIRTUAL_RUN_STATUSES = ['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED'] as const;
export type VirtualRunStatus = (typeof VIRTUAL_RUN_STATUSES)[number];

export const VIRTUAL_RUN_STATUS_META: Record<VirtualRunStatus, StatusMeta> = {
  QUEUED: { label: '待执行', description: '等待执行' },
  RUNNING: { label: '运行中', description: '执行中' },
  SUCCEEDED: { label: '成功', description: '评测通过' },
  FAILED: { label: '失败', description: '评测失败' },
  CANCELLED: { label: '已取消', description: '已取消' },
};

export const ALERT_STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

export const ALERT_STATUS_META: Record<AlertStatus, StatusMeta> = {
  OPEN: { label: '待处理', description: '新产生，待处理' },
  IN_PROGRESS: { label: '处理中', description: '已确认并处理中' },
  RESOLVED: { label: '已解决', description: '问题已解决' },
  CLOSED: { label: '已关闭', description: '已确认关闭' },
};

export const ALERT_LEVELS = ['INFO', 'WARNING', 'CRITICAL'] as const;
export type AlertLevel = (typeof ALERT_LEVELS)[number];

export const ALERT_LEVEL_META: Record<AlertLevel, StatusMeta> = {
  INFO: { label: '提示', description: '一般信息' },
  WARNING: { label: '警告', description: '需要关注' },
  CRITICAL: { label: '严重', description: '影响安全或主流程' },
};

export const AUDIT_ENTITY_TYPES = [
  'ExperimentApplication',
  'Device',
  'AlgorithmVersion',
  'AlertRecord',
  'User',
  'Auth',
] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

/** 安全边界提示（合同 1.5 / 说明书 4） */
export const SAFETY_BOUNDARY_NOTICE =
  '现场急停、防护与安全联锁由甲方现场控制系统执行；平台仅负责实验安排、派发/停止派发、记录现场反馈并提示核实。';
