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
import { parseDurationSeconds } from '../../src/lib/session';
import { isAlgorithmScopeAllowed } from '../../src/lib/scope';
import { ALERT_TRANSITIONS, canTransitionAlert } from '../../src/routes/alerts';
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

  it('allowedExperimentActions 按「状态 ∩ 当前用户权限」计算', () => {
    // operator：排期/开工/完成/驳回 + 取消 + 确认取消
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
    expect(allowedExperimentActions('CANCELLING', permsOf('OPERATOR'))).toEqual(['CONFIRM_CANCEL']);
    // field：中断/恢复/异常结束 + 确认取消
    expect(allowedExperimentActions('RUNNING', permsOf('FIELD'))).toEqual(['INTERRUPT']);
    expect(allowedExperimentActions('INTERRUPTED', permsOf('FIELD'))).toEqual(['RESUME', 'FAIL']);
    expect(allowedExperimentActions('CANCELLING', permsOf('FIELD'))).toEqual(['CONFIRM_CANCEL']);
    // experimenter：仅能申请取消（+ 创建）
    expect(allowedExperimentActions('PENDING', permsOf('EXPERIMENTER'))).toEqual(['REQUEST_CANCEL']);
    expect(allowedExperimentActions('RUNNING', permsOf('EXPERIMENTER'))).toEqual(['REQUEST_CANCEL']);
    // researcher：可创建/取消
    expect(allowedExperimentActions('SCHEDULED', permsOf('RESEARCHER'))).toEqual(['REQUEST_CANCEL']);
    // manager / admin 只读（admin 全权限）
    expect(allowedExperimentActions('PENDING', permsOf('MANAGER'))).toEqual([]);
    expect(allowedExperimentActions('RUNNING', permsOf('MANAGER'))).toEqual([]);
    expect(allowedExperimentActions('PENDING', permsOf('ADMIN'))).toEqual([
      'SCHEDULE',
      'REQUEST_CANCEL',
      'REJECT',
    ]);
  });

  it('终态（COMPLETED/CANCELLED/FAILED/DRAFT）无可用动作', () => {
    for (const status of ['DRAFT', 'COMPLETED', 'CANCELLED', 'FAILED'] as const) {
      expect(allowedExperimentActions(status, permsOf('ADMIN'))).toEqual([]);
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

describe('RBAC 权限矩阵与用户权限计算', () => {
  it('ADMIN 拥有全部 18 项权限；各角色权限均为合法 PermissionCode', () => {
    expect(PERMISSION_CODES).toHaveLength(18);
    expect([...permsOf('ADMIN')].sort()).toEqual([...PERMISSION_CODES].sort());
    for (const role of ROLE_CODES) {
      for (const permission of ROLE_PERMISSIONS[role]) {
        expect(PERMISSION_CODES).toContain(permission);
      }
    }
  });

  it('关键权限边界：R2 不得自批（无 algorithm:approve）、R4 不得排期、R1 不得写设备', () => {
    expect(roleHasPermission('RESEARCHER', 'algorithm:approve')).toBe(false);
    expect(roleHasPermission('RESEARCHER', 'algorithm:create')).toBe(true);
    expect(roleHasPermission('OPERATOR', 'algorithm:approve')).toBe(true);
    expect(roleHasPermission('FIELD', 'experiment:schedule')).toBe(false);
    expect(roleHasPermission('FIELD', 'experiment:field')).toBe(true);
    expect(roleHasPermission('EXPERIMENTER', 'device:write')).toBe(false);
    expect(roleHasPermission('EXPERIMENTER', 'experiment:create')).toBe(true);
    expect(roleHasPermission('MANAGER', 'audit:read')).toBe(true);
    expect(roleHasPermission('MANAGER', 'experiment:create')).toBe(false);
    expect(roleHasPermission('FIELD', 'alerts:manage')).toBe(true);
    expect(roleHasPermission('RESEARCHER', 'alerts:manage')).toBe(false);
    expect(roleHasPermission('OPERATOR', 'audit:read')).toBe(true);
  });

  const fakeUser = (roleCode: string, dbCodes: string[] = []): UserWithRole =>
    ({
      role: {
        code: roleCode,
        name: roleCode,
        rolePermissions: dbCodes.map((code) => ({ permission: { code } })),
      },
    }) as unknown as UserWithRole;

  it('permissionsOfUser：DB 权限为空时回退 shared ROLE_PERMISSIONS', () => {
    const permissions = permissionsOfUser(fakeUser('OPERATOR'));
    expect(permissions).toEqual(
      PERMISSION_CODES.filter((code) => ROLE_PERMISSIONS.OPERATOR.includes(code)),
    );
    expect(permissions).toContain('experiment:schedule');
    expect(permissions).not.toContain('algorithm:create');
  });

  it('permissionsOfUser：优先 DB 权限、过滤未知权限并按共享顺序输出', () => {
    const permissions = permissionsOfUser(
      fakeUser('OPERATOR', ['audit:read', 'not:a:permission', 'experiment:read']),
    );
    expect(permissions).toEqual(['experiment:read', 'audit:read']);
  });

  it('permissionsOfUser：未知角色且无 DB 权限时返回空数组（不抛错，默认拒绝）', () => {
    expect(permissionsOfUser(fakeUser('UNKNOWN_ROLE'))).toEqual([]);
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
});

/* ========================================================================== */
/* 告警状态机                                                                  */
/* ========================================================================== */

describe('告警状态迁移（ALERT_TRANSITIONS / canTransitionAlert）', () => {
  it('允许的迁移：OPEN→IN_PROGRESS/RESOLVED/CLOSED、IN_PROGRESS→RESOLVED/CLOSED、RESOLVED→CLOSED', () => {
    expect(ALERT_TRANSITIONS.OPEN).toEqual(['IN_PROGRESS', 'RESOLVED', 'CLOSED']);
    expect(ALERT_TRANSITIONS.IN_PROGRESS).toEqual(['RESOLVED', 'CLOSED']);
    expect(ALERT_TRANSITIONS.RESOLVED).toEqual(['CLOSED']);
    expect(ALERT_TRANSITIONS.CLOSED).toEqual([]);
    expect(canTransitionAlert('OPEN', 'IN_PROGRESS')).toBe(true);
    expect(canTransitionAlert('OPEN', 'RESOLVED')).toBe(true);
    expect(canTransitionAlert('OPEN', 'CLOSED')).toBe(true);
    expect(canTransitionAlert('IN_PROGRESS', 'RESOLVED')).toBe(true);
    expect(canTransitionAlert('IN_PROGRESS', 'CLOSED')).toBe(true);
    expect(canTransitionAlert('RESOLVED', 'CLOSED')).toBe(true);
  });

  it('同态视为幂等允许', () => {
    for (const status of ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'] as const) {
      expect(canTransitionAlert(status, status)).toBe(true);
    }
  });

  it('拒绝回退与跨级回退：IN_PROGRESS→OPEN、RESOLVED→IN_PROGRESS/OPEN、CLOSED→任何非 CLOSED', () => {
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
});
