/**
 * 单元测试（纯函数 / 无数据库）：
 * 状态机、RBAC、算法适用范围、告警迁移、中断类型推断、编号与时长解析、DTO 统计与错误映射。
 */
import { describe, expect, it } from 'vitest';
import {
  DEVICE_TYPE_META,
  EXPERIMENT_ACTION_CODES,
  EXPERIMENT_ACTIONS,
  PERMISSION_CODES,
  ROLE_CODES,
  ROLE_PERMISSIONS,
  allowedExperimentActions,
  canRunExperimentAction,
  permissionsForRole,
  roleHasPermission,
  type PermissionCode,
  type RoleCode,
} from '@lab/shared';
import {
  AppError,
  badRequest,
  conflict,
  forbidden,
  isPrismaKnownError,
  isUniqueConstraintError,
  notFound,
  serviceUnavailable,
  unauthorized,
  uniqueTarget,
  validationError,
} from '../../src/lib/errors';
import { dateKeyOf, nextCodeFromExisting } from '../../src/lib/ids';
import { isRetryableTxError } from '../../src/lib/tx';
import { parseDurationSeconds } from '../../src/lib/session';
import { isAlgorithmScopeAllowed } from '../../src/lib/scope';
import { MANUAL_ALERT_TRANSITIONS, canTransitionAlert, nextAlertStatuses } from '../../src/lib/alerts';
import { parseTrustProxyValue, validateJwtSecret } from '../../src/config/env';
import { renderRunReport } from '../../src/lib/report';
import { inferInterruptionType } from '../../src/routes/experiments';
import {
  buildApplicationAllowedActions,
  computeVirtualBatchStats,
  parseFlowSteps,
  permissionsOfUser,
  type UserWithRole,
} from '../../src/lib/dto';

const permsOf = (role: RoleCode): PermissionCode[] => permissionsForRole(role);

/* ========================================================================== */
/* 实验状态机                                                                  */
/* ========================================================================== */

