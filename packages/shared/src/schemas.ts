/**
 * 请求参数校验（Zod 4）与查询参数类型。前后端共用：
 *  - 前端用同一 schema 做表单校验（react-hook-form + zodResolver）；
 *  - 后端用同一 schema 做运行时校验。
 */
import { z } from 'zod';
import {
  ALERT_STATUSES,
  ALGORITHM_STATUSES,
  DEVICE_AVAILABILITY_STATUSES,
  DEVICE_CONNECTIVITY_STATUSES,
  DEVICE_TYPES,
  EXPERIMENT_PRIORITIES,
  EXPERIMENT_STATUSES,
  VIRTUAL_BATCH_STATUSES,
} from './constants.js';
import { EXPERIMENT_ACTION_CODES } from './transitions.js';

/* -------------------------------- 通用 ----------------------------------- */

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const idParamSchema = z.object({
  id: z.string().trim().min(1),
});

/* -------------------------------- 认证 ----------------------------------- */

export const loginSchema = z.object({
  username: z.string().trim().min(2, '用户名至少 2 个字符').max(40, '用户名过长'),
  password: z.string().min(6, '密码至少 6 位').max(100, '密码过长'),
});
export type LoginInput = z.infer<typeof loginSchema>;

/* ------------------------------ 实验申请 --------------------------------- */

export const createExperimentApplicationSchema = z.object({
  name: z.string().trim().min(2, '实验名称至少 2 个字符').max(80, '实验名称不超过 80 个字符'),
  templateId: z.string().trim().min(1, '请选择实验模板'),
  flowVersionId: z.string().trim().min(1, '请选择流程版本'),
  algorithmVersionId: z.string().trim().min(1, '请选择算法版本'),
  sampleId: z.string().trim().min(1, '请选择样件'),
  labAreaId: z.string().trim().min(1, '请选择实验区'),
  priority: z.enum(EXPERIMENT_PRIORITIES).default('P2'),
  plannedStartAt: z
    .string()
    .trim()
    .optional()
    .refine((value) => !value || !Number.isNaN(Date.parse(value)), '计划开始时间格式无效'),
  note: z.string().trim().max(500, '备注不超过 500 个字符').optional(),
});
export type CreateExperimentApplicationInput = z.infer<
  typeof createExperimentApplicationSchema
>;

export const experimentActionSchema = z.object({
  action: z.enum(EXPERIMENT_ACTION_CODES),
  note: z.string().trim().max(300, '备注不超过 300 个字符').optional(),
});
export type ExperimentActionInput = z.infer<typeof experimentActionSchema>;

export const experimentListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(EXPERIMENT_STATUSES).optional(),
  labAreaId: z.string().trim().min(1).optional(),
  search: z.string().trim().max(80).optional(),
});
export type ExperimentListQuery = z.infer<typeof experimentListQuerySchema>;

/* ------------------------------ 设备 ------------------------------------- */

export const createDeviceSchema = z.object({
  name: z.string().trim().min(2, '设备名称至少 2 个字符').max(60, '设备名称不超过 60 个字符'),
  type: z.enum(DEVICE_TYPES),
  labAreaId: z.string().trim().min(1, '请选择所属实验区'),
  model: z.string().trim().max(60).optional(),
  maintenanceOwner: z.string().trim().max(40).optional(),
  positionX: z.number().min(0).max(2000).optional(),
  positionY: z.number().min(0).max(2000).optional(),
});
export type CreateDeviceInput = z.infer<typeof createDeviceSchema>;

export const updateDeviceSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    type: z.enum(DEVICE_TYPES),
    labAreaId: z.string().trim().min(1),
    model: z.string().trim().max(60).nullable(),
    maintenanceOwner: z.string().trim().max(40).nullable(),
    status: z.enum(DEVICE_AVAILABILITY_STATUSES),
    positionX: z.number().min(0).max(2000),
    positionY: z.number().min(0).max(2000),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, '至少修改一个字段');
export type UpdateDeviceInput = z.infer<typeof updateDeviceSchema>;

export const deviceListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(DEVICE_AVAILABILITY_STATUSES).optional(),
  connectivity: z.enum(DEVICE_CONNECTIVITY_STATUSES).optional(),
  labAreaId: z.string().trim().min(1).optional(),
  search: z.string().trim().max(80).optional(),
});
export type DeviceListQuery = z.infer<typeof deviceListQuerySchema>;

export const twinMapQuerySchema = z.object({
  labAreaId: z.string().trim().min(1).optional(),
});

export const twinSimulationQuerySchema = z.object({
  labAreaId: z.string().trim().min(1).optional(),
  at: z.string().datetime({ offset: true }).optional(),
});

export const workbenchQuerySchema = z.object({
  labAreaId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export const schedulingBoardQuerySchema = z.object({
  labAreaId: z.string().uuid().optional(),
});

/* ------------------------------ 算法版本 --------------------------------- */

export const createAlgorithmVersionSchema = z.object({
  name: z.string().trim().min(2, '算法名称至少 2 个字符').max(60, '算法名称不超过 60 个字符'),
  version: z
    .string()
    .trim()
    .min(1, '请填写版本号')
    .max(20, '版本号不超过 20 个字符')
    .regex(/^[A-Za-z0-9._-]+$/, '版本号仅支持字母、数字、点、下划线与连字符'),
  framework: z.string().trim().max(40).optional(),
  description: z.string().trim().max(500).optional(),
  evaluationBasis: z.string().trim().max(500).optional(),
  approvalScope: z.string().trim().max(200).optional(),
});
export type CreateAlgorithmVersionInput = z.infer<typeof createAlgorithmVersionSchema>;

export const reviewAlgorithmVersionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  approvalScope: z.string().trim().max(200).optional(),
  comment: z.string().trim().max(300).optional(),
});
export type ReviewAlgorithmVersionInput = z.infer<typeof reviewAlgorithmVersionSchema>;

export const algorithmListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(ALGORITHM_STATUSES).optional(),
  search: z.string().trim().max(80).optional(),
});
export type AlgorithmListQuery = z.infer<typeof algorithmListQuerySchema>;

/* ------------------------------ 告警 ------------------------------------- */

export const alertListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(ALERT_STATUSES).optional(),
});
export type AlertListQuery = z.infer<typeof alertListQuerySchema>;

export const updateAlertSchema = z.object({
  status: z.enum(['IN_PROGRESS', 'RESOLVED', 'CLOSED']),
  /** 处理说明/根因/措施（进入 resolutionNote，供审计与台账追溯；RESOLVED/CLOSED 建议填写） */
  note: z.string().trim().max(500).optional(),
});
export type UpdateAlertInput = z.infer<typeof updateAlertSchema>;

/* ------------------------------ 虚拟评测 / 审计 / 用户 -------------------- */

export const virtualBatchListQuerySchema = paginationQuerySchema.extend({
  status: z.enum(VIRTUAL_BATCH_STATUSES).optional(),
});
export type VirtualBatchListQuery = z.infer<typeof virtualBatchListQuerySchema>;

export const auditLogListQuerySchema = paginationQuerySchema.extend({
  entityType: z.string().trim().max(40).optional(),
  entityId: z.string().trim().max(60).optional(),
  search: z.string().trim().max(80).optional(),
});
export type AuditLogListQuery = z.infer<typeof auditLogListQuerySchema>;

export const userListQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(80).optional(),
});
export type UserListQuery = z.infer<typeof userListQuerySchema>;
