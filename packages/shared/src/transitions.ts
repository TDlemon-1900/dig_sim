/**
 * 实验申请/运行状态机（一期脚手架实现的可执行子集）。
 * 与 D0 §7.8、D5 §5.2 对齐：
 *  - RUNNING 不直接迁 FAILED：执行失败先进入 INTERRUPTED，经 R4 核实后转 FAILED；
 *  - DRAFT→CANCELLED、PENDING→CANCELLED（驳回/超时）、SCHEDULED→PENDING（改期/资源失效）为后续能力；
 *  - 申请取消走 CANCELLING，收到现场结果后转 CANCELLED（COMPLETED/FAILED 分支预留）。
 */
import type { ExperimentStatus, PermissionCode } from './constants.js';

export const EXPERIMENT_ACTION_CODES = [
  'SCHEDULE',
  'START',
  'COMPLETE',
  'INTERRUPT',
  'RESUME',
  'FAIL',
  'REQUEST_CANCEL',
  'CONFIRM_CANCEL',
  'REJECT',
] as const;
export type ExperimentActionCode = (typeof EXPERIMENT_ACTION_CODES)[number];

export type ActionTone = 'primary' | 'success' | 'warning' | 'danger' | 'neutral';

export interface ExperimentActionMeta {
  code: ExperimentActionCode;
  label: string;
  description: string;
  from: ExperimentStatus[];
  to: ExperimentStatus;
  permission: PermissionCode;
  tone: ActionTone;
}

export const EXPERIMENT_ACTIONS: Record<ExperimentActionCode, ExperimentActionMeta> = {
  SCHEDULE: {
    code: 'SCHEDULE',
    label: '排期',
    description: '确认资源与排期，进入已排期',
    from: ['PENDING'],
    to: 'SCHEDULED',
    permission: 'experiment:schedule',
    tone: 'primary',
  },
  START: {
    code: 'START',
    label: '开工',
    description: '现场确认后开始执行',
    from: ['SCHEDULED'],
    to: 'RUNNING',
    permission: 'experiment:schedule',
    tone: 'primary',
  },
  COMPLETE: {
    code: 'COMPLETE',
    label: '完成实验',
    description: '步骤完成、复核并归档',
    from: ['RUNNING'],
    to: 'COMPLETED',
    permission: 'experiment:schedule',
    tone: 'success',
  },
  INTERRUPT: {
    code: 'INTERRUPT',
    label: '标记中断',
    description: '失联/异常中断，保留占用并等待现场核实',
    from: ['RUNNING'],
    to: 'INTERRUPTED',
    permission: 'experiment:field',
    tone: 'warning',
  },
  RESUME: {
    code: 'RESUME',
    label: '核实恢复',
    description: '现场核实后继续执行',
    from: ['INTERRUPTED'],
    to: 'RUNNING',
    permission: 'experiment:field',
    tone: 'primary',
  },
  FAIL: {
    code: 'FAIL',
    label: '异常结束',
    description: '现场核实后异常结束',
    from: ['INTERRUPTED'],
    to: 'FAILED',
    permission: 'experiment:field',
    tone: 'danger',
  },
  REQUEST_CANCEL: {
    code: 'REQUEST_CANCEL',
    label: '申请取消',
    description: '提交取消申请，进入取消处理中',
    from: ['PENDING', 'SCHEDULED', 'RUNNING', 'INTERRUPTED'],
    to: 'CANCELLING',
    permission: 'experiment:cancel',
    tone: 'neutral',
  },
  CONFIRM_CANCEL: {
    code: 'CONFIRM_CANCEL',
    label: '确认取消',
    description: '现场结果回填后确认取消',
    from: ['CANCELLING'],
    to: 'CANCELLED',
    permission: 'experiment:confirm_cancel',
    tone: 'neutral',
  },
  REJECT: {
    code: 'REJECT',
    label: '驳回',
    description: '运营负责人驳回申请（计入已取消，cancel_type=REJECTED）',
    from: ['PENDING'],
    to: 'CANCELLED',
    permission: 'experiment:schedule',
    tone: 'danger',
  },
};

export function getExperimentAction(action: ExperimentActionCode): ExperimentActionMeta {
  return EXPERIMENT_ACTIONS[action];
}

export function isExperimentAction(value: string): value is ExperimentActionCode {
  return (EXPERIMENT_ACTION_CODES as readonly string[]).includes(value);
}

export function canRunExperimentAction(
  status: ExperimentStatus,
  action: ExperimentActionCode,
  permissions: readonly string[],
): boolean {
  const meta = EXPERIMENT_ACTIONS[action];
  return meta.from.includes(status) && permissions.includes(meta.permission);
}

export function allowedExperimentActions(
  status: ExperimentStatus,
  permissions: readonly string[],
): ExperimentActionCode[] {
  return EXPERIMENT_ACTION_CODES.filter((code) =>
    canRunExperimentAction(status, code, permissions),
  );
}