describe('实验状态机（shared EXPERIMENT_ACTIONS）', () => {
  it('定义 9 个动作且权限/迁移元数据完整', () => {
    expect(EXPERIMENT_ACTION_CODES).toHaveLength(9);
    for (const code of EXPERIMENT_ACTION_CODES) {
      const meta = EXPERIMENT_ACTIONS[code];
      expect(meta.code).toBe(code);
      expect(meta.from.length).toBeGreaterThan(0);
      expect(PERMISSION_CODES).toContain(meta.permission);
      expect(meta.to).toBeTruthy();
    }
  });

  it('禁止 RUNNING → FAILED 直连：FAIL 只能从 INTERRUPTED 触发，INTERRUPT 是 RUNNING 的出口', () => {
    expect(EXPERIMENT_ACTIONS.FAIL.from).toEqual(['INTERRUPTED']);
    expect(EXPERIMENT_ACTIONS.FAIL.to).toBe('FAILED');
    expect(EXPERIMENT_ACTIONS.INTERRUPT.from).toEqual(['RUNNING']);
    expect(EXPERIMENT_ACTIONS.INTERRUPT.to).toBe('INTERRUPTED');
    expect(canRunExperimentAction('RUNNING', 'FAIL', permsOf('ADMIN'))).toBe(false);
    expect(canRunExperimentAction('RUNNING', 'FAIL', permsOf('FIELD'))).toBe(false);
    expect(canRunExperimentAction('INTERRUPTED', 'FAIL', permsOf('FIELD'))).toBe(true);
    // 没有任何动作能一步从 RUNNING 到 FAILED
    for (const code of EXPERIMENT_ACTION_CODES) {
      const meta = EXPERIMENT_ACTIONS[code];
      expect(meta.from.includes('RUNNING') && meta.to === 'FAILED').toBe(false);
    }
  });

  it('REJECT 为 PENDING → CANCELLED（驳回以 CANCELLED + cancelType=REJECTED 表达）', () => {
    expect(EXPERIMENT_ACTIONS.REJECT.from).toEqual(['PENDING']);
    expect(EXPERIMENT_ACTIONS.REJECT.to).toBe('CANCELLED');
    expect(EXPERIMENT_ACTIONS.REJECT.permission).toBe('experiment:schedule');
    expect(canRunExperimentAction('PENDING', 'REJECT', permsOf('OPERATOR'))).toBe(true);
    expect(canRunExperimentAction('SCHEDULED', 'REJECT', permsOf('OPERATOR'))).toBe(false);
  });

  it('申请取消走 CANCELLING，再由 CONFIRM_CANCEL 收口', () => {
    expect(EXPERIMENT_ACTIONS.REQUEST_CANCEL.from).toEqual([
      'PENDING',
      'SCHEDULED',
      'RUNNING',
      'INTERRUPTED',
    ]);
    expect(EXPERIMENT_ACTIONS.REQUEST_CANCEL.to).toBe('CANCELLING');
    expect(EXPERIMENT_ACTIONS.CONFIRM_CANCEL.from).toEqual(['CANCELLING']);
    expect(EXPERIMENT_ACTIONS.CONFIRM_CANCEL.to).toBe('CANCELLED');
  });

  it('allowedExperimentActions 按「状态 ∩ 当前用户权限」计算（新权限矩阵）', () => {
    // operator：排期/开工/完成/驳回 + 申请取消；不再拥有现场确认（confirm_cancel）
    expect(allowedExperimentActions('PENDING', permsOf('OPERATOR'))).toEqual([
      'SCHEDULE',
      'REQUEST_CANCEL',
      'REJECT',
    ]);
    expect(allowedExperimentActions('SCHEDULED', permsOf('OPERATOR'))).toEqual([
      'START',
      'REQUEST_CANCEL',
    ]);
    expect(allowedExperimentActions('RUNNING', permsOf('OPERATOR'))).toEqual([
      'COMPLETE',
      'REQUEST_CANCEL',
    ]);
    expect(allowedExperimentActions('INTERRUPTED', permsOf('OPERATOR'))).toEqual(['REQUEST_CANCEL']);
    expect(allowedExperimentActions('CANCELLING', permsOf('OPERATOR'))).toEqual([]);
    // field：中断/恢复/异常结束 + 确认取消；不再拥有申请取消
    expect(allowedExperimentActions('PENDING', permsOf('FIELD'))).toEqual([]);
    expect(allowedExperimentActions('RUNNING', permsOf('FIELD'))).toEqual(['INTERRUPT']);
    expect(allowedExperimentActions('INTERRUPTED', permsOf('FIELD'))).toEqual(['RESUME', 'FAIL']);
    expect(allowedExperimentActions('CANCELLING', permsOf('FIELD'))).toEqual(['CONFIRM_CANCEL']);
    // experimenter：仅能申请取消（+ 创建）
    expect(allowedExperimentActions('PENDING', permsOf('EXPERIMENTER'))).toEqual(['REQUEST_CANCEL']);
    expect(allowedExperimentActions('RUNNING', permsOf('EXPERIMENTER'))).toEqual(['REQUEST_CANCEL']);
    // researcher：可创建/取消
    expect(allowedExperimentActions('SCHEDULED', permsOf('RESEARCHER'))).toEqual(['REQUEST_CANCEL']);
    // manager 只读；admin 只读 + 运维（不再参与任何业务动作）
    expect(allowedExperimentActions('PENDING', permsOf('MANAGER'))).toEqual([]);
    expect(allowedExperimentActions('RUNNING', permsOf('MANAGER'))).toEqual([]);
    expect(allowedExperimentActions('PENDING', permsOf('ADMIN'))).toEqual([]);
    expect(allowedExperimentActions('RUNNING', permsOf('ADMIN'))).toEqual([]);
    expect(allowedExperimentActions('CANCELLING', permsOf('ADMIN'))).toEqual([]);
  });

  it('终态（COMPLETED/CANCELLED/FAILED/DRAFT）无可用动作', () => {
    for (const status of ['DRAFT', 'COMPLETED', 'CANCELLED', 'FAILED'] as const) {
      for (const role of ROLE_CODES) {
        expect(allowedExperimentActions(status, permsOf(role))).toEqual([]);
      }
    }
  });

  it('buildApplicationAllowedActions 与 shared allowedExperimentActions 保持一致', () => {
    for (const role of ROLE_CODES) {
      for (const status of ['PENDING', 'SCHEDULED', 'RUNNING', 'INTERRUPTED', 'CANCELLING', 'COMPLETED'] as const) {
        expect(buildApplicationAllowedActions(status, permsOf(role))).toEqual(
          allowedExperimentActions(status, permsOf(role)),
        );
      }
    }
  });
});

/* ========================================================================== */
/* RBAC                                                                       */
/* ========================================================================== */

describe('RBAC 权限矩阵与用户权限计算（新矩阵：最小权限 + DB 权威）', () => {
  it('权限码 31 项、8 角色、80 条授权；各角色权限均为合法 PermissionCode；禁止出现未定义权限', () => {
    expect(PERMISSION_CODES).toHaveLength(31);
    expect(ROLE_CODES).toHaveLength(8);
    expect(ROLE_CODES.reduce((sum, role) => sum + ROLE_PERMISSIONS[role].length, 0)).toBe(80);
    for (const role of ROLE_CODES) {
      for (const permission of ROLE_PERMISSIONS[role]) {
        expect(PERMISSION_CODES).toContain(permission);
      }
    }
    for (const permission of [...permsOf('ADMIN'), ...permsOf('OPERATOR'), ...permsOf('FIELD')]) {
      expect(PERMISSION_CODES).toContain(permission);
    }
  });

  it('Phase 2 目标矩阵关键边界：既有 18 权限不删、R5/R3/R2 不越界、R7 只读+审批、R8 仅工单申请', () => {
    // ADMIN：既有 11 项 + 9 项 Phase 2 管理权限（仍不参与 R3/R4 业务动作）
    expect(permsOf('ADMIN')).toEqual([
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
    ]);
    for (const forbidden of [
      'experiment:create',
      'experiment:schedule',
      'experiment:field',
      'experiment:cancel',
      'experiment:confirm_cancel',
      'algorithm:create',
      'algorithm:approve',
    ] as const) {
      expect(roleHasPermission('ADMIN', forbidden)).toBe(false);
    }
    // OPERATOR：排期/审批/告警处理；无创建、无设备写、无现场动作/确认取消
    expect(roleHasPermission('OPERATOR', 'experiment:schedule')).toBe(true);
    expect(roleHasPermission('OPERATOR', 'algorithm:approve')).toBe(true);
    expect(roleHasPermission('OPERATOR', 'experiment:create')).toBe(false);
    expect(roleHasPermission('OPERATOR', 'experiment:field')).toBe(false);
    expect(roleHasPermission('OPERATOR', 'experiment:confirm_cancel')).toBe(false);
    expect(roleHasPermission('OPERATOR', 'device:write')).toBe(false);
    // FIELD：现场动作/确认取消/设备写/告警读；无模板、孪生、算法读、告警处理
    expect(roleHasPermission('FIELD', 'experiment:field')).toBe(true);
    expect(roleHasPermission('FIELD', 'experiment:confirm_cancel')).toBe(true);
    expect(roleHasPermission('FIELD', 'device:write')).toBe(true);
    expect(roleHasPermission('FIELD', 'alerts:read')).toBe(true);
    expect(roleHasPermission('FIELD', 'alerts:manage')).toBe(false);
    expect(roleHasPermission('FIELD', 'template:read')).toBe(false);
    expect(roleHasPermission('FIELD', 'virtual:read')).toBe(false);
    expect(roleHasPermission('FIELD', 'algorithm:read')).toBe(false);
    expect(roleHasPermission('FIELD', 'experiment:schedule')).toBe(false);
    expect(roleHasPermission('FIELD', 'experiment:cancel')).toBe(false);
    // RESEARCHER：研发提交/取消/读；无设备读、无告警读、无审批
    expect(roleHasPermission('RESEARCHER', 'algorithm:create')).toBe(true);
    expect(roleHasPermission('RESEARCHER', 'algorithm:approve')).toBe(false);
    expect(roleHasPermission('RESEARCHER', 'alerts:read')).toBe(false);
    expect(roleHasPermission('RESEARCHER', 'device:read')).toBe(false);
    expect(roleHasPermission('RESEARCHER', 'experiment:cancel')).toBe(true);
    // EXPERIMENTER：创建/取消/设备读/模板读；无孪生读、无告警读、无设备写
    expect(roleHasPermission('EXPERIMENTER', 'experiment:create')).toBe(true);
    expect(roleHasPermission('EXPERIMENTER', 'device:read')).toBe(true);
    expect(roleHasPermission('EXPERIMENTER', 'template:read')).toBe(true);
    expect(roleHasPermission('EXPERIMENTER', 'virtual:read')).toBe(false);
    expect(roleHasPermission('EXPERIMENTER', 'alerts:read')).toBe(false);
    expect(roleHasPermission('EXPERIMENTER', 'device:write')).toBe(false);
    // MANAGER：只读 9 项
    expect(roleHasPermission('MANAGER', 'audit:read')).toBe(true);
    expect(roleHasPermission('MANAGER', 'alerts:read')).toBe(true);
    expect(roleHasPermission('MANAGER', 'experiment:create')).toBe(false);
    expect(roleHasPermission('MANAGER', 'device:write')).toBe(false);
    expect(roleHasPermission('MANAGER', 'alerts:manage')).toBe(false);
    expect(roleHasPermission('MANAGER', 'algorithm:approve')).toBe(false);
    // Phase 2 新角色
    expect(permsOf('DELIVERY_LEAD')).toHaveLength(10);
    expect(roleHasPermission('DELIVERY_LEAD', 'ticket:approve')).toBe(true);
    expect(roleHasPermission('DELIVERY_LEAD', 'experiment:schedule')).toBe(false);
    expect(roleHasPermission('DELIVERY_LEAD', 'user:manage')).toBe(false);
    expect(permsOf('IMPLEMENTER')).toEqual(['ticket:request']);
    expect(roleHasPermission('IMPLEMENTER', 'experiment:read')).toBe(false);
    // 新权限只给目标角色
    expect(roleHasPermission('RESEARCHER', 'template:manage')).toBe(true);
    expect(roleHasPermission('RESEARCHER', 'template:publish')).toBe(false);
    expect(roleHasPermission('OPERATOR', 'template:publish')).toBe(true);
    expect(roleHasPermission('OPERATOR', 'export:create')).toBe(true);
    expect(roleHasPermission('FIELD', 'asset:write')).toBe(false);
  });

  const fakeUser = (roleCode: string, dbCodes: string[] = []): UserWithRole =>
    ({
      role: {
        code: roleCode,
        name: roleCode,
        rolePermissions: dbCodes.map((code) => ({ permission: { code } })),
      },
    }) as unknown as UserWithRole;

  it('permissionsOfUser（CR-06/14）：DB 权限为空即无权限（默认拒绝），不再回退 shared ROLE_PERMISSIONS', () => {
    expect(permissionsOfUser(fakeUser('OPERATOR'))).toEqual([]);
    expect(permissionsOfUser(fakeUser('ADMIN'))).toEqual([]);
    expect(permissionsOfUser(fakeUser('FIELD'))).toEqual([]);
    // 即使角色存在，role_permission 为空也不授予任何权限
    expect(permissionsOfUser(fakeUser('OPERATOR', []))).toEqual([]);
  });

  it('permissionsOfUser：仅取 DB 权限、过滤未知权限并按 PERMISSION_CODES 顺序输出', () => {
    const permissions = permissionsOfUser(
      fakeUser('OPERATOR', ['audit:read', 'not:a:permission', 'experiment:read', 'experiment:schedule']),
    );
    expect(permissions).toEqual(['experiment:read', 'experiment:schedule', 'audit:read']);
    // DB 中未授予的权限不会因角色默认矩阵而被放行
    expect(permissions).not.toContain('experiment:create');
  });

  it('permissionsOfUser：未知角色 / 空 DB 权限返回空数组（不抛错，默认拒绝）', () => {
    expect(permissionsOfUser(fakeUser('UNKNOWN_ROLE'))).toEqual([]);
    expect(permissionsOfUser(fakeUser('UNKNOWN_ROLE', ['experiment:read']))).toEqual(['experiment:read']);
  });
});

/* ========================================================================== */
/* 算法批准适用范围                                                            */
/* ========================================================================== */

describe('算法批准适用范围（approvalScope）', () => {
  const ctx = {
    labAreaName: 'A 区 · 抓取与复核实验区',
    labAreaCode: 'AREA-A',
    projectName: '具身智能实验室一期',
    projectCode: 'PRJ-001',
  };

  it('为空/未填写时视为不限范围', () => {
    expect(isAlgorithmScopeAllowed(null, ctx)).toBe(true);
    expect(isAlgorithmScopeAllowed(undefined, ctx)).toBe(true);
    expect(isAlgorithmScopeAllowed('   ', ctx)).toBe(true);
  });

  it('含「全部/所有/不限/ALL/*」时允许任意实验区', () => {
    expect(isAlgorithmScopeAllowed('全部实验区；用途：实机复核', ctx)).toBe(true);
    expect(isAlgorithmScopeAllowed('ALL lab areas', ctx)).toBe(true);
    expect(isAlgorithmScopeAllowed('*', ctx)).toBe(true);
  });

  it('按实验区名称/编号或项目名称/编号匹配', () => {
    expect(isAlgorithmScopeAllowed('A 区 · 抓取与复核实验区；用途：视觉复核', ctx)).toBe(true);
    expect(isAlgorithmScopeAllowed('仅 AREA-A', ctx)).toBe(true);
    expect(isAlgorithmScopeAllowed('具身智能实验室一期', ctx)).toBe(true);
    expect(isAlgorithmScopeAllowed('PRJ-001', ctx)).toBe(true);
  });

  it('不包含当前实验区/项目时拒绝', () => {
    const bCtx = {
      labAreaName: 'B 区 · 移动操作实验区',
      labAreaCode: 'AREA-B',
      projectName: '具身智能实验室一期',
      projectCode: 'PRJ-001',
    };
    expect(isAlgorithmScopeAllowed('A 区 · 抓取与复核实验区；用途：视觉复核', bCtx)).toBe(false);
    expect(isAlgorithmScopeAllowed('仅限 C 区', bCtx)).toBe(false);
  });

  it('CR-23：英文 ALL 按词边界匹配，不误命中 SMALL/CALL；否定语义（不适用于全部/排除）不按「全部」放行', () => {
    const bCtx = {
      labAreaName: 'B 区 · 移动操作实验区',
      labAreaCode: 'AREA-B',
      projectName: '具身智能实验室一期',
      projectCode: 'PRJ-001',
    };
    expect(isAlgorithmScopeAllowed('SMALL sample only', bCtx)).toBe(false);
    expect(isAlgorithmScopeAllowed('CALL center only', bCtx)).toBe(false);
    expect(isAlgorithmScopeAllowed('仅 AREA-A', bCtx)).toBe(false);
    // 否定语义：不得因包含「全部」字样而放行 B 区
    expect(isAlgorithmScopeAllowed('不适用于全部实验区，仅 AREA-A', bCtx)).toBe(false);
    expect(isAlgorithmScopeAllowed('排除全部 B 区实验', bCtx)).toBe(false);
    // 否定但明确写了 B 区全称 → 仍按实验区匹配放行
    expect(isAlgorithmScopeAllowed('不适用于 A 区，仅 B 区 · 移动操作实验区', bCtx)).toBe(true);
  });
});

/* ========================================================================== */
/* 告警状态机                                                                  */
/* ========================================================================== */

describe('告警状态迁移（CR-10：严格收窄为 OPEN→IN_PROGRESS→RESOLVED→CLOSED）', () => {
  it('仅允许单步前进：OPEN→IN_PROGRESS、IN_PROGRESS→RESOLVED、RESOLVED→CLOSED', () => {
    expect(MANUAL_ALERT_TRANSITIONS.OPEN).toEqual(['IN_PROGRESS']);
    expect(MANUAL_ALERT_TRANSITIONS.IN_PROGRESS).toEqual(['RESOLVED']);
    expect(MANUAL_ALERT_TRANSITIONS.RESOLVED).toEqual(['CLOSED']);
    expect(MANUAL_ALERT_TRANSITIONS.CLOSED).toEqual([]);
    expect(canTransitionAlert('OPEN', 'IN_PROGRESS')).toBe(true);
    expect(canTransitionAlert('IN_PROGRESS', 'RESOLVED')).toBe(true);
    expect(canTransitionAlert('RESOLVED', 'CLOSED')).toBe(true);
    expect(nextAlertStatuses('OPEN')).toEqual(['IN_PROGRESS']);
    expect(nextAlertStatuses('CLOSED')).toEqual([]);
  });

  it('同态视为幂等允许（路由返回 200 且不改时间戳/解决信息）', () => {
    for (const status of ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'] as const) {
      expect(canTransitionAlert(status, status)).toBe(true);
    }
  });

  it('拒绝跳级：OPEN→RESOLVED/CLOSED、IN_PROGRESS→CLOSED', () => {
    expect(canTransitionAlert('OPEN', 'RESOLVED')).toBe(false);
    expect(canTransitionAlert('OPEN', 'CLOSED')).toBe(false);
    expect(canTransitionAlert('IN_PROGRESS', 'CLOSED')).toBe(false);
  });

  it('拒绝回退：IN_PROGRESS→OPEN、RESOLVED→IN_PROGRESS/OPEN、CLOSED→任何非 CLOSED', () => {
    expect(canTransitionAlert('IN_PROGRESS', 'OPEN')).toBe(false);
    expect(canTransitionAlert('RESOLVED', 'OPEN')).toBe(false);
    expect(canTransitionAlert('RESOLVED', 'IN_PROGRESS')).toBe(false);
    for (const target of ['OPEN', 'IN_PROGRESS', 'RESOLVED'] as const) {
      expect(canTransitionAlert('CLOSED', target)).toBe(false);
    }
  });
});

/* ========================================================================== */
/* 中断类型推断                                                                */
/* ========================================================================== */

describe('inferInterruptionType（中断备注 → InterruptionRecord.type）', () => {
  it('失联/心跳/超时 → LINK_LOST', () => {
    expect(inferInterruptionType('AMR-02 心跳丢失')).toBe('LINK_LOST');
    expect(inferInterruptionType('抓取过程中设备反馈超时，等待现场核实')).toBe('LINK_LOST');
  });
  it('安全/联锁/急停 → SAFETY_INTERLOCK', () => {
    expect(inferInterruptionType('安全联锁触发，等待现场核实')).toBe('SAFETY_INTERLOCK');
    expect(inferInterruptionType('现场急停按钮被按下')).toBe('SAFETY_INTERLOCK');
  });
  it('接管 → MANUAL_TAKEOVER；失败/滑落/异常 → STEP_FAILED；其它 → OTHER', () => {
    expect(inferInterruptionType('现场人员接管设备')).toBe('MANUAL_TAKEOVER');
    expect(inferInterruptionType('抓取失败：异形样件滑落')).toBe('STEP_FAILED');
    expect(inferInterruptionType('样件异常，需要核实')).toBe('STEP_FAILED');
    expect(inferInterruptionType('现场临时情况待确认')).toBe('OTHER');
    expect(inferInterruptionType('')).toBe('OTHER');
  });
});

/* ========================================================================== */
/* 编号与时长                                                                  */
/* ========================================================================== */

describe('业务编号与时长解析', () => {
  it('dateKeyOf 固定使用 Asia/Shanghai：UTC 16:30 属于次日', () => {
    expect(dateKeyOf(new Date('2026-12-22T03:59:19.000Z'))).toBe('20261222');
    expect(dateKeyOf(new Date('2026-12-21T16:30:00.000Z'))).toBe('20261222'); // 北京时间 12-22 00:30
    expect(dateKeyOf(new Date('2026-12-21T15:59:59.000Z'))).toBe('20261221'); // 北京时间 12-21 23:59:59
  });

  it('nextCodeFromExisting 按当日已有编号取下一个未占用序号，并忽略其它日期', () => {
    const day = new Date('2026-12-22T03:00:00.000Z');
    expect(nextCodeFromExisting('EXP', [], day)).toBe('EXP-20261222-0001');
    expect(nextCodeFromExisting('EXP', ['EXP-20261222-0001', 'EXP-20261222-0002'], day)).toBe(
      'EXP-20261222-0003',
    );
    // 允许填补空洞（删除中间记录后复用），避免 count+1 碰撞
    expect(nextCodeFromExisting('EXP', ['EXP-20261222-0001', 'EXP-20261222-0003'], day)).toBe(
      'EXP-20261222-0002',
    );
    // 其它日期编号不影响当日
    expect(
      nextCodeFromExisting('EXP', ['EXP-20261221-0001', 'EXP-20261221-0002'], day),
    ).toBe('EXP-20261222-0001');
    expect(nextCodeFromExisting('RUN', ['RUN-20261222-0001'], day)).toBe('RUN-20261222-0002');
  });

  it('parseDurationSeconds 解析 JWT_EXPIRES_IN', () => {
    expect(parseDurationSeconds('8h')).toBe(28800);
    expect(parseDurationSeconds('30m')).toBe(1800);
    expect(parseDurationSeconds('3600s')).toBe(3600);
    expect(parseDurationSeconds('7d')).toBe(604800);
    expect(parseDurationSeconds('120')).toBe(120);
    expect(parseDurationSeconds('invalid')).toBe(28800);
    expect(parseDurationSeconds('0')).toBe(28800);
  });
});

/* ========================================================================== */
/* DTO / 解析辅助                                                              */
/* ========================================================================== */

describe('DTO 映射辅助', () => {
  it('parseFlowSteps：按 order 排序、补默认值、缺省 description 不输出空字段', () => {
    const parsed = parseFlowSteps([
      { order: 2, code: 'GRASP', name: '抓取', requiredConfirmation: false },
      { order: 1, code: 'FEED', name: '送料', description: '移动机器人送料', requiredConfirmation: true },
    ]);
    expect(parsed.map((step) => step.order)).toEqual([1, 2]);
    expect(parsed[0]).toEqual({
      order: 1,
      code: 'FEED',
      name: '送料',
      description: '移动机器人送料',
      requiredConfirmation: true,
    });
    expect(parsed[1]).not.toHaveProperty('description');
    expect(parsed[1]?.requiredConfirmation).toBe(false);
    // 非法/空输入安全降级
    expect(parseFlowSteps(null)).toEqual([]);
    expect(parseFlowSteps(undefined)).toEqual([]);
    expect(parseFlowSteps('not-an-array')).toEqual([]);
    expect(parseFlowSteps([null, 'x', 1])).toEqual([]);
  });

  it('computeVirtualBatchStats：successRate 为 0–100 百分数，total=0 时为 null', () => {
    const runs = (statuses: string[]) => statuses.map((status) => ({ status }));
    expect(computeVirtualBatchStats(runs([]))).toEqual({
      totalRuns: 0,
      succeededRuns: 0,
      failedRuns: 0,
      successRate: null,
    });
    // 6 成功 / 2 失败 → 75%
    expect(
      computeVirtualBatchStats(runs(['SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'FAILED', 'FAILED'])),
    ).toEqual({ totalRuns: 8, succeededRuns: 6, failedRuns: 2, successRate: 75 });
    // RUNNING 批次：3 成功 / 1 运行中 / 1 排队 → 60%（failed=0）
    expect(
      computeVirtualBatchStats(runs(['SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'RUNNING', 'QUEUED'])),
    ).toEqual({ totalRuns: 5, succeededRuns: 3, failedRuns: 0, successRate: 60 });
    // CANCELLED 计入 failedRuns；1 成功 1 取消 → 50%
    expect(computeVirtualBatchStats(runs(['SUCCEEDED', 'CANCELLED']))).toEqual({
      totalRuns: 2,
      succeededRuns: 1,
      failedRuns: 1,
      successRate: 50,
    });
    // 保留 1 位小数：1/3 → 33.3
    expect(computeVirtualBatchStats(runs(['SUCCEEDED', 'FAILED', 'FAILED'])).successRate).toBe(33.3);
    // 全为 QUEUED → 0%
    expect(computeVirtualBatchStats(runs(['QUEUED', 'QUEUED'])).successRate).toBe(0);
  });

  it('设备类型默认能力字典（DEVICE_TYPE_META）覆盖移动机器人/机械臂/相机/其他', () => {
    expect(DEVICE_TYPE_META.MOBILE_ROBOT.defaultCapabilities.map((c) => c.code)).toEqual([
      'MOBILE_TRANSPORT',
      'POSITIONING',
    ]);
    expect(DEVICE_TYPE_META.ROBOT_ARM.defaultCapabilities.map((c) => c.code)).toEqual(['PICK_PLACE']);
    expect(DEVICE_TYPE_META.CAMERA.defaultCapabilities.map((c) => c.code)).toEqual([
      'VISUAL_INSPECTION',
    ]);
    expect(DEVICE_TYPE_META.OTHER.defaultCapabilities.map((c) => c.code)).toEqual(['GENERAL_TASK']);
  });
});

/* ========================================================================== */
/* 错误类型与 Prisma 错误映射                                                  */
/* ========================================================================== */

describe('统一错误与 Prisma 错误识别', () => {
  it('AppError 携带 statusCode/code/message/details，factory 映射 shared 错误码', () => {
    const error = new AppError(409, 'CONFLICT', '状态冲突', { from: 'RUNNING' });
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(AppError);
    expect(error.name).toBe('AppError');
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe('CONFLICT');
    expect(error.message).toBe('状态冲突');
    expect(error.details).toEqual({ from: 'RUNNING' });

    expect(badRequest('x')).toMatchObject({ statusCode: 400, code: 'BAD_REQUEST' });
    expect(validationError('x')).toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
    expect(unauthorized()).toMatchObject({ statusCode: 401, code: 'UNAUTHORIZED' });
    expect(forbidden()).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect(notFound()).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
    expect(conflict('x')).toMatchObject({ statusCode: 409, code: 'CONFLICT' });
    expect(serviceUnavailable()).toMatchObject({ statusCode: 503, code: 'SERVICE_UNAVAILABLE' });
  });

  it('isPrismaKnownError 仅识别 Prisma Pxxxx 错误码', () => {
    expect(isPrismaKnownError({ code: 'P2002' })).toBe(true);
    expect(isPrismaKnownError({ code: 'P2025', meta: {} })).toBe(true);
    expect(isPrismaKnownError({ code: 'P20020' })).toBe(false);
    expect(isPrismaKnownError({ code: 'E1234' })).toBe(false);
    expect(isPrismaKnownError({ code: 2002 })).toBe(false);
    expect(isPrismaKnownError('P2002')).toBe(false);
    expect(isPrismaKnownError(null)).toBe(false);
    expect(isPrismaKnownError(new Error('boom'))).toBe(false);
  });

  it('uniqueTarget 提取 P2002 冲突字段（数组/字符串/缺省）', () => {
    expect(uniqueTarget({ code: 'P2002', meta: { target: ['name', 'version'] } })).toEqual([
      'name',
      'version',
    ]);
    expect(uniqueTarget({ code: 'P2002', meta: { target: 'code' } })).toEqual(['code']);
    expect(uniqueTarget({ code: 'P2002' })).toBeUndefined();
    expect(uniqueTarget({ code: 'P2025' })).toBeUndefined();
    expect(uniqueTarget(new Error('x'))).toBeUndefined();
  });

  it('isUniqueConstraintError 仅对 P2002 返回 true', () => {
    expect(isUniqueConstraintError({ code: 'P2002' })).toBe(true);
    expect(isUniqueConstraintError({ code: 'P2025' })).toBe(false);
    expect(isUniqueConstraintError(new Error('x'))).toBe(false);
  });

  it('CR-16：P2034/P2028/40P01 等并发冲突可重试，P2002 也可重试，普通业务错误不可重试', () => {
    expect(isRetryableTxError({ code: 'P2034' })).toBe(true);
    expect(isRetryableTxError({ code: 'P2028' })).toBe(true);
    expect(isRetryableTxError({ code: 'P2002' })).toBe(true);
    expect(isRetryableTxError(new Error('deadlock detected (40P01)'))).toBe(true);
    expect(isRetryableTxError(new Error('could not serialize access due to concurrent update'))).toBe(true);
    expect(isRetryableTxError(new AppError(409, 'CONFLICT', '状态不允许'))).toBe(false);
    expect(isRetryableTxError({ code: 'P2025' })).toBe(false);
    expect(isRetryableTxError(new Error('network down'))).toBe(false);
  });
});

/* ========================================================================== */
/* 环境安全校验（CR-07/CR-08）                                                  */
/* ========================================================================== */

describe('环境安全校验（env 纯函数）', () => {
  const strongSecret = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  it('validateJwtSecret：生产环境拒绝短密钥、占位/示例字样与低熵密钥', () => {
    expect(validateJwtSecret(strongSecret, 'production')).toBeNull();
    expect(validateJwtSecret('short-secret', 'production')).toMatch(/32/);
    expect(validateJwtSecret('CHANGE_ME_JWT_SECRET_AT_LEAST_32_CHARS', 'production')).toMatch(/占位/);
    expect(validateJwtSecret('my-dev-only-super-long-secret-value-123456', 'production')).toMatch(/占位/);
    expect(validateJwtSecret('a'.repeat(64), 'production')).toMatch(/随机性/);
    expect(validateJwtSecret('secret-key-with-length-over-thirty-two-characters', 'production')).toMatch(
      /占位/,
    );
    // 非生产环境仅要求 ≥16 位（便于本地 .env.example 启动）
    expect(validateJwtSecret('CHANGE_ME_JWT_SECRET_AT_LEAST_32_CHARS', 'development')).toBeNull();
    expect(validateJwtSecret('too-short', 'development')).toMatch(/16/);
    expect(validateJwtSecret('short', 'test')).toMatch(/16/);
  });

  it('parseTrustProxyValue：默认 false；true/false/数字/地址字符串解析正确', () => {
    expect(parseTrustProxyValue(undefined)).toBe(false);
    expect(parseTrustProxyValue('')).toBe(false);
    expect(parseTrustProxyValue('false')).toBe(false);
    expect(parseTrustProxyValue('0')).toBe(false);
    expect(parseTrustProxyValue('true')).toBe(true);
    expect(parseTrustProxyValue('1')).toBe(1);
    expect(parseTrustProxyValue('2')).toBe(2);
    expect(parseTrustProxyValue('loopback')).toBe('loopback');
    expect(parseTrustProxyValue('127.0.0.1,10.0.0.0/8')).toBe('127.0.0.1,10.0.0.0/8');
  });
});

/* ========================================================================== */
/* 真实运行报告渲染（CR-11）                                                    */
/* ========================================================================== */

describe('renderRunReport（真实归档报告内容）', () => {
  const baseInput = {
    runNo: 'RUN-20261222-0099',
    applicationCode: 'EXP-20261222-0099',
    applicationName: '报告渲染测试实验',
    labAreaName: 'A 区 · 抓取与复核实验区',
    projectName: '具身智能实验室一期',
    templateName: '标准流程模板',
    flowVersion: '1.2.0',
    algorithmName: '视觉复核模型',
    algorithmVersion: '0.9.1',
    sampleText: 'SMP-001 标准金属样件',
    applicantName: '赵实验',
    conclusion: 'PASS' as const,
    generatedAt: new Date('2026-12-22T05:00:00.000Z'),
    archivedBy: '王运营（实验运营负责人）',
    forcedCompletedSteps: [{ order: 2, code: 'HANDOVER_CONFIRM', name: '交接确认', previousStatus: 'WAITING_CONFIRM' }],
    archiveStatus: 'INCOMPLETE' as const,
    dataCompleteness: 66.67,
    missingAssets: 1,
    requiredAssets: 3,
    run: {
      status: 'COMPLETED',
      startedAt: new Date('2026-12-22T04:00:00.000Z'),
      endedAt: new Date('2026-12-22T05:00:00.000Z'),
      archiveStatus: 'INCOMPLETE',
      configSnapshot: { schema_version: '1.0' },
      resultSummary: { conclusion: 'PASS' },
    },
    steps: [
      { order: 1, code: 'FEED', name: '送料', status: 'COMPLETED', requiredConfirmation: false, startedAt: new Date('2026-12-22T04:00:00.000Z'), endedAt: new Date('2026-12-22T04:05:00.000Z'), result: '到位' },
      { order: 2, code: 'HANDOVER_CONFIRM', name: '交接确认', status: 'COMPLETED', requiredConfirmation: true, startedAt: new Date('2026-12-22T04:05:00.000Z'), endedAt: new Date('2026-12-22T05:00:00.000Z'), result: '由运营负责人确认完成' },
    ],
    interruptions: [],
    events: [{ eventType: 'FEED_ARRIVED', message: '送料到位', deviceName: 'AMR-01', occurredAt: new Date('2026-12-22T04:05:00.000Z'), receivedAt: new Date('2026-12-22T04:05:01.000Z') }],
    assets: [{ code: 'AST-20261222-0001', name: '视觉复核图像', assetType: 'IMAGE', fileName: 'review.jpg', sizeBytes: 1024, status: 'MISSING', checksum: null, storageUri: null }],
  };

  it('包含实验信息、步骤、强制完成说明、缺失资料与真实归档提示', () => {
    const text = renderRunReport(baseInput);
    expect(text).toContain('# 实验运行报告 · RUN-20261222-0099');
    expect(text).toContain('实验编号 | EXP-20261222-0099');
    expect(text).toContain('结论：通过（PASS）');
    expect(text).toContain('【强制完成】由运营确认完成，原状态 WAITING_CONFIRM');
    expect(text).toContain('强制完成说明');
    expect(text).toContain('资料完整率 66.67%');
    expect(text).toContain('MISSING');
    expect(text).toContain('sha256');
    expect(text).toContain('安全边界');
  });

  it('无强制完成步骤时不输出强制完成说明；FAILED 结论正确渲染', () => {
    const text = renderRunReport({
      ...baseInput,
      conclusion: 'FAILED',
      forcedCompletedSteps: [],
      assets: [],
      interruptions: [
        { code: 'INT-20261222-0001', type: 'STEP_FAILED', severity: 'HIGH', status: 'RESOLVED', reason: '样件滑落', startedAt: new Date('2026-12-22T04:30:00.000Z'), resolvedAt: new Date('2026-12-22T05:00:00.000Z'), handlerName: '李现场', resumeDecision: 'END' },
      ],
    });
    expect(text).toContain('结论：异常结束（FAILED）');
    expect(text).not.toContain('强制完成说明');
    expect(text).toContain('INT-20261222-0001');
    expect(text).toContain('样件滑落');
  });
});
